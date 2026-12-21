import { get, put } from '@vercel/blob';
import crypto from 'node:crypto';

const STATE_PATH = 'autonomous-studio/workspace-state.json';

export function emptyState() {
  return {
    version: 1,
    prospects: [],
    payments: [],
    geocodeCache: {},
    generationUsage: {},
    researchUsage: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function storagePayload(state) {
  const payload = { ...state };
  delete payload._storageEtag;
  delete payload._storageSnapshot;
  return payload;
}

function equalJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergeConcurrent(base, desired, current, path = '') {
  if (equalJson(desired, base)) return cloneJson(current);
  if (Array.isArray(base) || Array.isArray(desired) || Array.isArray(current)) {
    const b = Array.isArray(base) ? base : [];
    const d = Array.isArray(desired) ? desired : [];
    const c = Array.isArray(current) ? current : [];
    const keyed = [...b, ...d, ...c].every(item => item && typeof item === 'object' && !Array.isArray(item) && item.id);
    if (keyed) {
      const baseMap = new Map(b.map(item => [String(item.id), item]));
      const desiredMap = new Map(d.map(item => [String(item.id), item]));
      const currentMap = new Map(c.map(item => [String(item.id), item]));
      const result = [];
      for (const item of d) {
        const id = String(item.id);
        const before = baseMap.get(id);
        const latest = currentMap.get(id);
        if (!before) {
          result.push(latest ? mergeConcurrent({}, item, latest, path + '[]') : cloneJson(item));
        } else if (!equalJson(item, before)) {
          result.push(latest ? mergeConcurrent(before, item, latest, path + '[]') : cloneJson(item));
        } else if (latest) {
          result.push(cloneJson(latest));
        }
      }
      for (const item of c) {
        const id = String(item.id);
        if (desiredMap.has(id)) continue;
        if (!baseMap.has(id)) result.push(cloneJson(item));
        else if (!equalJson(item, baseMap.get(id))) result.push(cloneJson(item));
      }
      return result;
    }
    if (path.endsWith('.socialLinks') || path.endsWith('.sources')) {
      return [...new Set([...c, ...d])];
    }
    return cloneJson(desired);
  }

  if (base && desired && current &&
      typeof base === 'object' && typeof desired === 'object' && typeof current === 'object' &&
      !Array.isArray(base) && !Array.isArray(desired) && !Array.isArray(current)) {
    const result = cloneJson(current);
    if (path === 'researchUsage' || path === 'generationUsage') {
      const keys = new Set([...Object.keys(base), ...Object.keys(desired)]);
      for (const key of keys) {
        const before = Number(base[key] || 0);
        const after = Number(desired[key] || 0);
        if (after !== before) result[key] = Math.max(0, Number(current[key] || 0) + (after - before));
      }
      return result;
    }
    const keys = new Set([...Object.keys(base), ...Object.keys(desired)]);
    for (const key of keys) {
      const hadBefore = Object.prototype.hasOwnProperty.call(base, key);
      const hasDesired = Object.prototype.hasOwnProperty.call(desired, key);
      const hasCurrent = Object.prototype.hasOwnProperty.call(current, key);
      if (hadBefore === hasDesired && (!hadBefore || equalJson(base[key], desired[key]))) continue;
      if (!hasDesired) {
        if (hasCurrent && equalJson(current[key], base[key])) delete result[key];
        continue;
      }
      if (!hasCurrent) {
        result[key] = cloneJson(desired[key]);
      } else {
        result[key] = mergeConcurrent(
          hadBefore ? base[key] : undefined,
          desired[key],
          current[key],
          path ? path + '.' + key : key
        );
      }
    }
    return result;
  }
  return cloneJson(desired);
}

function applyObjectInPlace(target, source) {
  for (const key of Object.keys(target)) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) delete target[key];
  }
  for (const [key, value] of Object.entries(source)) {
    if (Array.isArray(value) && Array.isArray(target[key])) {
      applyArrayInPlace(target[key], value);
    } else if (value && typeof value === 'object' && !Array.isArray(value) &&
               target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) {
      applyObjectInPlace(target[key], value);
    } else {
      target[key] = cloneJson(value);
    }
  }
}

function applyArrayInPlace(target, source) {
  const keyed = source.every(item => item && typeof item === 'object' && !Array.isArray(item) && item.id);
  if (!keyed) {
    target.splice(0, target.length, ...cloneJson(source));
    return;
  }
  const existing = new Map(target.map(item => [String(item.id), item]));
  const next = source.map(item => {
    const found = existing.get(String(item.id));
    if (found) {
      applyObjectInPlace(found, item);
      return found;
    }
    return cloneJson(item);
  });
  target.splice(0, target.length, ...next);
}

export async function readState() {
  try {
    const result = await get(STATE_PATH, { access: 'private', useCache: false });
    if (!result) {
      const state = emptyState();
      state._storageSnapshot = cloneJson(storagePayload(state));
      return state;
    }
    const raw = await new Response(result.stream).text();
    const parsed = JSON.parse(raw);
    const state = { ...emptyState(), ...parsed, _storageEtag: result.blob?.etag || null };
    state._storageSnapshot = cloneJson(storagePayload(state));
    return state;
  } catch (error) {
    const message = String(error?.message || error);
    if (/not.?found|does not exist|404|blob_not_found/i.test(message)) {
      const state = emptyState();
      state._storageSnapshot = cloneJson(storagePayload(state));
      return state;
    }
    throw error;
  }
}

let workspaceWriteQueue = Promise.resolve();

export async function writeState(state) {
  // This is a single-owner workspace. Serialize writes within each warm
  // function instance, read the latest private Blob version from origin,
  // merge this request's changes, and overwrite without a stale If-Match
  // precondition. Blob ETag preconditions were repeatedly failing in the
  // deployed serverless runtime even after consistent reads.
  const operation = workspaceWriteQueue.then(async () => {
    const base = cloneJson(state._storageSnapshot || emptyState());
    const desired = storagePayload(state);
    const latest = await readState();
    const latestPayload = storagePayload(latest);
    const merged = mergeConcurrent(base, desired, latestPayload);
    merged.updatedAt = new Date().toISOString();

    const result = await put(STATE_PATH, JSON.stringify(merged), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json; charset=utf-8'
    });

    applyObjectInPlace(state, merged);
    state._storageEtag = result.etag || null;
    state._storageSnapshot = cloneJson(merged);
    return state;
  });

  workspaceWriteQueue = operation.catch(() => {});
  return operation;
}

