import { login, logout, me, data, discover, qualifyDiscovery, research, generate, action } from '../src/api.js';

const handlers = { login, logout, me, data, discover, qualify: qualifyDiscovery, research, generate, action };

export default async function handler(req, res) {
  // Vercel's catch-all parameter may not be exposed on req.query for this
  // deployment shape, so derive the route from the actual request pathname
  // when the named parameter is absent.
  const raw = req.query?.path;
  const parts = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' && raw ? raw.split('/').filter(Boolean) : []);
  let route = parts.join('/');

  if (!route) {
    try {
      const requestUrl = new URL(req.url || '/', 'https://' + (req.headers?.host || 'localhost'));
      const pathnameParts = requestUrl.pathname.split('/').filter(Boolean);
      route = pathnameParts[0] === 'api' ? pathnameParts.slice(1).join('/') : pathnameParts.join('/');
    } catch {
      route = '';
    }
  }

  const fn = handlers[route];
  if (!fn) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'API route not found.' }));
    return;
  }
  return fn(req, res);
}
