import { hideTip, spreadChart, ticks, timeChart, weekChart } from './charts.js';
import { clock, day, duration, h, moment, ms, percent, withMs } from './dom.js';
import { face } from './face.js';

const $ = (id) => document.getElementById(id);
const main = $('main');
const HOUR = 3_600_000, DAY = 24 * HOUR;
const RANGES = [['15m', HOUR / 4, '15 minutes'], ['1h', HOUR, 'hour'], ['6h', 6 * HOUR, '6 hours'], ['24h', DAY, '24 hours'], ['7d', 7 * DAY, '7 days'], ['30d', 30 * DAY, '30 days'], ['90d', 90 * DAY, '90 days'], ['1y', 365 * DAY, 'year']];
const KINDS = { ping: 'Ping', web: 'Web page', tcp: 'Port', dns: 'DNS' };
const color = (t) => (t.slot < 8 ? `var(--s${t.slot + 1})` : 'var(--s-other)');

let state = null;
let data = null; // the answer to the last /api/series question
let range = RANGES.find(([key]) => key === localStorage.getItem('range')) ?? RANGES[1];
let zoom = null; // [from, to] after dragging over a chart
let view = {}; // the parts of the page that change while it is open
const hidden = new Set();

async function api(path, method = 'GET', body) {
  const response = await fetch(path, { method, headers: body && { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}

const openTarget = () => {
  const match = /^#\/target\/(\d+)$/.exec(location.hash);
  return match && state.targets.find((t) => t.id === Number(match[1]));
};
function period() {
  if (zoom) return zoom;
  const to = Date.now();
  const target = openTarget();
  // Just installed? Then show the history there is, instead of a sliver at the edge of an empty chart.
  const age = Math.max(5 * 60_000, to - Math.min(...(target ? [target] : state.targets).map((t) => t.created)));
  return [to - (age < range[1] / 2 ? age : range[1]), to];
}

// ---------- Loading history ----------

let timer, asked = 0;
async function load() {
  clearTimeout(timer);
  const ask = ++asked;
  const target = openTarget();
  const [from, to] = period();
  view.charts?.classList.add('loading');
  try {
    const fixed = target ? `&target=${target.id}` : '';
    const now = Date.now();
    const [series, week] = await Promise.all([
      api(`/api/series?from=${Math.round(from)}&to=${Math.round(to)}${fixed}`),
      target ? api(`/api/series?from=${now - 7 * DAY}&to=${now}&step=${HOUR}${fixed}`) : null,
    ]);
    if (ask !== asked) return; // a newer question is on its way
    data = { ...series, week: week?.targets[0].points };
    drawHistory();
  } catch (error) {
    if (ask !== asked) return;
    console.warn('Could not load history:', error.message);
  }
  view.charts?.classList.remove('loading');
  if (!zoom) {
    const step = data ? Math.min(...data.targets.map((t) => t.step), 60_000) : 5000;
    timer = setTimeout(() => (document.hidden ? undefined : load()), Math.max(5000, step));
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && state) refresh(); });

function setRange(next) { range = next; zoom = null; localStorage.setItem('range', next[0]); drawFilters(); load(); }
function setZoom(from, to) { zoom = [from, to]; drawFilters(); load(); }

// ---------- Parts both pages share ----------

function drawFilters() {
  const longest = state.retentionDays * DAY;
  view.filters.replaceChildren(
    h('div', { class: 'ranges', role: 'group', 'aria-label': 'Period' }, RANGES.filter(([, length]) => length <= Math.max(longest, DAY)).map((r) =>
      h('button', { type: 'button', 'aria-pressed': String(!zoom && r === range), 'aria-label': `Last ${r[2]}`, onclick: () => setRange(r) }, r[0]))),
    zoom ? h('button', { type: 'button', class: 'zoomed', onclick: () => setRange(range) },
      `${moment(zoom[0])} – ${zoom[1] - zoom[0] > DAY / 2 ? moment(zoom[1]) : clock(zoom[1])}`, h('span', {}, 'Back to live')) : h('span', { class: 'hint' }, 'Drag over the chart to zoom in'),
    h('button', { type: 'button', class: 'quiet download', onclick: download }, 'Download CSV'));
}

const periodName = () => (zoom ? 'in the selected period' : `over the last ${range[2]}`);

function download() {
  if (!data) return;
  // A leading =, +, - or @ would make a spreadsheet run the name as a formula.
  const quote = (text) => `"${text.replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""')}"`;
  const lines = ['time,target,median_ms,p10_ms,p90_ms,min_ms,max_ms,loss_percent,checks'];
  for (const d of data.targets) {
    const target = state.targets.find((t) => t.id === d.id);
    if (!target) continue;
    for (const [t, ...values] of d.points) lines.push([new Date(t).toISOString(), quote(target.name), ...values.map((v) => v ?? '')].join(','));
  }
  const url = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/csv' }));
  h('a', { href: url, download: `lattitude-${new Date().toISOString().slice(0, 10)}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Is the connection good enough? ----------

// Highest latency, jitter and loss that still deserve "great", "good" and "okay".
const USES = [
  ['Gaming', [[35, 6, 0.2], [60, 12, 0.7], [100, 25, 2]]],
  ['Video calls', [[80, 15, 0.5], [150, 30, 1.5], [300, 50, 4]]],
  ['Browsing', [[100, 40, 1], [200, 80, 3], [400, 200, 7]]],
];
const GRADES = ['Great', 'Good', 'Okay', 'Poor'];
const middle = (values) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

function drawGrades() {
  // Web checks include setting up a secure connection, so they would make a fine line look slow.
  const ids = new Set(state.targets.filter((t) => t.scope === 'internet' && t.enabled && t.kind === 'ping').map((t) => t.id));
  const stats = data.targets.filter((d) => ids.has(d.id) && d.stats.median !== null && d.stats.jitter !== null).map((d) => d.stats);
  if (!stats.length) return view.grades.replaceChildren();
  const measured = ['median', 'jitter', 'loss'].map((key) => middle(stats.map((x) => x[key])));
  view.grades.replaceChildren(
    h('ul', {}, USES.map(([name, limits]) => {
      const found = limits.findIndex((limit) => limit.every((max, i) => measured[i] <= max));
      const grade = found < 0 ? 3 : found;
      return h('li', {}, h('span', {}, name), h('b', {}, GRADES[grade]), h('span', { class: `pips g${grade}`, 'aria-hidden': 'true' }, [0, 1, 2, 3].map((i) => h('i', { class: i < 4 - grade ? 'on' : undefined }))));
    })),
    h('p', {}, `Based on latency, jitter and loss ${periodName()}`));
}

// ---------- Overview ----------

function buildOverview() {
  view = {
    face: h('div', { class: 'face' }), title: h('h1'), text: h('p'), now: h('div', { class: 'hero' }), grades: h('div', { class: 'grades' }),
    filters: h('div', { class: 'filters' }), chart: h('div', { class: 'chart' }), legend: h('div', { class: 'legend' }), rows: h('tbody'), nudge: h('div'),
  };
  view.charts = h('section', { class: 'card' }, h('h2', {}, 'Latency over time ', h('small', {}, 'ms')), view.legend, view.chart);
  const head = (text, title) => h('th', { scope: 'col', title }, text);
  main.replaceChildren(
    h('section', { class: 'verdict' }, view.face, h('div', { class: 'words', role: 'status' }, view.title, view.text), view.now, view.grades),
    view.nudge, view.filters, view.charts,
    h('section', { class: 'card' }, h('h2', {}, 'Targets'),
      h('table', { class: 'targets' }, h('thead', {}, h('tr', {}, head('Target'), head('Latest checks'), head('Now'),
        head('Typical', 'Half of the replies were faster than this'), head('Slowest 5%', 'One in twenty replies took at least this long'),
        head('Jitter', 'How much one reply differs from the next'), head('Lost', 'Checks that got no reply'))), view.rows)));
  buildRows();
}

function buildRows() {
  view.row = new Map();
  view.rows.replaceChildren(...state.targets.map((t) => {
    const cell = (name) => h('td', { 'data-label': name });
    const row = { ticks: h('div', { class: 'ticks', role: 'img' }), now: cell('Now'), median: cell('Typical'), p95: cell('Slowest 5%'), jitter: cell('Jitter'), loss: cell('Lost'), note: h('span', { class: 'note' }) };
    view.row.set(t.id, row);
    return h('tr', { onclick: (e) => { if (!e.target.closest('a')) location.hash = `#/target/${t.id}`; } },
      h('th', { scope: 'row' }, h('i', { class: 'swatch', style: { background: color(t) } }), h('div', {}, h('a', { href: `#/target/${t.id}` }, t.name), row.note)),
      h('td', { class: 'wide' }, row.ticks), row.now, row.median, row.p95, row.jitter, row.loss);
  }));
  if (!state.targets.length) view.rows.replaceChildren(h('tr', {}, h('td', { colspan: 7, class: 'empty' }, 'No targets yet. Add one to start measuring.')));
  state.targets.forEach(drawLive);
  drawNudge();
}

