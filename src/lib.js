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

export async function writeState(state) {
  let base = cloneJson(state._storageSnapshot || emptyState());
  let desired = storagePayload(state);
  let etag = state._storageEtag || null;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    desired.updatedAt = new Date().toISOString();
    try {
      const result = await put(STATE_PATH, JSON.stringify(desired), {
        access: 'private',
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: 'application/json; charset=utf-8',
        ...(etag ? { ifMatch: etag } : {})
      });
      applyObjectInPlace(state, desired);
      state._storageEtag = result.etag || null;
      state._storageSnapshot = cloneJson(desired);
      return state;
    } catch (error) {
      const message = String(error?.message || error);
      if (!/precondition failed|etag mismatch|\b412\b/i.test(message) || attempt === 4) throw error;

      // Another request wrote the workspace after this request read it.
      // Re-read, merge this request's field-level changes onto the newest
      // state, preserve prospect/payment rows, then retry with the new ETag.
      const latest = await readState();
      const latestPayload = storagePayload(latest);
      const rebased = mergeConcurrent(base, desired, latestPayload);
      applyObjectInPlace(state, rebased);
      base = latestPayload;
      desired = storagePayload(state);
      etag = latest._storageEtag || null;
      state._storageEtag = etag;
      state._storageSnapshot = cloneJson(base);
    }
  }
  throw new Error('Workspace changed repeatedly while saving. Please retry the last action.');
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

export function renderWebsite(lead) {
  const site = lead.site || {};
  const p = palettes[site.theme] || palettes.modern;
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
