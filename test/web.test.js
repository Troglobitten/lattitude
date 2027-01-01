import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { startApp } from '../server/app.js';
import { Store } from '../server/store.js';

let app, base;
const probe = async () => ({ rtt: 12 });
before(async () => {
  app = await startApp({ port: 0, retentionDays: 30, password: '' }, { store: new Store(':memory:'), probe });
  base = `http://localhost:${app.port}`;
});
after(() => app.stop());

const call = (method, path, body, headers = { 'content-type': 'application/json' }) =>
  fetch(base + path, { method, headers, body: body && JSON.stringify(body) });

test('the page and its parts are served, nothing else', async () => {
  for (const path of ['/', '/app.js', '/charts.js', '/style.css', '/icon.svg']) assert.equal((await fetch(base + path)).status, 200, path);
  for (const path of ['/package.json', '/../package.json', '/%2e%2e/server/config.js']) assert.equal((await fetch(base + path)).status, 404, path);
});

test('a target can be added, changed and removed', async () => {
  let state = await (await call('POST', '/api/targets', { kind: 'ping', address: '192.168.1.1', name: 'Router' })).json();
  assert.equal(state.targets.length, 4);
  const router = state.targets.find((t) => t.name === 'Router');
  assert.equal(router.scope, 'home');
  state = await (await call('PATCH', `/api/targets/${router.id}`, { enabled: false })).json();
  assert.equal(state.targets.find((t) => t.id === router.id).state, 'paused');
  assert.equal((await call('GET', `/api/series?target=${router.id}&from=${Date.now() - 1000}`)).status, 200);
  state = await (await call('DELETE', `/api/targets/${router.id}`, {})).json();
  assert.equal(state.targets.length, 3);
  assert.equal((await call('PATCH', `/api/targets/${router.id}`, {})).status, 404);
});

test('bad input gets a clear answer', async () => {
  const bad = await call('POST', '/api/targets', { kind: 'ping', address: '-f' });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /name or IP/);
  assert.equal((await call('GET', '/api/series?from=abc')).status, 400);
  assert.equal((await call('GET', '/api/series?from=1&step=1')).status, 400);
  assert.equal((await call('POST', '/api/targets', { kind: 'ping', address: 'a' }, { 'content-type': 'text/plain' })).status, 415);
});

test('a password closes everything except the health check', async () => {
  const locked = await startApp({ port: 0, retentionDays: 30, password: 'test-only' }, { store: new Store(':memory:'), probe });
  const url = `http://localhost:${locked.port}`;
  const auth = (text) => ({ headers: { authorization: `Basic ${btoa(text)}` } });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(`${url}/api/stream`)).status, 401);
  assert.equal((await fetch(url, auth('me:wrong'))).status, 401);
  assert.equal((await fetch(url, auth('me:test-only'))).status, 200);
  assert.equal((await fetch(`${url}/healthz`)).status, 200);
  await locked.stop();
});