/** Without something at home to compare with, nobody can tell a Wi-Fi problem from a provider problem. */
function drawNudge() {
  const wanted = state.targets.length && !state.targets.some((t) => t.scope === 'home') && !localStorage.getItem('no-router');
  view.nudge.replaceChildren(...(wanted ? [h('section', { class: 'nudge' },
    h('p', {}, h('b', {}, 'Is it your Wi-Fi or your provider?'), ' Add your router, and Lattitude can tell you on which side the trouble is.'),
    h('button', { type: 'button', class: 'primary', onclick: () => edit(null, router()) }, 'Add my router'),
    h('button', { type: 'button', class: 'quiet', onclick: () => { localStorage.setItem('no-router', 1); drawNudge(); } }, 'No thanks'))] : []));
}

function router() {
  // If this page was opened by local address, the router is most likely the .1 next to it.
  const match = /^((?:192\.168|10\.\d+|172\.(?:1[6-9]|2\d|3[01]))\.\d+)\.\d+$/.exec(location.hostname);
  return { name: 'Router', kind: 'ping', address: match ? `${match[1]}.1` : '192.168.1.1', scope: 'home' };
}

const STATES = { down: '✕ No reply', lossy: '▲ Losing replies', slow: '▲ Slower than usual', paused: 'Paused' };
function note(t) {
  if (t.fault) return [`▲ ${t.fault}`, 'bad'];
  if (t.state === 'down' && t.error) return [`✕ ${t.error}`, 'bad'];
  if (STATES[t.state]) return [STATES[t.state], t.state === 'paused' ? '' : t.state === 'down' ? 'bad' : 'warn'];
  return [t.name === t.address ? KINDS[t.kind] : `${KINDS[t.kind]} · ${t.address.replace(/^https?:\/\/|\/$/g, '')}`, ''];
}

