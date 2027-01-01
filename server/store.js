import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Summary } from './stats.js';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

// Every reply is kept for two days, minute summaries for a month, and hour summaries for as long
// as the retention setting says. Reading a year is then as quick as reading an afternoon.
const KEEP_RAW = 2 * DAY;
const KEEP_MINUTES = 31 * DAY;
// A sample is stored when its probe ends but carries the time the probe began.
const SETTLE = 15_000;

const STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400, 172800]
  .map((s) => s * 1000);

const FIELDS = ['name', 'kind', 'address', 'interval', 'scope', 'enabled'];

export class Store {
  constructor(file) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS targets (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT NOT NULL, address TEXT NOT NULL,
        interval INTEGER NOT NULL, scope TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        slot INTEGER NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS samples (
        target INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE, ts INTEGER NOT NULL,
        rtt REAL, delta REAL, PRIMARY KEY (target, ts)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS rollups (
        target INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE, res INTEGER NOT NULL, ts INTEGER NOT NULL,
        n INTEGER NOT NULL, lost INTEGER NOT NULL, min REAL, max REAL, sum REAL NOT NULL,
        jsum REAL NOT NULL, jn INTEGER NOT NULL, hist TEXT NOT NULL, PRIMARY KEY (target, res, ts)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS outages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, target INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
        start INTEGER NOT NULL, end INTEGER);
      CREATE INDEX IF NOT EXISTS outages_by_target ON outages (target, start);
    `);
    const p = (sql) => this.db.prepare(sql);
    this.q = {
      meta: p('SELECT value FROM meta WHERE key = ?'),
      setMeta: p('INSERT OR REPLACE INTO meta VALUES (?, ?)'),
      targets: p('SELECT * FROM targets ORDER BY scope = \'home\' DESC, id'),
      target: p('SELECT * FROM targets WHERE id = ?'),
      addSample: p('INSERT OR REPLACE INTO samples VALUES (?, ?, ?, ?)'),
      samples: p('SELECT ts, rtt, delta FROM samples WHERE target = ? AND ts >= ? AND ts < ? ORDER BY ts'),
      recent: p('SELECT ts, rtt FROM samples WHERE target = ? ORDER BY ts DESC LIMIT ?'),
      rollups: p('SELECT * FROM rollups WHERE target = ? AND res = ? AND ts >= ? AND ts < ? ORDER BY ts'),
      addRollup: p('INSERT OR REPLACE INTO rollups VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      outages: p('SELECT id, start, end FROM outages WHERE target = ? AND start < ? AND (end IS NULL OR end >= ?) ORDER BY start DESC LIMIT 200'),
      openOutage: p('INSERT INTO outages (target, start) VALUES (?, ?)'),
      closeOutage: p('UPDATE outages SET end = ? WHERE id = ?'),
    };
    // Outages left open by a stop or crash end at the last thing that was really measured.
    this.db.exec('UPDATE outages SET end = COALESCE((SELECT MAX(ts) FROM samples WHERE target = outages.target), start) WHERE end IS NULL');
  }

  meta(key) { return this.q.meta.get(key)?.value; }
  setMeta(key, value) { this.q.setMeta.run(key, String(value)); }

  transaction(work) {
    this.db.exec('BEGIN');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  targets() { return this.q.targets.all().map(clean); }
  target(id) { const row = this.q.target.get(id); return row && clean(row); }

  addTarget(t) {
    // The colour slot belongs to the target for life, so removing one never recolours the others.
    const used = new Set(this.targets().map((x) => x.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const { lastInsertRowid } = this.db
      .prepare('INSERT INTO targets (name, kind, address, interval, scope, enabled, slot, created) VALUES (?,?,?,?,?,?,?,?)')
      .run(t.name, t.kind, t.address, t.interval, t.scope, t.enabled === false ? 0 : 1, slot, Date.now());
    return this.target(lastInsertRowid);
  }

  updateTarget(id, t) {
    this.db.prepare(`UPDATE targets SET ${FIELDS.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`)
      .run(...FIELDS.map((f) => (f === 'enabled' ? Number(t.enabled) : t[f])), id);
    return this.target(id);
  }

  deleteTarget(id) { this.db.prepare('DELETE FROM targets WHERE id = ?').run(id); }

  addSample(target, ts, rtt, delta) { this.q.addSample.run(target, ts, rtt, delta); }
  recent(target, count) { return this.q.recent.all(target, count).reverse(); }
  outages(target, from, to) { return this.q.outages.all(target, to, from); }
  openOutage(target, start) { return Number(this.q.openOutage.run(target, start).lastInsertRowid); }
  closeOutage(id, end) { this.q.closeOutage.run(end, id); }

  rolledUntil(res) { return Number(this.meta(`rolled:${res}`) ?? 0); }

  /** Folds finished minutes and hours into summaries. Safe to repeat and catches up after downtime. */
  rollUp(now = Date.now()) {
    this.transaction(() => {
      const minute = floor(now - SETTLE, MINUTE);
      const oldMinute = this.rolledUntil(MINUTE);
      if (minute <= oldMinute) return;
      for (const { id } of this.targets()) {
        this.#fold(id, MINUTE, this.q.samples.iterate(id, oldMinute, minute));
      }
      this.setMeta(`rolled:${MINUTE}`, minute);

      const hour = floor(minute, HOUR);
      const oldHour = this.rolledUntil(HOUR);
      if (hour <= oldHour) return;
      for (const { id } of this.targets()) {
        this.#fold(id, HOUR, this.q.rollups.iterate(id, MINUTE, oldHour, hour));
      }
      this.setMeta(`rolled:${HOUR}`, hour);
    });
  }

  #fold(target, res, rows) {
    for (const [ts, summary] of bucketed(rows, res)) {
      const r = summary.toRow();
      this.q.addRollup.run(target, res, ts, r.n, r.lost, r.min, r.max, r.sum, r.jsum, r.jn, r.hist);
    }
  }

  prune(retentionDays, now = Date.now()) {
    const keep = retentionDays * DAY;
    const before = (ms) => now - Math.min(ms, keep);
    this.db.prepare('DELETE FROM samples WHERE ts < ?').run(before(KEEP_RAW));
    const rollups = this.db.prepare('DELETE FROM rollups WHERE res = ? AND ts < ?');
    rollups.run(MINUTE, before(KEEP_MINUTES));
    rollups.run(HOUR, now - keep);
    this.db.prepare('DELETE FROM outages WHERE end < ?').run(now - keep);
  }

  /** Rows from the coarsest level that is fine enough, finished with finer rows for the newest part. */
  * #rows(target, from, to, res) {
    let at = from;
    for (const level of [HOUR, MINUTE]) {
      if (res < level) continue;
      const until = Math.min(to, this.rolledUntil(level));
      if (until > at) {
        yield* this.q.rollups.iterate(target, level, at, until);
        at = until;
      }
    }
    if (to > at) yield* this.q.samples.iterate(target, at, to);
  }

  /** Picks the point spacing and the stored level that suit a period. */
  plan(from, to, step, now = Date.now()) {
    const span = to - from;
    let res = 1000;
    if (span > 6 * HOUR || from < now - KEEP_RAW) res = MINUTE;
    if (span > 7 * DAY || from < now - KEEP_MINUTES) res = HOUR;
    const wanted = Math.max(step || span / 360, res);
    return { res, step: STEPS.find((s) => s >= wanted) ?? STEPS.at(-1) };
  }

  /** Buckets for a chart, plus one summary over the whole period. */
  series(target, from, to, step, now = Date.now()) {
    const plan = this.plan(from, to, step, now);
    const total = new Summary();
    const points = [];
    for (const [ts, s] of bucketed(this.#rows(target, floor(from, plan.step), to, plan.res), plan.step)) {
      const [lo, mid, hi] = s.quantiles([0.1, 0.5, 0.9]);
      const { min, max, loss } = s.toStats();
      points.push([ts, mid, lo, hi, min, max, loss, s.n]);
      total.merge(s);
    }
    return { step: plan.step, points, total };
  }

  close() { this.db.close(); }
}

const floor = (ts, size) => Math.floor(ts / size) * size;
const clean = (row) => ({ ...row, enabled: Boolean(row.enabled) });

function* bucketed(rows, size) {
  let ts = null, summary;
  for (const row of rows) {
    const bucket = floor(row.ts, size);
    if (bucket !== ts) {
      if (ts !== null) yield [ts, summary];
      ts = bucket;
      summary = new Summary();
    }
    summary.addRow(row);
  }
  if (ts !== null) yield [ts, summary];
}
