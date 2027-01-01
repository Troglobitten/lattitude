import assert from 'node:assert/strict';
import test from 'node:test';
import { guessScope, parsePing, pingError, validateTarget } from '../server/probes.js';
import { Summary } from '../server/stats.js';
import { DAY, HOUR, MINUTE, Store } from '../server/store.js';
import { health, verdict } from '../server/verdict.js';
import { Monitor } from '../server/monitor.js';
import { setTimeout as wait } from 'node:timers/promises';

const TARGET = { name: 'A', kind: 'ping', address: '192.0.2.1', interval: 5, scope: 'internet' };

test('ping output is read on Linux and Windows, in any language', () => {
  assert.equal(parsePing('64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=14.2 ms'), 14.2);
  assert.equal(parsePing('Antwoord van 1.1.1.1: bytes=32 tijd=25ms TTL=57'), 25);
  assert.equal(parsePing('Reply from 192.168.1.1: bytes=32 time<1ms TTL=64'), 1);
  assert.equal(parsePing('Reply from 192.168.1.5: Destination host unreachable.'), null);
  assert.equal(parsePing('1 packets transmitted, 0 received, 100% packet loss, time 0ms'), null);
});

test('a name that does not exist is told apart from silence', () => {
  for (const text of ['ping: x: Name or service not known', 'ping: x: Name does not resolve', 'ping: x: Try again', 'Ping request could not find host x.']) {
    assert.equal(pingError(text), 'Name not found', text);
  }
  assert.equal(pingError('1 packets transmitted, 0 received, 100% packet loss, time 0ms'), 'No reply');
});

test('addresses that could be read as options or are malformed are refused', () => {
  for (const address of ['-f', '--help', 'a b', '$(id)', 'a;b', '']) {
    assert.throws(() => validateTarget({ kind: 'ping', address }), undefined, address);
  }
  assert.throws(() => validateTarget({ kind: 'tcp', address: 'host' }));
  assert.throws(() => validateTarget({ kind: 'tcp', address: 'host:99999' }));
  assert.throws(() => validateTarget({ kind: 'dns', address: 'dns.google' }));
  assert.throws(() => validateTarget({ kind: 'web', address: 'file:///etc/passwd' }));
  assert.throws(() => validateTarget({ kind: 'toString', address: 'a' }));
  assert.equal(validateTarget({ kind: 'web', address: 'example.com' }).address, 'https://example.com/');
  assert.equal(validateTarget({ kind: 'tcp', address: '[::1]:22' }).scope, 'home');
  assert.equal(validateTarget({ kind: 'ping', address: '2606:4700::1111' }).scope, 'internet');
});

test('home addresses are recognised', () => {
  for (const a of ['192.168.1.1', '10.0.0.1', '172.20.0.1', 'nas', 'printer.local', 'fd00::1']) assert.equal(guessScope('ping', a), 'home', a);
  for (const a of ['1.1.1.1', '172.32.0.1', 'example.com']) assert.equal(guessScope('ping', a), 'internet', a);
});

test('percentiles stay within about 1% of the real ones', () => {
  const s = new Summary();
  const values = Array.from({ length: 5000 }, (_, i) => 10 + ((i * 7919) % 5000) / 50);
  values.forEach((v) => s.addSample(v, null));
  values.sort((a, b) => a - b);
  for (const q of [0.1, 0.5, 0.95]) {
    const real = values[Math.ceil(q * 5000) - 1];
    assert.ok(Math.abs(s.quantiles([q])[0] / real - 1) < 0.012);
  }
  const bars = s.toBars();
  assert.ok(Math.abs(bars.share.reduce((a, b) => a + b) - 100) < 0.01);
});