function drawLive(t) {
  const row = view.row?.get(t.id);
  if (!row) return;
  const [text, tone] = note(t);
  row.note.textContent = text;
  row.note.className = `note ${tone}`;
  row.now.textContent = t.enabled ? ms(t.recent.at(-1)?.rtt) : '–';
  ticks(row.ticks, t.recent, t.usual);
}

function drawVerdict() {
  const v = state.verdict;
  document.title = v.now === null ? `${v.title} · Lattitude` : `${ms(v.now)} ms · Lattitude`;
  document.querySelector('link[rel=icon]').href = `data:image/svg+xml,${encodeURIComponent(face(v.mood))}`;
  if (!view.title) return;
  if (view.mood !== v.mood) { view.face.innerHTML = face(v.mood); view.mood = v.mood; } // our own drawing, no outside text
  // Only touch the words when they change, or a screen reader would repeat them every second.
  if (view.title.textContent !== v.title) view.title.textContent = v.title;
  if (view.text.textContent !== v.text) view.text.textContent = v.text;
  view.now.replaceChildren(h('b', {}, ms(v.now)), h('span', {}, 'ms now'));
}

const asSerie = (t) => {
  const d = data.targets.find((x) => x.id === t.id);
  return d && { name: t.name, color: color(t), interval: t.interval, points: d.points, step: d.step };
};