export function json(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(payload));
}

export async function bodyJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('Request body is too large.');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function safeString(value, max = 240) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

function parseCookies(req) {
  const header = String(req.headers.cookie || '');
  return Object.fromEntries(header.split(';').map(part => {
    const i = part.indexOf('=');
    return i < 0 ? ['', ''] : [part.slice(0, i).trim(), part.slice(i + 1).trim()];
  }).filter(pair => pair[0]));
}

function sign(value) {
  return crypto.createHmac('sha256', process.env.SESSION_SECRET || '').update(value).digest('base64url');
}

export function ownerSessionValid(req) {
  if (!process.env.SESSION_SECRET) return false;
  const cookie = parseCookies(req).as_owner || '';
  const parts = cookie.split('.');
  if (parts.length !== 2) return false;
  const expires = Number(parts[0]);
  if (!Number.isFinite(expires) || expires < Date.now()) return false;
  const expected = sign(parts[0]);
  const a = Buffer.from(expected);
  const b = Buffer.from(parts[1]);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function setOwnerCookie(res, req) {
  const expires = String(Date.now() + 12 * 60 * 60 * 1000);
  const token = expires + '.' + sign(expires);
  const secure = req?.headers?.['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production';
  res.setHeader('Set-Cookie', 'as_owner=' + token + '; Path=/; HttpOnly;' + (secure ? ' Secure;' : '') + ' SameSite=Lax; Max-Age=43200');
}

export function clearOwnerCookie(res, req) {
  const secure = req?.headers?.['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production';
  res.setHeader('Set-Cookie', 'as_owner=; Path=/; HttpOnly;' + (secure ? ' Secure;' : '') + ' SameSite=Lax; Max-Age=0');
}

export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

export function verifyOwnerPassword(password) {
  const salt = process.env.OWNER_PASSWORD_SALT || '';
  const expected = process.env.OWNER_PASSWORD_HASH || '';
  if (!salt || !expected || !password) return false;
  const candidate = crypto.scryptSync(String(password), Buffer.from(salt, 'hex'), 64).toString('hex');
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function defaultPrice(country) {
  const isIndia = /^(india|in)$/i.test(String(country || '').trim());
  return isIndia ? { currency: 'INR', amount: 5000 } : { currency: 'USD', amount: 300 };
}

export function publicProspect(lead) {
  const { previewToken, ...safe } = lead;
  return safe;
}

const palettes = {
  warm: { bg: '#f6f1e9', paper: '#fffdf8', ink: '#242a26', muted: '#65716a', accent: '#a65d3b', dark: '#243b35', line: '#e6ded2' },
  modern: { bg: '#f2f5f7', paper: '#ffffff', ink: '#172b3a', muted: '#627281', accent: '#167d85', dark: '#122c3c', line: '#dce5e9' },
  luxe: { bg: '#f5f0e8', paper: '#fffdf9', ink: '#24211d', muted: '#756e64', accent: '#a5844e', dark: '#211e1a', line: '#e5ddd0' },
  fresh: { bg: '#eff5ed', paper: '#ffffff', ink: '#20352a', muted: '#68796d', accent: '#4c8b65', dark: '#1e3b2a', line: '#dbe7dc' },
  bold: { bg: '#f2f0ee', paper: '#ffffff', ink: '#1d2027', muted: '#686b73', accent: '#e06439', dark: '#20242d', line: '#dedbd7' }
};

function textList(items, className) {
  return (Array.isArray(items) ? items : []).slice(0, 8).map(item => {
    const title = typeof item === 'string' ? item : item.title || item.name || '';
    const description = typeof item === 'string' ? '' : item.description || '';
    return '<article class="tile"><span class="tile-mark">✳</span><h3>' + escapeHtml(title) + '</h3><p>' + escapeHtml(description) + '</p></article>';
  }).join('');
}

function renderCafeWebsite(lead, site, palette) {
  const name = escapeHtml(lead.name || site.businessName || 'The Cafe');
  const city = [lead.city, lead.country].filter(Boolean).map(escapeHtml).join(', ');
  const addressRaw = String(lead.address || '').trim();
  const address = escapeHtml(addressRaw || city || 'Location details to be confirmed');
  const phoneRaw = String(lead.phone || '').trim();
  const emailRaw = String(lead.email || '').trim();
  const phone = phoneRaw ? escapeHtml(phoneRaw) : '';
  const email = emailRaw ? escapeHtml(emailRaw) : '';
  const phoneHref = phoneRaw ? 'tel:' + encodeURIComponent(phoneRaw.replace(/[^\d+]/g, '')) : '';
  const mapQuery = [addressRaw, lead.city, lead.country].filter(Boolean).join(', ');
  const mapUrl = mapQuery ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(mapQuery) : '#visit';
  const title = escapeHtml(site.seoTitle || (name + ' | Cafe'));
  const meta = escapeHtml(site.seoDescription || site.subheadline || ('A cafe website concept for ' + name));
  const tagline = escapeHtml(site.tagline || 'Coffee, company and a little pause');
  const headline = escapeHtml(site.headline || 'Make room for a slower kind of day.');
  const subheadline = escapeHtml(site.subheadline || 'A warm little corner for good coffee, something lovely to eat and moments worth lingering over.');
  const about = escapeHtml(site.about || 'A thoughtful cafe concept built around the simple pleasure of taking a moment for yourself.');
  const cta = escapeHtml(site.ctaLabel || 'Plan your visit');
  const items = (Array.isArray(site.services) ? site.services : []).slice(0, 6);
  const menuItems = items.length ? items : [
    { title: 'Coffee & espresso', description: 'A menu highlight to be confirmed with the cafe.' },
    { title: 'Something freshly baked', description: 'A menu highlight to be confirmed with the cafe.' },
    { title: 'Brunch & light bites', description: 'A menu highlight to be confirmed with the cafe.' }
  ];
  const fallbackImages = [
    'https://images.unsplash.com/photo-1495474472287-4d71bcdd2085?auto=format&fit=crop&w=900&q=85',
    'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=900&q=85',
    'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=900&q=85',
    'https://images.unsplash.com/photo-1555507036-ab1f4038808a?auto=format&fit=crop&w=900&q=85',
    'https://images.unsplash.com/photo-1445116572660-236099ec97a0?auto=format&fit=crop&w=900&q=85',
    'https://images.unsplash.com/photo-1493857671505-72967e2e2760?auto=format&fit=crop&w=900&q=85'
  ];
  const businessImages = (Array.isArray(site.imageAssets) ? site.imageAssets : [])
    .filter(asset => asset && (String(asset.url || '').startsWith('https://') || String(asset.url || '').startsWith('http://')))
    .slice(0, 8);
  const imageAt = index => businessImages[index]?.url || fallbackImages[index % fallbackImages.length];
  const heroImage = imageAt(0);
  const imageFallbackAt = index => ' data-fallback="' + escapeHtml(fallbackImages[index % fallbackImages.length]) + '"';
  const imageSourceLinks = (Array.isArray(site.imageSources) ? site.imageSources : []).slice(0, 4).map((url,index) =>
    '<a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">Photo source ' + (index + 1) + ' ↗</a>'
  ).join(' · ');
  const imageStatusNote = businessImages.length
    ? 'Photos discovered on public business pages. Confirm reuse permission with the business before publishing.'
    : 'Sample café imagery is used because no reliable business-owned photos were found. Replace with approved café photographs before publishing.';
  const menuSourceLinks = (Array.isArray(site.menuSources) ? site.menuSources : []).slice(0, 4).map((url,index) =>
    '<a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">Menu source ' + (index + 1) + ' ↗</a>'
  ).join(' · ');
  const menuMarkup = menuItems.map((item, index) => {
    const itemTitle = escapeHtml(item.title || item.name || ('Cafe highlight ' + (index + 1)));
    const itemDescription = escapeHtml(item.description || 'A menu detail to confirm with the business.');
    const itemPrice = item.price ? '<div class="menu-price">' + escapeHtml(item.price) + '</div>' : '';
    const lower = String(item.title || item.name || '').toLowerCase();
    const kind = /coffee|espresso|latte|cappuccino|tea|drink|matcha|chai/.test(lower) ? 'coffee'
      : /cake|pastry|bake|bread|croissant|sweet|dessert|cookie/.test(lower) ? 'bakes' : 'kitchen';
    const kindLabel = kind === 'coffee' ? 'FROM THE COFFEE BAR' : kind === 'bakes' ? 'FROM THE COUNTER' : 'FROM THE KITCHEN';
    const image = imageAt(index);
    const number = String(index + 1).padStart(2, '0');
    return '<article class="menu-card reveal" data-menu-kind="' + kind + '">' +
      '<div class="menu-card-image"><img src="' + escapeHtml(image) + '" alt="' + itemTitle + '" loading="lazy"' + imageFallbackAt(index) + '><span class="menu-number">' + number + '</span><span class="image-arrow">↗</span></div>' +
      '<div class="menu-card-copy"><div class="menu-kind">' + kindLabel + '</div><h3>' + itemTitle + '</h3><p>' + itemDescription + '</p>' + itemPrice +
      '<button type="button" class="text-link" data-menu-open data-title="' + itemTitle + '" data-description="' + itemDescription + '">Explore this highlight <span>↗</span></button></div></article>';
  }).join('');
  const servicesCount = menuItems.length;
  const socialLinks = (Array.isArray(lead.socialLinks) ? lead.socialLinks : []).map(value => {
    try {
      const url = new URL(String(value || ''));
      if (!['http:', 'https:'].includes(url.protocol)) return '';
      const host = url.hostname.toLowerCase();
      const label = host.includes('instagram') ? 'Instagram' : host.includes('facebook') ? 'Facebook'
        : host.includes('tiktok') ? 'TikTok' : host.includes('linkedin') ? 'LinkedIn'
        : host.includes('youtube') ? 'YouTube' : 'Social';
      return '<a class="social-link" href="' + escapeHtml(url.toString()) + '" target="_blank" rel="noopener noreferrer">' + label + ' ↗</a>';
    } catch { return ''; }
  }).filter(Boolean).join('');
  const contactLine = phone
    ? '<a href="' + phoneHref + '">' + phone + '</a>'
    : (email ? '<a href="mailto:' + email + '">' + email + '</a>' : '<span>Contact details to be confirmed</span>');
  const floatingContact = phone
    ? '<a class="float-action float-primary" href="' + phoneHref + '"><span class="float-icon">↗</span><span>Call the cafe</span></a>'
    : (email ? '<a class="float-action float-primary" href="mailto:' + email + '"><span class="float-icon">↗</span><span>Get in touch</span></a>' : '');
  const gallery = [0,1,2].map((index) => ({ src: imageAt(index), alt: businessImages[index]?.alt || ['Cafe interior','Coffee and drinks','Cafe food and baking'][index] }));
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="description" content="' + meta + '"><meta name="theme-color" content="#f5eee3"><title>' + title + '</title>' +
    '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700;800&family=Playfair+Display:wght@500;600;700&display=swap" rel="stylesheet">' +
    '<style>' +
    ':root{--cream:#f5eee3;--paper:#fffaf2;--ink:#202d27;--muted:#72766d;--rust:#b76542;--olive:#7a8060;--dark:#20352d;--line:#e5d9c9;--shadow:0 24px 70px #35271a18}*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:92px}body{margin:0;background:var(--cream);color:var(--ink);font-family:"DM Sans",Arial,sans-serif;-webkit-font-smoothing:antialiased}a{color:inherit}.concept-bar{background:var(--dark);color:#f7f0e5;text-align:center;padding:9px 16px;font-size:10px;letter-spacing:.17em;text-transform:uppercase}.progress{height:3px;position:fixed;z-index:80;top:0;left:0;width:0;background:var(--rust)}.site-header{position:sticky;top:0;z-index:50;background:#f5eee3eF;backdrop-filter:blur(18px);border-bottom:1px solid #d9cbbb80}.nav-wrap{max-width:1320px;margin:auto;padding:0 5.3%;height:82px;display:flex;align-items:center;justify-content:space-between;gap:24px}.brand-lockup{display:flex;align-items:center;gap:11px;text-decoration:none;min-width:0}.brand-mark{width:38px;height:38px;border-radius:50%;background:var(--dark);color:#f6eee0;display:grid;place-items:center;font-family:"Playfair Display",Georgia,serif;font-size:21px}.brand-name{font-family:"Playfair Display",Georgia,serif;font-size:22px;font-weight:600;letter-spacing:-.04em;white-space:nowrap}.nav-links{display:flex;align-items:center;gap:34px}.nav-links a{text-decoration:none;font-size:12px;font-weight:700;color:#536057;transition:color .2s}.nav-links a:hover{color:var(--rust)}.nav-cta,.btn{display:inline-flex;align-items:center;justify-content:center;gap:10px;text-decoration:none;border:0;border-radius:999px;padding:14px 21px;background:var(--dark);color:#fff8ef;font:700 12px "DM Sans",sans-serif;cursor:pointer;transition:transform .22s,box-shadow .22s,background .22s}.nav-cta:hover,.btn:hover{transform:translateY(-3px);box-shadow:0 12px 26px #20352d2b}.btn-light{background:var(--paper);color:var(--dark);border:1px solid var(--line)}.mobile-menu{display:none;border:1px solid var(--line);background:var(--paper);color:var(--dark);width:42px;height:42px;border-radius:50%;font-size:18px}.hero{max-width:1320px;margin:auto;padding:65px 5.3% 82px;display:grid;grid-template-columns:.86fr 1.14fr;gap:5%;align-items:center;min-height:670px}.hero-copy{position:relative;z-index:2;padding:28px 0}.kicker{display:inline-flex;align-items:center;gap:10px;color:var(--rust);font-size:10px;font-weight:800;letter-spacing:.2em;text-transform:uppercase}.kicker:before{content:"";width:28px;height:1px;background:var(--rust)}.hero h1{font:600 clamp(52px,6vw,84px)/.99 "Playfair Display",Georgia,serif;letter-spacing:-.065em;margin:24px 0 22px;max-width:620px}.hero h1 em{font-weight:500;color:var(--rust)}.hero-lead{font-size:16px;line-height:1.85;color:var(--muted);max-width:470px}.hero-actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:31px}.hero-note{display:flex;align-items:center;gap:12px;margin-top:38px;color:#858276;font-size:10px;letter-spacing:.08em}.note-dot{width:7px;height:7px;border-radius:50%;background:var(--olive);box-shadow:0 0 0 5px #7a80601a}.hero-visual{position:relative;min-height:520px;border-radius:46% 46% 18px 18px;overflow:visible}.hero-photo{position:absolute;inset:0;border-radius:46% 46% 18px 18px;overflow:hidden;background:#b9a78f;box-shadow:var(--shadow)}.hero-photo img{width:100%;height:100%;object-fit:cover;object-position:center 55%;filter:saturate(.9)}.hero-photo:after{content:"";position:absolute;inset:35% 0 0;background:linear-gradient(transparent,#182b238c)}.photo-caption{position:absolute;left:34px;bottom:32px;z-index:2;color:#fff8ed}.photo-caption small{display:block;font-size:9px;letter-spacing:.2em;text-transform:uppercase;opacity:.85}.photo-caption strong{display:block;font:500 30px "Playfair Display",Georgia,serif;margin-top:5px}.float-card{position:absolute;z-index:3;background:var(--paper);box-shadow:0 16px 46px #2c241c25;border:1px solid #fff;border-radius:16px;padding:17px 20px}.float-card-top{top:62px;left:-38px;display:flex;align-items:center;gap:12px}.float-symbol{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;background:#e9e6d6;color:var(--dark);font-size:17px}.float-card small{display:block;color:var(--muted);font-size:9px;letter-spacing:.12em;text-transform:uppercase}.float-card b{font:600 14px "Playfair Display",Georgia,serif}.float-card-bottom{right:-28px;bottom:72px;max-width:190px;transform:rotate(3deg)}.float-card-bottom b{font:500 21px "Playfair Display",Georgia,serif}.float-card-bottom small{margin-top:5px;line-height:1.5}.hero-sticker{position:absolute;right:-23px;top:20px;width:86px;height:86px;border-radius:50%;display:grid;place-items:center;background:var(--rust);color:#fff8ed;text-align:center;z-index:4;transform:rotate(12deg);font:600 11px/1.25 "DM Sans",sans-serif;letter-spacing:.08em;text-transform:uppercase;border:5px solid var(--cream);box-shadow:0 8px 25px #8b4d3433}.ticker{background:var(--dark);color:#f6eee1;overflow:hidden;padding:19px 0;border-block:1px solid #ffffff12}.ticker-track{display:flex;align-items:center;justify-content:center;gap:36px;white-space:nowrap;font:500 16px "Playfair Display",Georgia,serif}.ticker-track span{color:#d49a72;font-size:20px}.section-shell{max-width:1320px;margin:auto;padding:105px 5.3%}.section-head{display:flex;align-items:end;justify-content:space-between;gap:30px;margin-bottom:36px}.section-kicker{color:var(--rust);font-size:10px;font-weight:800;letter-spacing:.2em;text-transform:uppercase}.section-head h2,.story-copy h2,.visit-copy h2{font:600 clamp(39px,5vw,64px)/1.03 "Playfair Display",Georgia,serif;letter-spacing:-.055em;margin:14px 0 0}.section-head p{max-width:340px;color:var(--muted);font-size:13px;line-height:1.8;margin:0 0 5px}.menu-filters{display:flex;gap:8px;flex-wrap:wrap;margin:28px 0 25px}.filter-btn{border:1px solid var(--line);background:transparent;color:#687066;border-radius:999px;padding:10px 17px;font:700 10px "DM Sans",sans-serif;cursor:pointer;transition:.2s}.filter-btn.active,.filter-btn:hover{background:var(--dark);border-color:var(--dark);color:#fff}.menu-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:21px}.menu-card{background:var(--paper);border:1px solid #e6dbcc;border-radius:16px;overflow:hidden;box-shadow:0 8px 30px #30241708;transition:transform .3s,box-shadow .3s}.menu-card:hover{transform:translateY(-8px);box-shadow:0 22px 48px #30241718}.menu-card[hidden]{display:none}.menu-card-image{height:235px;position:relative;overflow:hidden;background:#d0c0aa}.menu-card-image img{width:100%;height:100%;object-fit:cover;transition:transform .7s}.menu-card:hover .menu-card-image img{transform:scale(1.06)}.menu-number{position:absolute;left:15px;top:15px;background:#f9f2e8eF;color:var(--dark);border-radius:999px;padding:7px 11px;font-size:9px;font-weight:800;letter-spacing:.12em}.image-arrow{position:absolute;right:15px;bottom:15px;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:var(--paper);color:var(--dark);font-size:17px}.menu-card-copy{padding:22px 23px 24px}.menu-price{display:inline-flex;margin-top:5px;padding:6px 10px;border-radius:999px;background:#eee5d8;color:var(--dark);font-size:10px;font-weight:800}.menu-kind{font-size:9px;font-weight:800;color:var(--rust);letter-spacing:.16em}.menu-card h3{font:600 25px "Playfair Display",Georgia,serif;margin:10px 0 8px}.menu-card p{color:var(--muted);font-size:12px;line-height:1.75;min-height:43px}.text-link{border:0;background:transparent;padding:10px 0 0;color:var(--dark);font:800 10px "DM Sans",sans-serif;cursor:pointer}.text-link span{color:var(--rust);font-size:15px;margin-left:6px}.menu-footnote{color:#8a887e;font-size:10px;margin-top:18px}.story-section{background:#e9e4d7}.story-grid{display:grid;grid-template-columns:1.05fr .95fr;gap:8%;align-items:center}.story-photo{position:relative;min-height:495px;border-radius:18px;overflow:hidden;box-shadow:var(--shadow)}.story-photo img{width:100%;height:100%;position:absolute;inset:0;object-fit:cover}.story-photo:after{content:"";position:absolute;inset:50% 0 0;background:linear-gradient(transparent,#1d3028a8)}.story-photo-caption{position:absolute;z-index:1;left:27px;bottom:26px;color:white;font:500 25px "Playfair Display",Georgia,serif}.story-copy p{font:16px/1.9 "DM Sans",sans-serif;color:#6e756a;margin:25px 0}.story-signoff{display:inline-flex;align-items:center;gap:10px;color:var(--rust);font:italic 22px "Playfair Display",Georgia,serif}.story-signoff:before{content:"";width:28px;height:1px;background:var(--rust)}.gallery-section{padding-top:95px;padding-bottom:110px}.gallery-grid{display:grid;grid-template-columns:1.25fr .75fr .75fr;gap:16px;height:345px;margin-top:35px}.gallery-item{position:relative;overflow:hidden;border-radius:14px;background:#cbb99e}.gallery-item img{width:100%;height:100%;object-fit:cover;transition:transform .7s}.gallery-item:hover img{transform:scale(1.06)}.gallery-item span{position:absolute;left:17px;bottom:16px;color:white;text-shadow:0 2px 12px #0008;font-size:10px;letter-spacing:.12em;text-transform:uppercase}.visit-section{background:var(--dark);color:#faf2e6}.visit-grid{display:grid;grid-template-columns:1fr 1fr;gap:8%;align-items:center}.visit-copy h2{color:#fff5e9}.visit-copy p{color:#c9d0c7;line-height:1.8;font-size:14px;max-width:450px;margin:23px 0}.visit-panel{border:1px solid #ffffff2d;border-radius:16px;padding:29px;background:#ffffff0a;backdrop-filter:blur(9px)}.visit-row{display:grid;grid-template-columns:92px 1fr;gap:15px;padding:14px 0;border-bottom:1px solid #ffffff22;font-size:12px;line-height:1.7}.visit-row:last-child{border-bottom:0}.visit-row span:first-child{color:#d39b76;font-size:9px;font-weight:800;letter-spacing:.14em;text-transform:uppercase}.visit-row a{color:#fff5e9;text-decoration:none;overflow-wrap:anywhere}.visit-row a:hover{text-decoration:underline}.visit-actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:23px}.visit-actions .btn{background:#f6eee1;color:var(--dark)}.visit-actions .btn-outline{border:1px solid #ffffff66;background:transparent;color:#fff5e9}.footer{background:#172a23;color:#e9e7db;padding:38px 5.3%}.footer-inner{max-width:1320px;margin:auto;display:flex;align-items:center;justify-content:space-between;gap:20px}.footer-brand{font:600 22px "Playfair Display",Georgia,serif}.footer-note{color:#a9b0a5;font-size:10px;line-height:1.6;text-align:right}.footer-social{display:flex;gap:15px;flex-wrap:wrap;margin-top:10px}.footer-social a{color:#dfb08f;font-size:10px;text-decoration:none}.floating-dock{position:fixed;z-index:45;right:24px;bottom:22px;display:flex;gap:8px;align-items:center}.float-action{display:inline-flex;align-items:center;gap:9px;padding:11px 16px 11px 11px;border-radius:999px;background:#fffaf2;color:var(--dark);text-decoration:none;box-shadow:0 12px 35px #1115;font-size:10px;font-weight:800;transition:transform .2s}.float-action:hover{transform:translateY(-4px)}.float-primary{background:var(--rust);color:white}.float-icon{display:grid;place-items:center;width:26px;height:26px;border-radius:50%;background:#ffffff2b;font-size:15px}.item-dialog{width:min(480px,calc(100% - 30px));border:1px solid var(--line);border-radius:18px;padding:0;background:var(--paper);color:var(--ink);box-shadow:0 30px 100px #0005}.item-dialog::backdrop{background:#14241d9c;backdrop-filter:blur(5px)}.dialog-inner{padding:32px}.dialog-close{float:right;border:0;border-radius:50%;width:34px;height:34px;background:#eee7db;font-size:18px;cursor:pointer}.dialog-label{font-size:9px;letter-spacing:.18em;color:var(--rust);font-weight:800}.dialog-inner h3{font:600 32px "Playfair Display",Georgia,serif;margin:16px 0 8px}.dialog-inner p{font-size:13px;line-height:1.8;color:var(--muted)}.reveal{opacity:1;transform:none;transition:transform .65s,box-shadow .3s}.reveal.visible{opacity:1;transform:none}.reveal.visible{opacity:1;transform:translateY(0)}.concept-disclaimer{font-size:9px;color:#aeb6ab;margin-top:21px;line-height:1.6}@media(max-width:980px){.hero{grid-template-columns:1fr 1fr;gap:5%;min-height:600px}.hero h1{font-size:clamp(48px,6vw,68px)}.hero-visual{min-height:440px}.menu-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.float-card-top{left:-18px}.float-card-bottom{right:-12px}.gallery-grid{height:290px}}@media(max-width:700px){.nav-wrap{height:69px;padding:0 20px}.brand-name{font-size:19px}.nav-cta{display:none}.mobile-menu{display:block}.nav-links{display:none;position:absolute;top:69px;left:0;right:0;background:var(--paper);padding:18px 22px 23px;border-bottom:1px solid var(--line);box-shadow:0 16px 24px #241a1112;flex-direction:column;align-items:flex-start;gap:18px}.nav-links.open{display:flex}.hero{display:flex;flex-direction:column-reverse;padding:35px 22px 60px;gap:22px;min-height:0}.hero-visual{width:100%;min-height:360px}.hero-copy{padding:12px 0}.hero h1{font-size:clamp(48px,14vw,68px)}.hero-lead{font-size:14px}.float-card-top{top:25px;left:-5px;transform:scale(.88);transform-origin:left top}.float-card-bottom{right:-6px;bottom:28px;transform:scale(.86) rotate(3deg);transform-origin:right bottom}.hero-sticker{right:-5px;width:69px;height:69px;font-size:9px}.ticker-track{justify-content:flex-start;padding-left:22px;font-size:14px}.section-shell{padding:72px 22px}.section-head{display:block}.section-head p{margin-top:17px}.menu-grid{grid-template-columns:1fr;gap:15px}.menu-card-image{height:245px}.story-grid,.visit-grid{grid-template-columns:1fr;gap:35px}.story-photo{min-height:330px}.gallery-grid{grid-template-columns:1fr 1fr;height:auto;grid-auto-rows:180px}.gallery-item:first-child{grid-column:1/-1;grid-row:span 1}.visit-panel{padding:20px}.visit-row{grid-template-columns:82px 1fr}.footer-inner{display:block}.footer-note{text-align:left;margin-top:13px}.floating-dock{left:13px;right:13px;bottom:12px;justify-content:center}.float-action{flex:1;justify-content:center;padding:9px 12px}.concept-bar{font-size:8px;letter-spacing:.1em}.reveal{opacity:1;transform:none}}@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}*,*:before,*:after{transition:none!important;animation:none!important;scroll-behavior:auto!important}}' +
    '</style></head><body><div class="progress" id="scrollProgress"></div><div class="concept-bar">A website concept created for review · Business details and menu require confirmation</div>' +
    '<header class="site-header"><div class="nav-wrap"><a class="brand-lockup" href="#home"><span class="brand-mark">✳</span><span class="brand-name">' + name + '</span></a>' +
    '<nav class="nav-links" id="siteNav"><a href="#home">Home</a><a href="#menu">Menu</a><a href="#story">Our story</a><a href="#visit">Find us</a></nav>' +
    '<a class="nav-cta" href="#visit">' + cta + ' <span>↗</span></a><button class="mobile-menu" id="mobileMenu" aria-label="Open navigation" aria-expanded="false">☰</button></div></header>' +
    '<main id="home"><section class="hero"><div class="hero-copy reveal"><div class="kicker">' + tagline + '</div><h1>' + headline + '</h1><p class="hero-lead">' + subheadline + '</p><div class="hero-actions"><a class="btn" href="#menu">Explore the menu <span>↓</span></a><a class="btn btn-light" href="#visit">Find your way <span>↗</span></a></div><div class="hero-note"><span class="note-dot"></span><span>' + (city || 'A place to pause') + ' · Cafe website concept</span></div></div>' +
    '<div class="hero-visual reveal"><div class="hero-photo"><img src="' + escapeHtml(heroImage) + '" alt="' + escapeHtml(businessImages[0]?.alt || 'Cafe interior and atmosphere') + '" fetchpriority="high"' + imageFallbackAt(2) + '><div class="photo-caption"><small>TAKE A MOMENT</small><strong>Stay for a little longer.</strong></div></div>' +
    '<div class="float-card float-card-top"><span class="float-symbol">✳</span><div><small>A LITTLE PAUSE</small><b>Made for your moment</b></div></div><div class="float-card float-card-bottom"><b>Good things<br>happen over coffee.</b><small>A warm cafe concept with a menu worth exploring.</small></div><div class="hero-sticker">SLOW<br>DOWN<br>♡</div></div></section>' +
    '<div class="ticker"><div class="ticker-track">GOOD COFFEE <span>✳</span> SLOW MOMENTS <span>✳</span> SOMETHING DELICIOUS <span>✳</span> MEET, EAT, REPEAT <span>✳</span> GOOD COFFEE <span>✳</span></div></div>' +
    '<section class="section-shell" id="menu"><div class="section-head reveal"><div><div class="section-kicker">A TASTE OF THE GOOD STUFF</div><h2>Little highlights,<br>big happy moments.</h2></div><p>A glimpse of the menu direction. Browse a highlight, find something that catches your eye, and check with the cafe for the latest offering.</p></div>' +
    '<div class="menu-filters" role="group" aria-label="Filter menu highlights"><button class="filter-btn active" data-filter="all" aria-pressed="true">Everything</button><button class="filter-btn" data-filter="coffee" aria-pressed="false">Coffee bar</button><button class="filter-btn" data-filter="bakes" aria-pressed="false">Bakes & sweets</button><button class="filter-btn" data-filter="kitchen" aria-pressed="false">Kitchen</button></div>' +
    '<div class="menu-grid" id="menuGrid">' + menuMarkup + '</div><div class="menu-footnote">Menu highlights are concept copy only. Confirm actual items, ingredients, prices and availability with the business before publication.</div></section>' +
    '<section class="story-section" id="story"><div class="section-shell story-grid"><div class="story-photo reveal"><img src="' + gallery[0].src + '" alt="' + gallery[0].alt + '" loading="lazy"><div class="story-photo-caption">A space to slow down.</div></div><div class="story-copy reveal"><div class="section-kicker">A LITTLE ABOUT US</div><h2>More than a coffee stop.</h2><p>' + about + '</p><div class="story-signoff">Come as you are.</div></div></div></section>' +
    '<section class="section-shell gallery-section"><div class="section-head reveal"><div><div class="section-kicker">THE LITTLE DETAILS</div><h2>A mood, a moment,<br>your new favourite pause.</h2></div><p>Thoughtful visuals bring the cafe story to life. ' + imageStatusNote + ' </p></div><div class="gallery-grid">' +
    gallery.map((item,index) => '<a class="gallery-item reveal" href="#menu" aria-label="Explore the menu"><img src="' + escapeHtml(item.src) + '" alt="' + escapeHtml(item.alt) + '" loading="lazy"' + imageFallbackAt(index+3) + '><span>' + (index === 0 ? 'The atmosphere' : index === 1 ? 'Coffee moments' : 'Something fresh') + ' ↗</span></a>').join('') +
    '</div></section>' +
    '<section class="visit-section" id="visit"><div class="section-shell visit-grid"><div class="visit-copy reveal"><div class="section-kicker">YOUR NEXT LITTLE OUTING</div><h2>Make a little time<br>for something lovely.</h2><p>Drop by, get in touch or find the cafe on the map. Confirm the latest opening hours and availability directly with the business before visiting.</p><div class="visit-actions"><a class="btn" href="' + mapUrl + '" target="_blank" rel="noopener noreferrer">Get directions ↗</a>' + (phone ? '<a class="btn btn-outline" href="' + phoneHref + '">Call the cafe</a>' : '') + '</div></div>' +
    '<div class="visit-panel reveal"><div class="visit-row"><span>Find us</span><span>' + address + '</span></div><div class="visit-row"><span>Call</span><span>' + (phone ? '<a href="' + phoneHref + '">' + phone + '</a>' : 'Phone details to be confirmed') + '</span></div><div class="visit-row"><span>Write</span><span>' + (email ? '<a href="mailto:' + email + '">' + email + '</a>' : 'Email details to be confirmed') + '</span></div><div class="visit-row"><span>Online</span><span>' + (socialLinks || 'Social links to be confirmed') + '</span></div></div></div></section></main>' +
    '<footer class="footer"><div class="footer-inner"><div><div class="footer-brand">' + name + '</div><div class="footer-social">' + socialLinks + '</div></div><div class="footer-note">A cafe website concept · ' + (city || 'Location to be confirmed') + '<div class="concept-disclaimer">' + imageStatusNote + ' Confirm menu, prices and opening hours with the business before publishing. ' + imageSourceLinks + (menuSourceLinks ? ' · ' + menuSourceLinks : '') + '</div></div></div></footer>' +
    '<div class="floating-dock">' + floatingContact + '<a class="float-action" href="' + mapUrl + '" target="_blank" rel="noopener noreferrer"><span class="float-icon">⌖</span><span>Directions</span></a></div>' +
    '<dialog class="item-dialog" id="menuDialog"><div class="dialog-inner"><button class="dialog-close" id="dialogClose" aria-label="Close dialog">×</button><div class="dialog-label">MENU CONCEPT HIGHLIGHT</div><h3 id="dialogTitle">Explore</h3><p id="dialogDescription"></p><a class="btn" href="#visit" id="dialogVisit">Ask the cafe ↗</a></div></dialog>' +
    '<script>(function(){const nav=document.getElementById("siteNav"),toggle=document.getElementById("mobileMenu");if(toggle){toggle.addEventListener("click",function(){const open=nav.classList.toggle("open");toggle.setAttribute("aria-expanded",String(open));toggle.textContent=open?"×":"☰";});nav.querySelectorAll("a").forEach(function(a){a.addEventListener("click",function(){nav.classList.remove("open");toggle.setAttribute("aria-expanded","false");toggle.textContent="☰";});});}const filters=document.querySelectorAll("[data-filter]");filters.forEach(function(btn){btn.addEventListener("click",function(){filters.forEach(function(b){b.classList.remove("active");b.setAttribute("aria-pressed","false");});btn.classList.add("active");btn.setAttribute("aria-pressed","true");const type=btn.getAttribute("data-filter");document.querySelectorAll("[data-menu-kind]").forEach(function(card){card.hidden=type!=="all"&&card.getAttribute("data-menu-kind")!==type;});});});const dialog=document.getElementById("menuDialog");document.querySelectorAll("[data-menu-open]").forEach(function(btn){btn.addEventListener("click",function(){document.getElementById("dialogTitle").textContent=btn.getAttribute("data-title")||"Menu highlight";document.getElementById("dialogDescription").textContent=btn.getAttribute("data-description")||"Please confirm current menu details with the cafe.";dialog.showModal();});});document.getElementById("dialogClose").addEventListener("click",function(){dialog.close();});dialog.addEventListener("click",function(event){if(event.target===dialog)dialog.close();});document.querySelectorAll('img[data-fallback]').forEach(function(img){img.addEventListener('error',function(){const fallback=img.getAttribute('data-fallback');if(fallback&&img.src!==fallback){img.src=fallback;}});});document.querySelectorAll("img[data-fallback]").forEach(function(img){img.addEventListener("error",function(){const fallback=img.getAttribute("data-fallback");if(fallback&&img.src!==fallback){img.src=fallback;}});});const progress=document.getElementById("scrollProgress");function updateProgress(){const max=document.documentElement.scrollHeight-window.innerHeight;progress.style.width=(max>0?(window.scrollY/max)*100:0)+"%";}window.addEventListener("scroll",updateProgress,{passive:true});updateProgress();if("IntersectionObserver"in window&&!window.matchMedia("(prefers-reduced-motion: reduce)").matches){const observer=new IntersectionObserver(function(entries){entries.forEach(function(entry){if(entry.isIntersecting){entry.target.classList.add("visible");observer.unobserve(entry.target);}});},{threshold:.12});document.querySelectorAll(".reveal").forEach(function(el){observer.observe(el);});}else{document.querySelectorAll(".reveal").forEach(function(el){el.classList.add("visible");});}})();</script></body></html>';
}

export function renderWebsite(lead) {
  const site = lead.site || {};
  const p = palettes[site.theme] || palettes.warm;
  const category = String(lead.category || '').toLowerCase();
  if (/cafe|coffee|bakery|restaurant|brunch|bistro|food/.test(category)) {
    return renderCafeWebsite(lead, site, p);
  }

  const name = escapeHtml(lead.name || site.businessName || 'Business');
  const city = [lead.city, lead.country].filter(Boolean).map(escapeHtml).join(', ');
  const services = textList(site.services, 'service');
  const features = textList(site.features, 'feature');
  const sections = (Array.isArray(site.sections) ? site.sections : []).slice(0, 5).map(section =>
    '<section class="section"><div class="eyebrow">' + escapeHtml(section.eyebrow || 'Discover') + '</div><h2>' + escapeHtml(section.title || 'Made with care.') + '</h2><p class="section-copy">' + escapeHtml(section.description || '') + '</p></section>'
  ).join('');
  const websiteTitle = escapeHtml(site.seoTitle || (name + ' | Official Website Concept'));
  const meta = escapeHtml(site.seoDescription || site.subheadline || 'A website concept for ' + name);
  const headline = escapeHtml(site.headline || 'A better experience starts here.');
  const subheadline = escapeHtml(site.subheadline || 'Discover thoughtful service, clear information and an easier way to connect.');
  const tagline = escapeHtml(site.tagline || 'A more considered experience');
  const about = escapeHtml(site.about || 'A welcoming place built around quality, care and personal service.');
  const cta = escapeHtml(site.ctaLabel || 'Get in touch');
  const email = lead.email ? '<a href="mailto:' + escapeHtml(lead.email) + '">' + escapeHtml(lead.email) + '</a>' : '<span>Contact details to be confirmed</span>';
  const phone = lead.phone ? '<a href="tel:' + escapeHtml(lead.phone) + '">' + escapeHtml(lead.phone) + '</a>' : '';
  const address = city ? '<p>' + city + '</p>' : '';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="description" content="' + meta + '"><title>' + websiteTitle + '</title><style>' +
    '*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:' + p.bg + ';color:' + p.ink + ';font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.draft{padding:9px 18px;background:#172a2d;color:#e7f0eb;text-align:center;font-size:10px;letter-spacing:.16em;text-transform:uppercase}.shell{max-width:1160px;padding:0 28px;margin:auto}.nav{height:82px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid ' + p.line + '}.brand{font-weight:800;font-size:19px;letter-spacing:-.05em}.nav a,.button{background:' + p.dark + ';color:white;text-decoration:none;border-radius:999px;padding:13px 21px;font-size:13px;font-weight:700}.hero{min-height:610px;display:grid;grid-template-columns:1.05fr .95fr;gap:52px;align-items:center;padding:75px 0}.eyebrow{font-size:11px;font-weight:800;letter-spacing:.18em;text-transform:uppercase;color:' + p.accent + '}.hero h1{font-family:Georgia,serif;font-weight:400;font-size:clamp(48px,6.5vw,82px);letter-spacing:-.055em;line-height:.98;margin:20px 0}.hero p{font-size:18px;line-height:1.75;color:' + p.muted + ';max-width:580px}.hero .button{display:inline-block;margin-top:18px;background:' + p.accent + '}.visual{min-height:440px;position:relative;overflow:hidden;border-radius:46% 46% 10px 10px;background:linear-gradient(140deg,' + p.accent + '25,' + p.dark + ' 90%)}.visual:before{content:"";position:absolute;width:74%;height:74%;border:1px solid #ffffff75;border-radius:50%;left:13%;top:13%;box-shadow:0 0 0 28px #ffffff13,0 0 0 58px #ffffff0c}.visual:after{content:"";position:absolute;width:48%;height:48%;background:linear-gradient(140deg,#ffffff55,#ffffff08);border-radius:50%;left:26%;top:26%}.section{padding:75px 0;border-top:1px solid ' + p.line + '}.section h2{font:400 clamp(34px,4vw,52px)/1.08 Georgia,serif;letter-spacing:-.04em;margin:14px 0}.section-copy{max-width:760px;font:20px/1.75 Georgia,serif;color:' + p.muted + '}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:34px}.tile{background:' + p.paper + ';border:1px solid ' + p.line + ';border-radius:14px;padding:25px;min-height:190px}.tile-mark{font-size:22px;color:' + p.accent + '}.tile h3{margin:22px 0 8px;font-size:17px}.tile p{color:' + p.muted + ';line-height:1.65;font-size:14px}.about{background:' + p.dark + ';color:#fff;border-radius:18px;padding:58px;margin:45px 0}.about p{font:24px/1.65 Georgia,serif;color:#d5dfd9;max-width:800px}.footer{background:' + p.dark + ';color:#fff;margin-top:80px;padding:70px 0}.footer h2{font:400 clamp(38px,5vw,60px)/1.05 Georgia,serif;margin:14px 0}.footer p{color:#d4dfd8;line-height:1.7}.footer .button{display:inline-block;margin-top:16px;background:' + p.accent + '}.footer a{color:#fff}.fine{font-size:10px;opacity:.65;margin-top:38px;letter-spacing:.04em}@media(max-width:760px){.shell{padding:0 19px}.hero{grid-template-columns:1fr;padding:48px 0;gap:30px}.visual{min-height:265px;grid-row:1}.hero h1{font-size:54px}.grid{grid-template-columns:1fr}.about{padding:30px}.nav{height:70px}}' +
    '</style></head><body><div class="draft">Website concept prepared for your review · Not yet an official website</div><div class="shell"><header class="nav"><div class="brand">' + name + '</div><a href="#contact">' + cta + '</a></header><main><section class="hero"><div><div class="eyebrow">' + tagline + '</div><h1>' + headline + '</h1><p>' + subheadline + '</p><a class="button" href="#contact">' + cta + '</a></div><div class="visual" role="img" aria-label="Abstract brand artwork"></div></section>' +
    '<section class="section"><div class="eyebrow">What we do</div><h2>Good work. A thoughtful experience.</h2><div class="grid">' + (services || '<article class="tile"><span class="tile-mark">✳</span><h3>Personal service</h3><p>Service information can be confirmed with the business.</p></article>') + '</div></section>' +
    '<section class="about"><div class="eyebrow">About ' + name + '</div><p>' + about + '</p></section>' +
    (features ? '<section class="section"><div class="eyebrow">The difference</div><h2>Designed around what matters.</h2><div class="grid">' + features + '</div></section>' : '') + sections +
    '</main></div><footer class="footer" id="contact"><div class="shell"><div class="eyebrow">Let us connect</div><h2>We would love to hear from you.</h2>' + address + '<p>' + email + '</p>' + (phone ? '<p>' + phone + '</p>' : '') + '<a class="button" href="#contact">' + cta + '</a><div class="fine">Concept design only. Confirm business facts, services, contact details, photography, legal notices and all content before publication.</div></div></footer></body></html>';
}

export function makeId(prefix = 'lead') {
  return prefix + '_' + crypto.randomBytes(9).toString('hex');
}

export function constantTimeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
