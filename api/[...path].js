import { login, logout, me, data, discover, generate, action } from '../src/api.js';

const handlers = { login, logout, me, data, discover, generate, action };
export default async function handler(req, res) {
  const raw = req.query?.path;
  const parts = Array.isArray(raw) ? raw : [raw].filter(Boolean);
  const route = parts.join('/');
  const fn = handlers[route];
  if (!fn) { res.statusCode = 404; res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({error:'API route not found.'})); return; }
  return fn(req, res);
}