function drawHistory() {
  if (!data) return;
  const target = openTarget();
  if (target) return drawTarget(target);
  if (!view.legend) return;
  for (const { id, stats } of data.targets) {
    const row = view.row.get(id);
    if (!row) continue;
    for (const key of ['median', 'p95', 'jitter']) row[key].textContent = ms(stats[key]);
    row.loss.textContent = percent(stats.loss);
  }
  const shown = state.targets.filter((t) => data.targets.some((d) => d.id === t.id && d.points.length));
  const signature = JSON.stringify(shown.map((t) => [t.id, t.name, hidden.has(t.id)]));
  if (view.signature !== signature) { // rebuilding each time would steal the keyboard focus
    view.signature = signature;
    view.legend.replaceChildren(...shown.map((t) => h('button', {
      type: 'button', 'aria-pressed': String(!hidden.has(t.id)), title: `${hidden.has(t.id) ? 'Show' : 'Hide'} ${t.name}`,
      onclick: () => { if (!hidden.delete(t.id)) hidden.add(t.id); drawHistory(); },
    }, h('i', { style: { background: color(t) } }), t.name)));
  }
  drawGrades();
  const series = shown.filter((t) => !hidden.has(t.id)).map(asSerie);
  timeChart(view.chart, { from: data.from, to: data.to, series, label: `Latency of ${series.length} targets ${periodName()}. Use the arrow keys to read values.`, onZoom: setZoom });
}

// ---------- One target ----------

const TILES = [['median', 'Typical', 'ms', 'Half of the replies were faster'], ['p95', 'Slowest 5%', 'ms', 'One in twenty took this long or longer'], ['jitter', 'Jitter', 'ms', 'Difference from one reply to the next'], ['loss', 'Lost', '', 'Checks without a reply']];

function buildTarget(t) {
  view = { target: t.id, filters: h('div', { class: 'filters' }), tiles: h('div', { class: 'tiles' }), chart: h('div', { class: 'chart' }), spread: h('div', { class: 'chart' }), week: h('div'), outages: h('div'), note: h('span', { class: 'note' }), ticks: h('div', { class: 'ticks', role: 'img' }) };
  view.now = h('div', { class: 'hero' });
  view.charts = h('div', { class: 'stack' },
    view.tiles,
    h('section', { class: 'card' }, h('h2', {}, 'Latency over time ', h('small', {}, 'ms')),
      h('p', { class: 'key' }, h('i', { class: 'key-line', style: { background: color(t) } }), 'Typical', h('i', { class: 'key-band', style: { background: color(t) } }), 'Where 8 in 10 replies fall'), view.chart),
    h('div', { class: 'columns' },
      h('section', { class: 'card' }, h('h2', {}, 'How replies are spread'), h('p', { class: 'sub' }, 'A narrow hill is a steady connection. A long tail means hiccups.'), view.spread),
      h('section', { class: 'card' }, h('h2', {}, 'Outages'), h('p', { class: 'sub' }, 'Three or more lost checks in a row.'), view.outages)),
    h('section', { class: 'card' }, h('h2', {}, 'When is it slow?'), h('p', { class: 'sub' }, 'The last 7 days by hour, whatever period is chosen above. The more an hour stands out, the slower it was.'), view.week));
  main.replaceChildren(
    h('a', { class: 'back', href: '#/' }, '← All targets'),
    h('section', { class: 'target-head' }, h('i', { class: 'swatch', style: { background: color(t) } }), h('div', { class: 'words' }, h('h1', {}, t.name), view.note), view.ticks, view.now,
      h('button', { type: 'button', class: 'quiet', onclick: () => edit(openTarget()) }, 'Edit')),
    view.filters, view.charts);
  drawTargetLive(t);
}

