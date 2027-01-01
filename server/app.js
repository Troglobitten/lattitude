import fs from 'node:fs';
import path from 'node:path';
import { Monitor } from './monitor.js';
import { Store } from './store.js';
import { createWeb } from './web.js';

const root = path.resolve(import.meta.dirname, '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));

const FIRST_TARGETS = [
  { name: 'Cloudflare', address: '1.1.1.1' },
  { name: 'Google', address: '8.8.8.8' },
  { name: 'Quad9', address: '9.9.9.9' },
].map((t) => ({ ...t, kind: 'ping', interval: 5, scope: 'internet' }));

/** Puts the parts together. Tests and the demo pass their own store or probe. */
export async function startApp(config, { store = new Store(path.join(config.dataDir, 'lattitude.db')), probe } = {}) {
  if (!store.meta('welcomed')) {
    // Only ever once, so targets that were removed stay removed.
    if (!store.targets().length) FIRST_TARGETS.forEach((t) => store.addTarget(t));
    store.setMeta('welcomed', 1);
  }
  const monitor = new Monitor(store, { retentionDays: config.retentionDays, probe });
  const web = createWeb({ store, monitor, config, version, publicDir: path.join(root, 'public') });
  await new Promise((resolve, reject) => web.server.once('error', reject).listen(config.port, resolve));
  monitor.start();
  return {
    version,
    port: web.server.address().port,
    async stop() { monitor.stop(); await web.stop(); store.close(); },
  };
}
