import crypto from 'node:crypto';
import { generateText, gateway } from 'ai';
import {
  bodyJson, clearOwnerCookie, constantTimeEqual, defaultPrice, emptyState, escapeHtml,
  json, makeId, ownerSessionValid, publicProspect, readState, renderWebsite, safeString,
  sameOrigin, setOwnerCookie, verifyOwnerPassword, writeState
} from './lib.js';

const attempts = new Map();
let lastGeoRequestAt = 0;
let lastOverpassRequestAt = 0;

export async function login(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'Request origin rejected.' });
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0];
  const attempt = attempts.get(ip) || { count: 0, until: 0 };
  if (attempt.until > Date.now()) return json(res, 429, { error: 'Too many attempts. Try again later.' });
  const body = await bodyJson(req);
  if (!verifyOwnerPassword(body.password)) {
    attempt.count += 1;
    if (attempt.count >= 7) attempt.until = Date.now() + 10 * 60 * 1000;
    attempts.set(ip, attempt);
    return json(res, 401, { error: 'Incorrect owner password.' });
  }
  attempts.delete(ip);
  setOwnerCookie(res, req);
  return json(res, 200, { ok: true });
}

export async function me(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed.' });
  return json(res, 200, { authenticated: ownerSessionValid(req) });
}

export async function logout(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'Request origin rejected.' });
  clearOwnerCookie(res, req);
  return json(res, 200, { ok: true });
}

function requireOwner(req, res) {
  if (!ownerSessionValid(req)) {
    json(res, 401, { error: 'Please sign in again.' });
    return false;
  }
  if (req.method !== 'GET' && !sameOrigin(req)) {
    json(res, 403, { error: 'Request origin rejected.' });
    return false;
  }
  return true;
}

function currencyFor(country) {
  return defaultPrice(country);
}

function safeWebsite(value) {
  const input = safeString(value, 500);
  if (!input) return '';
  try {
    const url = new URL(input.startsWith('http') ? input : 'https://' + input);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.toString();
  } catch { return ''; }
}

