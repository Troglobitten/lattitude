import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { probe, validateTarget } from './probes.js';
import { DAY } from './store.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};
const HEADERS = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'self'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** The files are few and small, so they live in memory. Only these paths can ever be served. */
function loadFiles(dir) {
  const files = new Map();
  for (const name of fs.readdirSync(dir)) {
    const body = fs.readFileSync(path.join(dir, name));
    files.set(`/${name}`, { body, type: TYPES[path.extname(name)], etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 16)}"` });
  }
  files.set('/', files.get('/index.html'));
  return files;
}

async function readJson(request) {
  // Insisting on JSON also stops other websites from posting here through a visitor's browser.
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Problem(415, 'Send JSON');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 10_000) throw new Problem(413, 'Too much data');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    if (value && typeof value === 'object') return value;
  } catch { /* falls through */ }
  throw new Problem(400, 'That is not valid JSON');
}

export function createWeb({ store, monitor, config, version, publicDir }) {
  const files = loadFiles(publicDir);
  const streams = new Set();
  const send = (event, data) => { for (const s of streams) s.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  monitor.on('sample', (sample) => send('sample', sample));
  monitor.on('verdict', (verdict) => send('verdict', verdict));
  // Keeps proxies from closing a quiet stream.
  const heartbeat = setInterval(() => { for (const s of streams) s.write(': hi\n\n'); }, 25_000);

  const digest = (text) => createHash('sha256').update(text).digest();
  const wanted = digest(config.password);
  const allowed = (request) => {
    if (!config.password) return true;
    const [scheme, value] = (request.headers.authorization ?? '').split(' ');
    if (scheme.toLowerCase() !== 'basic' || !value) return false;
    const pair = Buffer.from(value, 'base64').toString();
    return timingSafeEqual(digest(pair.slice(pair.indexOf(':') + 1)), wanted); // any user name will do
  };

  const validated = (input) => {
    try { return validateTarget(input); } catch (e) { throw new Problem(400, e.message); }
  };
  const find = (id) => store.target(Number(id)) ?? (() => { throw new Problem(404, 'That target no longer exists'); })();
  const state = () => ({
    version, retentionDays: config.retentionDays, time: Date.now(), verdict: monitor.verdict(), targets: monitor.targets(),
  });

  function series(query) {
    const now = Date.now();
    const from = Number(query.get('from')), to = Math.min(Number(query.get('to')) || now, now);
    if (!(from > 0) || !(to > from)) throw new Problem(400, 'That period is not valid');
    const step = Math.max(0, Number(query.get('step')) || 0);
    if (step && (to - from) / step > 5000) throw new Problem(400, 'That is too many points');
    const start = Math.max(from, now - (config.retentionDays + 1) * DAY);
    const id = query.get('target');
    const targets = id ? [find(id)] : store.targets();
    return {
      from, to,
      targets: targets.map((t) => {
        const { points, total, step: used } = store.series(t.id, start, to, step, now);
        const result = { id: t.id, step: used, points, stats: total.toStats() };
        if (id) Object.assign(result, { spread: total.toBars(), outages: store.outages(t.id, start, to) });
        return result;
      }),
    };
  }

  const changed = () => { send('changed', {}); return state(); };
  const routes = [
    ['GET', /^\/api\/state$/, state],
    ['GET', /^\/api\/series$/, (_, query) => series(query)],
    ['POST', /^\/api\/test$/, async (_, __, body) => probe(validated(body))],
    ['POST', /^\/api\/targets$/, (_, __, body) => {
      if (store.targets().length >= 50) throw new Problem(400, 'Fifty targets is the limit');
      monitor.watch(store.addTarget(validated(body)));
      return changed();
    }],
    ['PATCH', /^\/api\/targets\/(\d+)$/, ([id], _, body) => {
      const old = find(id);
      monitor.watch(store.updateTarget(old.id, validated({ ...old, ...body })));
      return changed();
    }],
    ['DELETE', /^\/api\/targets\/(\d+)$/, ([id]) => {
      const { id: known } = find(id);
      monitor.unwatch(known);
      store.deleteTarget(known);
      return changed();
    }],
  ];

  async function handle(request, response) {
    const url = new URL(request.url, 'http://localhost');
    const json = (status, value) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify(value));
    };
    for (const [name, value] of Object.entries(HEADERS)) response.setHeader(name, value);
    try {
      if (url.pathname === '/healthz') return json(200, { ok: true });
      if (!allowed(request)) {
        response.setHeader('www-authenticate', 'Basic realm="Lattitude", charset="UTF-8"');
        return json(401, { error: 'Password needed' });
      }
      if (url.pathname === '/api/stream' && request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
        response.write('retry: 3000\n\n');
        streams.add(response);
        response.on('close', () => streams.delete(response));
        return;
      }
      for (const [method, pattern, action] of routes) {
        const match = pattern.exec(url.pathname);
        if (!match || method !== request.method) continue;
        // DELETE needs the JSON header too, for the same reason as the others.
        const body = method === 'GET' ? null : await readJson(request);
        return json(200, await action(match.slice(1), url.searchParams, body));
      }
      const file = files.get(url.pathname);
      if (!file || !['GET', 'HEAD'].includes(request.method)) throw new Problem(404, 'Not found');
      const headers = { 'content-type': file.type, etag: file.etag, 'cache-control': 'no-cache' };
      if (request.headers['if-none-match'] === file.etag) { response.writeHead(304, headers); return response.end(); }
      response.writeHead(200, headers);
      response.end(request.method === 'HEAD' ? undefined : file.body);
    } catch (error) {
      if (!(error instanceof Problem)) console.error(error);
      if (response.headersSent) return response.end();
      json(error.status ?? 500, { error: error instanceof Problem ? error.message : 'Something went wrong. The log has the details' });
    }
  }

  const server = http.createServer(handle);
  server.on('close', () => clearInterval(heartbeat));
  return {
    server,
    stop: () => new Promise((resolve) => { server.close(resolve); streams.forEach((s) => s.end()); server.closeAllConnections(); }),
  };
}
