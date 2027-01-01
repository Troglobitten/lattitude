import { clock, clockSeconds, day, h, ms, percent, s, shortDay, weekday, withMs } from './dom.js';

const tip = document.getElementById('tip');

/** rows: [[value, label, colour?]]. The value leads, the label follows. */
function showTip(x, y, title, rows) {
  tip.replaceChildren(h('div', { class: 'tip-title' }, title), ...rows.map(([value, label, color]) =>
    h('div', { class: 'tip-row' }, h('i', { style: { background: color ?? 'transparent' } }), h('b', {}, value), h('span', {}, label))));
  tip.hidden = false;
  const box = tip.getBoundingClientRect();
  const left = x + 16 + box.width > innerWidth - 8 ? x - box.width - 16 : x + 16;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.min(Math.max(8, y - box.height / 2), innerHeight - box.height - 8)}px`;
}
export const hideTip = () => { tip.hidden = true; };

const SECOND = 1000, MINUTE = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const TIME_STEPS = [10 * SECOND, 30 * SECOND, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 60 * DAY];

function timeTicks(from, to, room) {
  const step = TIME_STEPS.find((x) => (to - from) / x <= room) ?? TIME_STEPS.at(-1);
  const at = new Date(from);
  at.setHours(0, 0, 0, 0);
  const ticks = [];
  // Counting from local midnight keeps ticks on round local times, also across a clock change.
  for (let i = 0; i < 5000; i++) {
    const t = step >= DAY
      ? new Date(at.getFullYear(), at.getMonth(), at.getDate() + i * (step / DAY)).getTime()
      : at.getTime() + i * step;
    if (t > to) break;
    if (t < from) continue;
    const midnight = new Date(t).getHours() === 0 && new Date(t).getMinutes() === 0 && new Date(t).getSeconds() === 0;
    ticks.push([t, step >= DAY || (midnight && to - from > 3 * HOUR) ? shortDay(t) : step < MINUTE ? clockSeconds(t) : clock(t)]);
  }
  return ticks;
}

function valueTicks(max) {
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((x) => x * power).find((x) => x >= rough);
  const ticks = [];
  for (let i = 0; i * step <= max * 1.001; i++) ticks.push(Number((i * step).toPrecision(6)));
  return ticks;
}

/** One giant spike should not flatten everything else, so the scale ignores the top 2% when they are far out. */
function topOfScale(values) {
  if (!values.length) return 10;
  values.sort((a, b) => a - b);
  const max = values.at(-1), most = values[Math.floor((values.length - 1) * 0.98)];
  return Math.max(1, max > most * 1.8 ? most * 1.4 : max * 1.12);
}

function pieces(points, pick, gap) {
  const result = [];
  let current = null, last = 0;
  for (const p of points) {
    if (pick(p) === null) { current = null; continue; }
    if (!current || p[0] - last > gap) result.push(current = []);
    current.push(p);
    last = p[0];
  }
  return result;
}

/**
 * Latency over time. series: [{ name, color, points, step, interval }], where a point is
 * [time, median, p10, p90, min, max, loss %, probes]. Hover or use the arrow keys to read it, drag to zoom.
 */
export function timeChart(host, { from, to, series, band = false, height = 280, label, onZoom }) {
  if (host.dragging) return;
  const width = host.clientWidth;
  if (!width) return;
  const left = 44, right = 12, top = 14, axis = 24, lane = 8;
  const lanes = 10 + series.length * (lane + 2);
  const bottom = top + height;
  const total = bottom + lanes + axis;
  const x = (t) => left + ((t - from) / (to - from)) * (width - left - right);
  const centre = (serie, p) => Math.min(to, Math.max(from, p[0] + serie.step / 2));
  const scale = topOfScale(series.flatMap((d) => d.points.map((p) => p[band ? 3 : 1]).filter((v) => v !== null)));
  const y = (v) => bottom - (Math.min(v, scale) / scale) * height;

  const svg = s('svg', { width, height: total, viewBox: `0 0 ${width} ${total}`, role: 'img', tabindex: 0, 'aria-label': label });
  for (const v of valueTicks(scale)) {
    svg.append(
      s('line', { class: v ? 'grid' : 'base', x1: left, x2: width - right, y1: y(v), y2: y(v) }),
      s('text', { class: 'tick', x: left - 8, y: y(v) + 4, 'text-anchor': 'end' }, String(v)));
  }
  svg.append(s('text', { class: 'tick', x: left - 8, y: bottom + lanes - 3, 'text-anchor': 'end' }, 'lost'));
  for (const [t, text] of timeTicks(from, to, Math.max(2, (width - left) / 72))) {
    if (x(t) < left + 14 || x(t) > width - right - 14) continue;
    svg.append(s('text', { class: 'tick', x: x(t), y: total - 6, 'text-anchor': 'middle' }, text));
  }

  series.forEach((d, row) => {
    const gap = Math.max(d.step * 1.5, d.interval * 2500);
    const point = (p, v) => `${x(centre(d, p)).toFixed(1)},${y(v).toFixed(1)}`;
    for (const part of pieces(d.points, (p) => p[1], gap)) {
      if (band && part.length > 1) {
        const edge = [...part.map((p) => point(p, p[3])), ...part.toReversed().map((p) => point(p, p[2]))];
        svg.append(s('path', { d: `M${edge.join('L')}Z`, fill: d.color, opacity: 0.18 }));
      }
      svg.append(part.length > 1
        ? s('path', { d: `M${part.map((p) => point(p, p[1])).join('L')}`, class: 'line', stroke: d.color })
        : s('circle', { cx: x(centre(d, part[0])), cy: y(part[0][1]), r: 2, fill: d.color }));
    }
    // Small arrows mark values that go past the top of the scale.
    for (const p of d.points) {
      if (p[1] !== null && p[band ? 3 : 1] > scale) {
        const cx = x(centre(d, p));
        svg.append(s('path', { d: `M${cx - 4} ${top - 2}l4-6l4 6Z`, fill: d.color }));
      }
    }
    const laneTop = bottom + 8 + row * (lane + 2);
    svg.append(s('rect', { class: 'lane', x: left, y: laneTop, width: width - left - right, height: lane, rx: 2 }));
    for (const p of d.points) {
      if (!p[6]) continue;
      const start = Math.max(left, x(p[0]));
      const wide = Math.max(3, Math.min(width - right, x(p[0] + d.step)) - start);
      svg.append(s('rect', { x: start, y: laneTop, width: wide, height: lane, rx: 1, fill: d.color, opacity: 0.35 + 0.65 * Math.min(1, p[6] / 50) }));
    }
  });

  const cross = s('line', { class: 'cross', y1: top, y2: bottom + lanes, visibility: 'hidden' });
  const dots = s('g');
  const brush = s('rect', { class: 'brush', y: top, height: bottom - top, width: 0 });
  svg.append(brush, cross, dots);

  const times = [...new Set(series.flatMap((d) => d.points.map((p) => p[0] + d.step / 2)))].sort((a, b) => a - b);
  const nearest = (t) => {
    let low = 0, high = times.length - 1;
    while (high - low > 1) { const mid = (low + high) >> 1; if (times[mid] < t) low = mid; else high = mid; }
    return t - times[low] < times[high] - t ? times[low] : times[high];
  };
  const clear = () => { host.reading = null; cross.setAttribute('visibility', 'hidden'); dots.replaceChildren(); hideTip(); };
  const read = (time) => {
    if (!times.length) return;
    const t = nearest(time);
    host.reading = t;
    const at = Math.min(Math.max(x(t), left), width - right);
    cross.setAttribute('x1', at); cross.setAttribute('x2', at);
    cross.setAttribute('visibility', 'visible');
    dots.replaceChildren();
    const rows = [];
    for (const d of series) {
      const reach = Math.max(d.step, d.interval * 1000) * 0.75;
      let p = null;
      for (const q of d.points) if (Math.abs(q[0] + d.step / 2 - t) <= (p ? Math.abs(p[0] + d.step / 2 - t) : reach)) p = q;
      if (!p) { if (!band) rows.push(['–', d.name, d.color]); continue; }
      if (p[1] !== null) dots.append(s('circle', { class: 'dot', cx: x(centre(d, p)), cy: y(p[1]), r: 4.5, fill: d.color }));
      rows.push([withMs(p[1]), d.name + (p[6] && !band ? `, ${percent(p[6])} lost` : ''), d.color]);
      if (band) {
        if (p[7] > 1 && p[1] !== null) rows.push([`${ms(p[2])}–${ms(p[3])} ms`, '8 in 10 replies'], [`${ms(p[4])}–${ms(p[5])} ms`, 'fastest and slowest']);
        if (p[6]) rows.push([percent(p[6]), 'lost']);
      }
    }
    const box = svg.getBoundingClientRect();
    const size = series[0]?.step ?? 0;
    const title = size >= DAY ? day(t) : to - from > DAY ? `${day(t)}, ${clock(t)}` : size < MINUTE ? clockSeconds(t) : clock(t);
    showTip(box.left + at, box.top + top + height / 2, title, rows);
  };

  const timeAt = (event) => from + ((Math.min(Math.max(event.clientX - svg.getBoundingClientRect().left, left), width - right) - left) / (width - left - right)) * (to - from);
  let anchor = null;
  svg.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse' || event.button) return; // on a touch screen, dragging reads the chart
    event.preventDefault(); // no focus ring or text selection from a mouse
    anchor = timeAt(event);
    host.dragging = true;
    svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener('pointermove', (event) => {
    const t = timeAt(event);
    read(t);
    if (anchor === null) return;
    brush.setAttribute('x', x(Math.min(anchor, t)));
    brush.setAttribute('width', Math.abs(x(t) - x(anchor)));
  });
  const drop = (event) => {
    if (anchor === null) return;
    const [start, end] = [anchor, timeAt(event)].sort((a, b) => a - b);
    anchor = null;
    host.dragging = false;
    brush.setAttribute('width', 0);
    if (event.type === 'pointerup' && x(end) - x(start) > 8) { clear(); onZoom(start, Math.max(end, start + 30_000)); }
  };
  svg.addEventListener('pointerup', drop);
  svg.addEventListener('pointercancel', drop);
  svg.addEventListener('pointerleave', () => { if (anchor === null) clear(); });
  svg.addEventListener('blur', clear);
  svg.addEventListener('keydown', (event) => {
    const way = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (event.key === 'Escape') clear();
    if (!way || !times.length) return;
    event.preventDefault();
    const now = host.reading === null || host.reading === undefined ? times.length : times.indexOf(nearest(host.reading));
    read(times[Math.min(times.length - 1, Math.max(0, now + way))]);
  });

  const focused = host.contains(document.activeElement);
  const reading = host.reading;
  host.replaceChildren(svg);
  if (focused) svg.focus({ preventScroll: true });
  if (reading && !tip.hidden) read(reading); // a live refresh should not take the tooltip away
}

/** How often each latency occurs. */
export function spreadChart(host, spread, color) {
  const width = host.clientWidth;
  if (!width) return;
  if (!spread) return host.replaceChildren(h('p', { class: 'empty' }, 'No replies in this period.'));
  const height = 150, axis = 24, left = 4, right = 4;
  const slot = (width - left - right) / spread.share.length;
  const max = Math.max(...spread.share);
  const svg = s('svg', { width, height: height + axis, role: 'img', 'aria-label': 'How often each latency occurs' });
  const labelEvery = Math.ceil(48 / slot);
  spread.share.forEach((share, i) => {
    const low = spread.start + i * spread.width;
    const tail = i === spread.share.length - 1;
    const tall = share > 0 ? Math.max(2, (share / max) * (height - 8)) : 0;
    const w = Math.min(24, slot - 2), x = left + i * slot + (slot - w) / 2, r = Math.min(4, w / 2, tall);
    const number = (v) => String(Number(v.toFixed(2)));
    const text = tail ? `${number(low)} ms or more` : `${number(low)}–${number(low + spread.width)} ms`;
    const bar = s('path', { class: 'bar', fill: color, d: `M${x} ${height}v${-(tall - r)}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}v${tall - r}Z` });
    const show = () => { const b = bar.getBoundingClientRect(); showTip(b.right, b.top, text, [[percent(share), 'of replies', color]]); };
    svg.append(s('g', { class: 'hit', tabindex: share >= 0.5 ? 0 : undefined, role: 'img', 'aria-label': `${text}: ${percent(share)} of replies`, onpointermove: show, onfocus: show, onpointerleave: hideTip, onblur: hideTip },
      s('rect', { x: left + i * slot, y: 0, width: slot, height, fill: 'transparent' }), tall ? bar : null));
    if (i % labelEvery === 0 && left + i * slot < width - 40) svg.append(s('text', { class: 'tick', x: left + i * slot, y: height + 17 }, number(low)));
  });
  svg.append(s('line', { class: 'base', x1: left, x2: width - right, y1: height, y2: height }),
    s('text', { class: 'tick', x: width - right, y: height + 17, 'text-anchor': 'end' }, 'ms'));
  host.replaceChildren(svg);
}

/** Last seven days by hour. points as in timeChart, one per hour. */
export function weekChart(host, points, now) {
  const known = points.filter((p) => p[3] !== null);
  if (known.length < 2) return host.replaceChildren(h('p', { class: 'empty' }, 'This fills in as the hours go by.'));
  const values = known.map((p) => p[3]).sort((a, b) => a - b);
  const low = values[0];
  const high = Math.max(values[Math.floor((values.length - 1) * 0.97)], low * 1.25, low + 1);
  const shade = (v) => `color-mix(in oklab, var(--heat-low), var(--heat-high) ${Math.round(Math.min(1, (v - low) / (high - low)) * 100)}%)`;
  const cells = new Map(points.map((p) => { const d = new Date(p[0]); return [`${d.toDateString()} ${d.getHours()}`, p]; }));

  const grid = h('div', { class: 'week', role: 'table', 'aria-label': 'Latency by day and hour' });
  grid.append(h('div', { class: 'week-row', role: 'row' }, h('span', { role: 'columnheader' }),
    ...Array.from({ length: 24 }, (_, i) => h('span', { class: 'hour', role: 'columnheader' }, i % 6 === 0 ? `${i}:00` : ''))));
  for (let back = 6; back >= 0; back--) {
    const date = new Date(now);
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() - back);
    const row = h('div', { class: 'week-row', role: 'row' }, h('span', { class: 'weekday', role: 'rowheader' }, back ? weekday(date) : 'Today'));
    for (let hour = 0; hour < 24; hour++) {
      const p = cells.get(`${date.toDateString()} ${hour}`);
      const text = p ? `${withMs(p[3])}${p[6] ? `, ${percent(p[6])} lost` : ''}` : 'nothing measured';
      const silent = p && p[3] === null;
      const cell = h('span', { class: `cell${silent ? ' silent' : ''}`, role: 'cell', 'aria-label': text, style: p && !silent ? { background: shade(p[3]) } : undefined });
      if (p) {
        cell.addEventListener('pointermove', () => {
          const box = cell.getBoundingClientRect();
          showTip(box.right, box.top, `${day(p[0])}, ${clock(p[0])}`, [[withMs(p[3]), '9 in 10 were faster'], [withMs(p[1]), 'typical'], ...(p[6] ? [[percent(p[6]), 'lost']] : [])]);
        });
        cell.addEventListener('pointerleave', hideTip);
      }
      row.append(cell);
    }
    grid.append(row);
  }
  host.replaceChildren(grid, h('div', { class: 'scale' }, h('span', {}, `${ms(low)} ms`), h('i'), h('span', {}, `${ms(high)} ms or more`)));
}

/** The newest replies as little bars. Lost ones are full height and red. */
export function ticks(host, recent, usual) {
  const last = recent.slice(-40);
  const replies = last.map((r) => r.rtt).filter((r) => r !== null);
  const top = Math.max((usual ?? 0) * 2.5, 2, ...(usual === null ? replies : []));
  host.replaceChildren(...last.map((r) => h('i', {
    class: r.rtt === null ? 'lost' : undefined,
    style: { height: r.rtt === null ? '100%' : `${Math.max(8, Math.min(100, (r.rtt / top) * 100))}%` },
  })));
  host.setAttribute('aria-label', `Last ${last.length} checks: ${last.length - replies.length} lost`);
}

