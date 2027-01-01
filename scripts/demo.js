// Shows Lattitude with a month of made-up history. Nothing is pinged and nothing is kept.
import { startApp } from '../server/app.js';
import { DAY, HOUR, MINUTE, Store } from '../server/store.js';

const store = new Store(':memory:');
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
const TARGETS = [
  { name: 'Router', address: '192.168.1.1', kind: 'ping', scope: 'home', base: 1.1, noise: 0.25, busy: 0.3 },
  { name: 'Cloudflare', address: '1.1.1.1', kind: 'ping', scope: 'internet', base: 12, noise: 0.8, busy: 9 },
  { name: 'Google', address: '8.8.8.8', kind: 'ping', scope: 'internet', base: 16, noise: 1, busy: 10 },
  { name: 'Game server', address: 'game.example.com:27015', kind: 'tcp', scope: 'internet', base: 27, noise: 1.6, busy: 13 },
].map((t) => ({ ...t, ...store.addTarget({ ...t, interval: 5 }) }));

const start = Date.now();
const OUTAGES = [[start - 2.6 * HOUR, start - 2.48 * HOUR], [start - 3.3 * DAY, start - 3.24 * DAY], [start - 12 * DAY, start - 11.99 * DAY]];
function fake(t, ts) {
  const away = t.scope === 'internet';
  if (away && OUTAGES.some(([from, to]) => ts >= from && ts < to)) return null;
  const hour = new Date(ts).getHours() + new Date(ts).getMinutes() / 60;
  const evening = Math.exp(-((hour - 20.5) ** 2) / 4) * (0.7 + 0.5 * Math.sin(ts / DAY * 2.1));
  if (Math.random() < 0.0008 + (away ? 0.004 * evening : 0)) return null;
  const wobble = Math.sin(ts / 7e5 + t.id) * t.noise * 0.7;
  const spike = Math.random() < 0.006 ? Math.random() * 45 : 0;
  return Math.max(0.3, t.base + wobble + Math.abs(gauss()) * t.noise * (1 + 2 * evening) + t.busy * evening + spike);
}

store.transaction(() => {
  store.db.prepare('UPDATE targets SET created = ?').run(start - 30 * DAY);
  for (const t of TARGETS) {
    let last = null;
    for (let ts = start - 30 * DAY; ts < start; ts += ts > start - 7 * HOUR ? 5000 : MINUTE) {
      const rtt = fake(t, ts);
      store.addSample(t.id, Math.round(ts), rtt, rtt === null || last === null ? null : Math.abs(rtt - last));
      last = rtt;
    }
    for (const [from, to] of OUTAGES) if (t.scope === 'internet') store.closeOutage(store.openOutage(t.id, Math.round(from)), Math.round(to));
  }
});

const byId = new Map(TARGETS.map((t) => [t.id, t]));
const probe = async (target) => ({ rtt: byId.has(target.id) ? fake(byId.get(target.id), Date.now()) : 20 + gauss() });
const app = await startApp({ port: Number(process.env.PORT) || 4529, retentionDays: 365, password: '' }, { store, probe });
console.log(`The demo is running on http://localhost:${app.port}`);