export async function data(req, res) {
  if (!requireOwner(req, res)) return;
  const state = await readState();
  if (req.method === 'GET') {
    const prospects = state.prospects.map(publicProspect);
    const generated = prospects.filter(p => p.generatedAt).length;
    const quotes = prospects.filter(p => p.quoteAmount > 0).length;
    const receivedINR = state.payments.reduce((sum, payment) => sum + Number(payment.amountINR || 0), 0);
    return json(res, 200, {
      prospects, payments: state.payments,
      stats: { total: prospects.length, generated, quotes, receivedINR }
    });
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
  const body = await bodyJson(req);
  const op = safeString(body.op, 40);
  if (op === 'createProspect') {
    const name = safeString(body.name, 120);
    if (!name) return json(res, 400, { error: 'Business name is required.' });
    const country = safeString(body.country, 90);
    const pricing = currencyFor(country);
    const lead = {
      id: makeId(), name,
      category: safeString(body.category, 70) || 'Other',
      city: safeString(body.city, 100), country,
      address: safeString(body.address, 220),
      services: safeString(body.services, 1200),
      websiteUrl: safeWebsite(body.websiteUrl),
      websiteStatus: body.websiteStatus === 'website_found' ? 'website_found' : 'not_verified',
      websiteEvidence: safeString(body.websiteEvidence, 1000),
      source: safeString(body.source, 200) || 'Manual entry',
      sourceUrl: safeWebsite(body.sourceUrl),
      sourceLicense: safeString(body.sourceLicense, 60),
      osmAttribution: body.sourceLicense === 'ODbL' ? '© OpenStreetMap contributors · ODbL' : '',
      email: safeString(body.email, 180), phone: safeString(body.phone, 60),
      currency: pricing.currency, basePrice: pricing.amount,
      quoteAmount: null, quoteCurrency: pricing.currency,
      stage: 'prospect', contactStatus: 'not_contacted', contactBasis: 'not_reviewed',
      followUps: 0, suppressed: false,
      createdAt: new Date().toISOString()
    };
    state.prospects.unshift(lead);
    await writeState(state);
    return json(res, 201, { prospect: publicProspect(lead) });
  }
  return json(res, 400, { error: 'Unknown operation.' });
}

const categoryTags = {
  Cafe: ['amenity', 'cafe'], Restaurant: ['amenity', 'restaurant'], Bakery: ['shop', 'bakery'],
  Salon: ['shop', 'hairdresser'], Gym: ['leisure', 'fitness_centre'],
  Mechanic: ['shop', 'car_repair'], Hotel: ['tourism', 'hotel'],
  Florist: ['shop', 'florist'], Boutique: ['shop', 'clothes'],
  'Coffee shop': ['amenity', 'cafe'], Other: ['shop', 'convenience']
};

export async function discover(req, res) {
  if (!requireOwner(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
  const body = await bodyJson(req);
  const city = safeString(body.city, 100);
  const country = safeString(body.country, 100);
  const category = safeString(body.category, 60) || 'Cafe';
  if (!city || !country) return json(res, 400, { error: 'Enter both a city and country.' });

  const cacheKey = (city + '|' + country).toLowerCase();
  const state = await readState();
  let location = state.geocodeCache[cacheKey];
  if (!location || Date.now() - location.savedAt > 7 * 24 * 60 * 60 * 1000) {
    const wait = Math.max(0, 1100 - (Date.now() - lastGeoRequestAt));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    lastGeoRequestAt = Date.now();
    const query = encodeURIComponent(city + ', ' + country);
    const nominatimUrl = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=' + query;
    const geoResponse = await fetch(nominatimUrl, {
      headers: {
        'User-Agent': 'AutonomousStudio/1.0 (+https://' + req.headers.host + ')',
        'Referer': 'https://' + req.headers.host + '/'
      }, signal: AbortSignal.timeout(12000)
    });
    if (!geoResponse.ok) return json(res, 502, { error: 'Location search is temporarily unavailable. Try again later.' });
    const geo = await geoResponse.json();
    if (!geo.length) return json(res, 404, { error: 'Could not locate that city. Check spelling and country.' });
    location = { lat: Number(geo[0].lat), lon: Number(geo[0].lon), displayName: safeString(geo[0].display_name, 240), savedAt: Date.now() };
    state.geocodeCache[cacheKey] = location;
    await writeState(state);
  }

  const tag = categoryTags[category] || categoryTags.Other;
  const radius = Math.min(7000, Math.max(1200, Number(body.radius) || 3500));
  const around = 'around:' + radius + ',' + location.lat + ',' + location.lon;
  const selector = tag[0] + '="' + tag[1] + '"';
  const query = '[out:json][timeout:18];(node[' + selector + '](' + around + ');way[' + selector + '](' + around + ');relation[' + selector + '](' + around + '););out center tags 30;';
  const wait = Math.max(0, 2500 - (Date.now() - lastOverpassRequestAt));
  if (wait) await new Promise(resolve => setTimeout(resolve, wait));
  lastOverpassRequestAt = Date.now();
  const overpassResponse = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'User-Agent': 'AutonomousStudio/1.0 (+https://' + req.headers.host + ')',
      'Referer': 'https://' + req.headers.host + '/'
    }, body: 'data=' + encodeURIComponent(query), signal: AbortSignal.timeout(25000)
  });
  if (!overpassResponse.ok) return json(res, 502, { error: 'OpenStreetMap business search is busy. Wait a moment and retry.' });
  const osm = await overpassResponse.json();
  const results = (osm.elements || []).map(item => {
    const tags = item.tags || {};
    const website = safeWebsite(tags.website || tags['contact:website'] || '');
    const center = item.center || {};
    return {
      osmId: String(item.id), osmType: item.type,
      name: safeString(tags.name || tags.brand || '', 120),
      category,
      city, country,
      address: [tags['addr:housenumber'], tags['addr:street'], tags['addr:suburb']].filter(Boolean).join(' '),
      email: safeString(tags.email || tags['contact:email'] || '', 180),
      phone: safeString(tags.phone || tags['contact:phone'] || '', 60),
      websiteUrl: website,
      websiteStatus: website ? 'website_listed' : 'not_listed_in_osm',
      lat: Number(item.lat || center.lat || location.lat),
      lon: Number(item.lon || center.lon || location.lon),
      sourceUrl: 'https://www.openstreetmap.org/' + item.type + '/' + item.id,
      source: 'OpenStreetMap', sourceLicense: 'ODbL',
      attribution: '© OpenStreetMap contributors · ODbL'
    };
  }).filter(item => item.name).slice(0, 24);
  const bbox = [location.lon - 0.05, location.lat - 0.035, location.lon + 0.05, location.lat + 0.035].join('%2C');
  return json(res, 200, {
    results, location: location.displayName,
    mapUrl: 'https://www.openstreetmap.org/export/embed.html?bbox=' + bbox + '&layer=mapnik&marker=' + location.lat + '%2C' + location.lon,
    attribution: '© OpenStreetMap contributors · Data licensed under ODbL',
    note: 'A business without a website tag is only “not listed in OSM”; it is not proof that the business has no website. Verify the official web presence before outreach.'
  });
}