function drawTargetLive(t) {
  const [text, tone] = note(t);
  view.note.textContent = text;
  view.note.className = `note ${tone}`;
  view.now.replaceChildren(h('b', {}, t.enabled ? ms(t.recent.at(-1)?.rtt) : '–'), h('span', {}, 'ms now'));
  ticks(view.ticks, t.recent, t.usual);
}

function drawTarget(t) {
  const d = data.targets[0];
  if (!view.tiles || d.id !== t.id || !d.outages) return;
  view.tiles.replaceChildren(...TILES.map(([key, name, unit, help]) =>
    h('div', { class: 'tile' }, h('span', {}, name), h('b', {}, key === 'loss' ? percent(d.stats.loss) : ms(d.stats[key]), h('small', {}, unit)), h('p', {}, help))));
  timeChart(view.chart, { from: data.from, to: data.to, series: [asSerie(t)], band: true, label: `Latency of ${t.name} ${periodName()}. Use the arrow keys to read values.`, onZoom: setZoom });
  spreadChart(view.spread, d.spread, color(t));
  weekChart(view.week, data.week, data.to > Date.now() - DAY ? data.to : Date.now());
  view.outages.replaceChildren(d.outages.length
    ? h('ul', { class: 'outages' }, d.outages.map((o) => h('li', {},
      h('button', { type: 'button', title: 'Show this on the chart', onclick: () => { const pad = Math.max(5 * 60_000, ((o.end ?? Date.now()) - o.start) / 2); setZoom(o.start - pad, Math.min(Date.now(), (o.end ?? Date.now()) + pad)); } }, `${day(o.start)}, ${clock(o.start)}`),
      h('b', {}, o.end ? duration(o.end - o.start) : 'still going'))))
    : h('p', { class: 'empty' }, `None ${periodName()}.`));
}

// ---------- Adding and editing ----------

const form = $('form'), editor = $('editor'), result = $('result');
let editing = null;
const HINTS = { ping: '192.168.1.1 or example.com', web: 'https://example.com', tcp: '192.168.1.10:22', dns: '1.1.1.1' };
const IDEAS = [['My router', router], ['Cloudflare', { name: 'Cloudflare', kind: 'ping', address: '1.1.1.1' }], ['Google', { name: 'Google', kind: 'ping', address: '8.8.8.8' }], ['A website', { name: '', kind: 'web', address: '' }]];

const say = (text, tone = '') => { result.textContent = text; result.className = `result ${tone}`; };
function fillForm(values) {
  const all = { name: '', kind: 'ping', address: '', scope: '', interval: values.kind === 'web' ? 30 : 5, ...values };
  for (const key of ['name', 'kind', 'address', 'scope', 'interval']) form.elements[key].value = String(all[key]);
  form.elements.address.placeholder = HINTS[all.kind];
  say('');
}
function edit(target, values = {}) {
  editing = target;
  $('editor-title').textContent = target ? `Edit ${target.name}` : 'Add a target';
  $('suggestions').replaceChildren(...(target ? [] : IDEAS.map(([label, idea]) => h('button', { type: 'button', onclick: () => { fillForm(typeof idea === 'function' ? idea() : idea); form.elements.address.focus(); } }, label))));
  $('remove').hidden = $('pause').hidden = !target;
  $('remove').textContent = 'Remove';
  $('pause').textContent = target?.enabled ? 'Pause' : 'Resume';
  fillForm(target ?? values);
  editor.showModal();
  form.elements.address.focus();
}
const answers = () => ({ ...Object.fromEntries(new FormData(form)), interval: Number(form.elements.interval.value) });
async function change(path, method, body) {
  try {
    state = await api(path, method, body);
    editor.close();
    rebuild();
  } catch (error) { say(error.message, 'bad'); }
}
form.elements.kind.addEventListener('change', () => {
  form.elements.address.placeholder = HINTS[form.elements.kind.value];
  if (!editing) form.elements.interval.value = form.elements.kind.value === 'web' ? '30' : '5';
});
form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (editing) change(`/api/targets/${editing.id}`, 'PATCH', answers()); else change('/api/targets', 'POST', answers());
});
$('try').addEventListener('click', async () => {
  say('Trying…');
  try {
    const { rtt, error, fault } = await api('/api/test', 'POST', answers());
    say(rtt !== undefined && rtt !== null ? `✓ It answered in ${withMs(rtt)}` : `✕ ${fault ?? error}`, fault || error ? 'bad' : 'good');
  } catch (error) { say(error.message, 'bad'); }
});
$('cancel').addEventListener('click', () => editor.close());
$('pause').addEventListener('click', () => change(`/api/targets/${editing.id}`, 'PATCH', { enabled: !editing.enabled }));
$('remove').addEventListener('click', () => {
  if ($('remove').textContent === 'Remove') {
    $('remove').textContent = 'Yes, remove';
    return say('This also deletes its history, and that cannot be undone.', 'bad');
  }
  change(`/api/targets/${editing.id}`, 'DELETE', {});
});
$('add').addEventListener('click', () => edit(null));

