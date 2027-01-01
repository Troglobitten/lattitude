import { EventEmitter } from 'node:events';
import { probe as realProbe } from './probes.js';
import { health, verdict } from './verdict.js';
import { DAY, HOUR } from './store.js';

const KEEP = 60; // newest replies per target held in memory, for the live view
const OUTAGE_AFTER = 3; // lost in a row

/** Runs the checks on time and remembers what came back. Emits "sample" and "verdict". */
export class Monitor extends EventEmitter {
  #watched = new Map();
  #timers = [];

  constructor(store, { retentionDays, probe = realProbe }) {
    super();
    this.store = store;
    this.retentionDays = retentionDays;
    this.probe = probe;
  }

  start() {
    this.store.rollUp();
    this.store.prune(this.retentionDays);
    this.store.targets().forEach((target, i) => this.watch(target, 200 + i * 300)); // spread out the first round
    let last = '';
    const every = (ms, work) => this.#timers.push(setInterval(work, ms));
    every(20_000, () => this.store.rollUp());
    every(5 * 60_000, () => { for (const w of this.#watched.values()) w.usual = this.#usual(w.target.id); });
    every(HOUR, () => this.store.prune(this.retentionDays));
    every(1000, () => {
      const verdict = this.verdict();
      const text = JSON.stringify(verdict);
      if (text !== last) { last = text; this.emit('verdict', verdict); }
    });
  }

  stop() {
    this.#timers.forEach(clearInterval);
    for (const w of this.#watched.values()) { clearTimeout(w.timer); w.stopped = true; }
  }

  watch(target, delay = 100) {
    this.unwatch(target.id);
    const w = {
      target, recent: this.store.recent(target.id, KEEP), usual: this.#usual(target.id),
      last: null, lostInARow: 0, firstLost: null, outage: null, fault: null, error: null, stopped: !target.enabled,
    };
    this.#watched.set(target.id, w);
    if (target.enabled) this.#schedule(w, Date.now() + delay);
  }

  unwatch(id) {
    const w = this.#watched.get(id);
    if (!w) return;
    clearTimeout(w.timer);
    w.stopped = true;
    if (w.outage) this.store.closeOutage(w.outage, Date.now());
    this.#watched.delete(id);
  }

  #schedule(w, due) {
    w.timer = setTimeout(async () => {
      await this.#check(w);
      if (w.stopped) return;
      // Keep to the original rhythm, and after a slow check or a sleeping computer skip what was missed.
      const every = w.target.interval * 1000;
      const missed = Math.max(0, Math.ceil((Date.now() - due) / every) - 1);
      this.#schedule(w, due + every * (missed + 1));
    }, Math.max(0, due - Date.now()));
  }

  async #check(w) {
    const ts = Date.now();
    let result;
    try { result = await this.probe(w.target); } catch (e) { result = { fault: e.message }; }
    if (w.stopped) return;
    w.fault = result.fault ?? null;
    if (w.fault) { this.emit('sample', { id: w.target.id, fault: w.fault }); return; }

    const { rtt } = result;
    w.error = result.error ?? null;
    const delta = rtt === null || w.last === null ? null : Math.abs(rtt - w.last);
    w.last = rtt;
    this.store.addSample(w.target.id, ts, rtt, delta);
    w.recent.push({ ts, rtt });
    if (w.recent.length > KEEP) w.recent.shift();

    if (rtt === null) {
      if (w.lostInARow++ === 0) w.firstLost = ts;
      if (w.lostInARow === OUTAGE_AFTER) w.outage = this.store.openOutage(w.target.id, w.firstLost);
    } else {
      w.lostInARow = 0;
      if (w.outage) { this.store.closeOutage(w.outage, ts); w.outage = null; }
    }
    const { state, now } = this.#health(w);
    this.emit('sample', { id: w.target.id, ts, rtt, state, now, error: w.error });
  }

  #health(w) {
    // After a pause or a restart, old replies say nothing about now.
    const since = Date.now() - Math.max(2 * 60_000, w.target.interval * 13_000);
    return health(w.recent.filter((s) => s.ts >= since), w.usual);
  }

  #usual(id) {
    const now = Date.now();
    const { total } = this.store.series(id, now - 7 * DAY, now, HOUR, now);
    return total.replies >= 30 ? total.toStats().median : null;
  }

  targets() {
    return this.store.targets().map((target) => {
      const w = this.#watched.get(target.id);
      return { ...target, recent: w.recent, usual: w.usual, fault: w.fault, error: w.error, ...(target.enabled ? this.#health(w) : { state: 'paused', now: null }) };
    });
  }

  verdict() {
    const active = [...this.#watched.values()].filter((w) => w.target.enabled);
    const faulty = active.find((w) => w.fault);
    if (faulty && active.every((w) => w.fault)) return { mood: 'waiting', title: 'Checks cannot run', text: `${faulty.fault}.`, now: null };
    return verdict(active.filter((w) => !w.fault).map((w) => ({ name: w.target.name, scope: w.target.scope, usual: w.usual, ...this.#health(w) })));
  }
}