function extractJson(text) {
  const source = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = source.indexOf('{');
  const end = source.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The AI response was not valid JSON. Please retry.');
  return JSON.parse(source.slice(start, end + 1));
}

function normalizeSite(raw, lead) {
  const list = (value, max) => Array.isArray(value) ? value.slice(0, max).map(item => ({
    title: safeString(item.title || item.name || '', 100),
    description: safeString(item.description || '', 260)
  })).filter(item => item.title) : [];
  const theme = ['warm', 'modern', 'luxe', 'fresh', 'bold'].includes(raw.theme) ? raw.theme : 'modern';
  return {
    businessName: lead.name,
    tagline: safeString(raw.tagline, 90),
    headline: safeString(raw.headline, 130),
    subheadline: safeString(raw.subheadline, 300),
    about: safeString(raw.about, 600),
    theme,
    services: list(raw.services, 6),
    features: list(raw.features, 4),
    sections: Array.isArray(raw.sections) ? raw.sections.slice(0, 3).map(s => ({
      eyebrow: safeString(s.eyebrow, 50), title: safeString(s.title, 90), description: safeString(s.description, 350)
    })) : [],
    ctaLabel: safeString(raw.ctaLabel, 36) || 'Contact the business',
    seoTitle: safeString(raw.seoTitle, 100),
    seoDescription: safeString(raw.seoDescription, 180)
  };
}