// ---------- Theme ----------

const THEMES = { '': 'Auto', light: 'Light', dark: 'Dark' };
const themeButton = $('theme');
const drawTheme = () => { const name = THEMES[document.documentElement.dataset.theme ?? '']; themeButton.textContent = name; themeButton.setAttribute('aria-label', `Theme: ${name}`); };
themeButton.addEventListener('click', () => {
  const keys = Object.keys(THEMES);
  const next = keys[(keys.indexOf(document.documentElement.dataset.theme ?? '') + 1) % keys.length];
  if (next) document.documentElement.dataset.theme = next; else delete document.documentElement.dataset.theme;
  localStorage.setItem('theme', next);
  drawTheme();
});
drawTheme();

// ---------- Putting it together ----------

function rebuild() {
  hideTip();
  const target = openTarget();
  if (!target && location.hash.startsWith('#/target/')) { location.replace('#/'); return; }
  if (target) buildTarget(target); else buildOverview();
  drawFilters();
  drawVerdict();
  load();
}

async function refresh() {
  state = await api('/api/state');
  rebuild();
}

addEventListener('hashchange', () => { scrollTo(0, 0); data = null; rebuild(); });
let width = innerWidth;
addEventListener('resize', () => { if (width !== innerWidth) { width = innerWidth; drawHistory(); } });

function listen() {
  const stream = new EventSource('/api/stream');
  let lost = false;
  stream.onopen = () => { $('offline').hidden = true; if (lost) refresh().catch(() => {}); lost = false; };
  stream.onerror = () => { lost = true; $('offline').hidden = false; };
  stream.addEventListener('verdict', (e) => { state.verdict = JSON.parse(e.data); drawVerdict(); });
  stream.addEventListener('changed', async () => {
    const before = JSON.stringify(state.targets.map(({ id, name, address, enabled, scope }) => [id, name, address, enabled, scope]));
    const next = await api('/api/state');
    const after = JSON.stringify(next.targets.map(({ id, name, address, enabled, scope }) => [id, name, address, enabled, scope]));
    state = next;
    if (before !== after) rebuild(); // changed on another device
  });
  stream.addEventListener('sample', (e) => {
    const sample = JSON.parse(e.data);
    const target = state.targets.find((t) => t.id === sample.id);
    if (!target) return;
    target.fault = sample.fault ?? null;
    if (!sample.fault) {
      Object.assign(target, { state: sample.state, now: sample.now, error: sample.error });
      target.recent.push({ ts: sample.ts, rtt: sample.rtt });
      if (target.recent.length > 60) target.recent.shift();
    }
    if (view.target === target.id) drawTargetLive(target); else drawLive(target);
  });
}

try {
  await refresh();
  listen();
} catch {
  main.replaceChildren(h('p', { class: 'empty' }, 'Lattitude does not answer. Check that it is running, then reload this page.'));
}