test('every level of history tells the same story', () => {
  const store = new Store(':memory:');
  const { id } = store.addTarget(TARGET);
  const now = Math.floor(Date.now() / HOUR) * HOUR + 25 * MINUTE + 7000;
  let last = null, sent = 0, lost = 0;
  store.transaction(() => {
    for (let ts = now - 20 * HOUR; ts < now; ts += 5000) {
      const rtt = sent % 50 === 0 ? null : 20 + (sent % 7);
      store.addSample(id, ts, rtt, rtt === null || last === null ? null : Math.abs(rtt - last));
      last = rtt; sent++; lost += rtt === null;
    }
  });
  store.rollUp(now);
  store.rollUp(now); // repeating changes nothing
  const raw = store.series(id, now - 5 * HOUR, now, 0, now);
  assert.equal(raw.total.n, 5 * 720 + Math.round(((now - 5 * HOUR) % raw.step) / 5000));
  for (const span of [DAY, 8 * DAY, 60 * DAY]) {
    const { total } = store.series(id, now - span, now, 0, now);
    assert.equal(total.n, sent, `all probes over ${span / DAY} days`);
    assert.equal(total.lost, lost);
    assert.ok(Math.abs(total.toStats().median - 23) < 0.3);
  }
  // Much later only the hour summaries are left, and they still add up.
  store.rollUp(now + 40 * DAY);
  store.prune(365, now + 40 * DAY);
  assert.equal(store.series(id, now - 2 * DAY, now + 40 * DAY, 0, now + 40 * DAY).total.n, sent);
  store.prune(7, now + 40 * DAY);
  assert.equal(store.series(id, now - 2 * DAY, now + 40 * DAY, 0, now + 40 * DAY).total.n, 0);
});

test('colours stay with their target', () => {
  const store = new Store(':memory:');
  const [a, b] = [store.addTarget(TARGET), store.addTarget(TARGET)];
  store.deleteTarget(a.id);
  assert.equal(store.target(b.id).slot, 1);
  assert.equal(store.addTarget(TARGET).slot, 0);
});

test('health notices loss, slowness and silence', () => {
  const r = (...v) => v.map((rtt) => ({ rtt }));
  assert.equal(health(r(20, 20), 20).state, 'waiting');
  assert.equal(health(r(20, 21, 19, 20), 20).state, 'ok');
  assert.equal(health(r(20, null, 19, 20), 20).state, 'ok');
  assert.equal(health(r(20, null, 19, null), 20).state, 'lossy');
  assert.equal(health(r(60, 61, 59), 20).state, 'slow');
  assert.equal(health(r(3, 4, 4), 1).state, 'ok');
  assert.equal(health(r(20, null, null, null), 20).state, 'down');
});

test('the verdict says where the trouble is', () => {
  const t = (scope, state, name = scope) => ({ name, scope, state, now: state === 'down' ? null : 20, usual: 20 });
  assert.equal(verdict([t('internet', 'ok'), t('home', 'ok')]).mood, 'good');
  assert.match(verdict([t('internet', 'down'), t('home', 'ok')]).text, /past your router/);
  assert.match(verdict([t('internet', 'down'), t('home', 'down')]).text, /start with the router/);
  assert.match(verdict([t('internet', 'slow'), t('home', 'lossy')]).text, /Wi-Fi/);
  const one = verdict([t('internet', 'ok'), t('internet', 'ok'), t('internet', 'down', 'Quad9')]);
  assert.match(one.text, /^Quad9 does not answer/);
  assert.equal(verdict([]).mood, 'waiting');
});

test('an outage opens after three lost replies and closes with the next one', async () => {
  const store = new Store(':memory:');
  const target = store.addTarget({ ...TARGET, interval: 0.01 });
  const script = [10, null, null, 12, null, null, null, null, 15];
  const monitor = new Monitor(store, { retentionDays: 7, probe: async () => (script.length ? { rtt: script.shift() } : { fault: 'done' }) });
  monitor.watch(target, 0);
  await wait(600);
  monitor.stop();
  const outages = store.outages(target.id, 0, Date.now() + 1);
  assert.equal(outages.length, 1);
  assert.ok(outages[0].end > outages[0].start);
  assert.equal(store.recent(target.id, 100).length, 9); // the fault was not stored as loss
});