export async function generate(req, res) {
  if (!requireOwner(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
  const body = await bodyJson(req);
  const state = await readState();
  const lead = state.prospects.find(item => item.id === body.prospectId);
  if (!lead) return json(res, 404, { error: 'Prospect not found.' });
  if (!['no_website_verified', 'website_found'].includes(lead.websiteStatus)) return json(res, 409, { error: 'Verify the official website status first. An OSM listing without a website tag is not proof that no website exists.' });
  const day = new Date().toISOString().slice(0, 10);
  const used = Number(state.generationUsage[day] || 0);
  const limit = Math.max(1, Math.min(20, Number(process.env.MAX_WEBSITE_GENERATIONS_PER_DAY || 8)));
  if (used >= limit) return json(res, 429, { error: 'Daily website generation limit reached (' + limit + '). Increase it only after reviewing AI costs.' });

  // Reserve a generation slot before the external call to bound paid retries as well as successes.
  state.generationUsage[day] = used + 1;
  await writeState(state);

  const prompt = [
    'Create the content plan for a polished, modern small-business website. Return only valid JSON, no Markdown.',
    'JSON shape: {"tagline":"...","headline":"...","subheadline":"...","about":"...","theme":"warm|modern|luxe|fresh|bold","services":[{"name":"...","description":"..."}],"features":[{"title":"...","description":"..."}],"sections":[{"eyebrow":"...","title":"...","description":"..."}],"ctaLabel":"...","seoTitle":"...","seoDescription":"..."}.',
    'Business facts supplied by the owner: ' + JSON.stringify({name:lead.name,category:lead.category,city:lead.city,country:lead.country,services:lead.services,website:lead.websiteUrl}),
    'Use concise, warm, conversion-focused copy. Adapt the visual theme to the category.',
    'Never invent addresses, phone numbers, email addresses, opening hours, prices, testimonials, awards, certifications, customer counts, years in business, guarantees, or factual claims not present in the supplied facts.',
    'When information is missing, write neutral descriptive copy and avoid pretending that it is verified.',
    'Create 3-5 relevant services only when plausible from the stated business category; label descriptions as general service descriptions rather than factual claims.',
    'Do not include real customer testimonials or fake reviews. Avoid excessive superlatives and unsupported promises.'
  ].join('\n\n');

  try {
    const result = await generateText({
      model: gateway(process.env.AI_MODEL || 'anthropic/claude-sonnet-5.5'),
      prompt,
      temperature: 0.55,
      maxOutputTokens: 2200,
      maxRetries: 0
    });
    const site = normalizeSite(extractJson(result.text), lead);
    const token = crypto.randomBytes(28).toString('base64url');
    lead.site = site;
    lead.previewToken = token;
    lead.previewSlug = lead.id;
    lead.previewExpiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
    lead.generatedAt = new Date().toISOString();
    lead.stage = 'demo_ready';
    const origin = 'https://' + req.headers.host;
    lead.previewUrl = origin + '/api/preview/' + encodeURIComponent(lead.id) + '?token=' + encodeURIComponent(token);
    await writeState(state);
    return json(res, 200, {
      ok: true, site,
      previewUrl: lead.previewUrl,
      remainingToday: limit - used - 1
    });
  } catch (error) {
    console.error('Website generation failed:', error?.message || error);
    return json(res, 502, { error: 'AI website generation failed. Check AI Gateway access and retry. No prospect data was sent to a customer.' });
  }
}

export async function action(req, res) {
  if (!requireOwner(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
  const body = await bodyJson(req);
  const state = await readState();
  const lead = state.prospects.find(item => item.id === body.prospectId);
  if (!lead) return json(res, 404, { error: 'Prospect not found.' });
  const op = safeString(body.op, 50);

  if (op === 'updateWebsiteCheck') {
    const evidence = safeString(body.evidence, 1000);
    const requestedStatus = safeString(body.status, 40);
    if (requestedStatus === 'no_website_verified' && evidence.length < 12) return json(res, 400, { error: 'Add a short note describing where and when you checked before marking no website found.' });
    lead.websiteUrl = safeWebsite(body.websiteUrl);
    if (requestedStatus === 'website_found' && !lead.websiteUrl) return json(res, 400, { error: 'Add the verified website URL.' });
    lead.websiteStatus = requestedStatus === 'no_website_verified' ? 'no_website_verified' : (requestedStatus === 'website_found' ? 'website_found' : 'needs_manual_check');
    lead.websiteEvidence = evidence;
  } else if (op === 'setContactBasis') {
    if (!body.reviewed || safeString(body.note, 16).length < 5) return json(res, 400, { error: 'Record the contact method and why it is appropriate before preparing outreach.' });
    lead.contactBasis = 'reviewed';
    lead.contactBasisNote = safeString(body.note, 500);
  } else if (op === 'draftOutreach') {
    if (lead.contactBasis !== 'reviewed') return json(res, 409, { error: 'Review and record an appropriate contact basis first.' });
    if (lead.suppressed || lead.contactStatus === 'opt_out' || lead.contactStatus === 'rejected') {
      return json(res, 409, { error: 'This prospect is suppressed. No new outreach draft can be created.' });
    }
    const business = lead.name;
    lead.outreachDraft = 'Hello ' + business + ' team,\n\nI came across your business and put together a website concept to show one way your services could be presented online. It is only a draft concept, and I would be happy to share the preview if you are interested.\n\nWould you be open to taking a look?\n\nBest regards,\nAutonomous Studio';
    lead.outreachDraftAt = new Date().toISOString();
  } else if (op === 'clientResponse') {
    const response = safeString(body.response, 30);
    if (response === 'rejected' || response === 'opt_out') {
      lead.suppressed = true;
      lead.contactStatus = response;
      lead.stage = 'closed_lost';
    } else if (response === 'interested') {
      lead.contactStatus = 'interested'; lead.stage = 'interested';
    } else if (response === 'no_response') {
      if (Number(lead.followUps || 0) >= 2) return json(res, 409, { error: 'The two-follow-up limit has been reached.' });
      lead.followUps = Number(lead.followUps || 0) + 1;
      lead.contactStatus = 'no_response';
    } else if (response === 'contact_later') {
      if (!body.reminderDate) return json(res, 400, { error: 'A reminder date requested by the prospect is required.' });
      lead.reminderDate = safeString(body.reminderDate, 40); lead.contactStatus = 'contact_later';
    }
  } else if (op === 'quote') {
    if (!['interested', 'contact_later'].includes(lead.contactStatus) && lead.stage !== 'interested') {
      return json(res, 409, { error: 'Record a genuine expression of interest before quoting.' });
    }
    const amount = Number(body.amount);
    const currency = body.currency === 'INR' ? 'INR' : 'USD';
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) return json(res, 400, { error: 'Enter a valid quote amount.' });
    lead.quoteAmount = amount; lead.quoteCurrency = currency;
    lead.quoteScope = safeString(body.scope, 1000) || 'Responsive small-business website, up to five sections, contact call-to-action and one revision. Domain, hosting and additional integrations are separate unless stated otherwise.';
    lead.stage = 'quoted'; lead.quoteAt = new Date().toISOString();
  } else if (op === 'markWon') {
    if (!lead.quoteAmount) return json(res, 409, { error: 'Create a quote before marking the project won.' });
    lead.stage = 'won'; lead.acceptedAt = new Date().toISOString();
  } else if (op === 'payment') {
    if (!['won', 'payment_received'].includes(lead.stage)) return json(res, 409, { error: 'Record client acceptance before logging a payment.' });
    const amount = Number(body.amount);
    const currency = body.currency === 'INR' ? 'INR' : 'USD';
    const fx = currency === 'INR' ? 1 : Number(body.inrRate);
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(fx) || fx <= 0) return json(res, 400, { error: 'Enter valid payment amount and INR conversion rate.' });
    const payment = {
      id: makeId('pay'), prospectId: lead.id, business: lead.name,
      amount, currency, inrRate: fx, amountINR: amount * fx,
      receivedAt: safeString(body.receivedAt, 40) || new Date().toISOString(),
      reference: safeString(body.reference, 100)
    };
    state.payments.unshift(payment);
    lead.stage = 'payment_received';
  } else if (op === 'delivered') {
    if (!['won', 'payment_received', 'delivered'].includes(lead.stage)) return json(res, 409, { error: 'Record client acceptance before marking the website delivered.' });
    lead.stage = 'delivered'; lead.deliveredAt = new Date().toISOString();
  } else {
    return json(res, 400, { error: 'Unknown action.' });
  }

  await writeState(state);
  return json(res, 200, { ok: true, prospect: publicProspect(lead), payments: state.payments });
}
