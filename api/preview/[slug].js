import { readState, renderWebsite, constantTimeEqual } from '../../src/lib.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.statusCode = 405; res.end('Method not allowed.'); return;
  }
  try {
    const slug = String(req.query.slug || '');
    const token = String(req.query.token || '');
    const state = await readState();
    const lead = state.prospects.find(item => item.id === slug);
    if (!lead || !lead.site || !lead.previewToken || !constantTimeEqual(token, lead.previewToken) || !lead.previewExpiresAt || Date.parse(lead.previewExpiresAt) < Date.now()) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.end('<!doctype html><title>Preview unavailable</title><h1>This website preview is unavailable or expired.</h1>');
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.end(renderWebsite(lead));
  } catch (error) {
    console.error('Preview error:', error?.message || error);
    res.statusCode = 503; res.end('Preview temporarily unavailable.');
  }
}
