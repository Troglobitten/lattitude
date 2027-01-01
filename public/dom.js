const SVG = 'http://www.w3.org/2000/svg';

function fill(node, props, children) {
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'style') for (const [k, v] of Object.entries(value)) node.style.setProperty(k, v);
    else node.setAttribute(key, value === true ? '' : value);
  }
  // Strings become text nodes, so names typed by people can never turn into markup.
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
export const h = (tag, props, ...children) => fill(document.createElement(tag), props, children);
export const s = (tag, props, ...children) => fill(document.createElementNS(SVG, tag), props, children);

export const ms = (value) => (value === null || value === undefined ? '–' : value < 10 ? value.toFixed(1) : String(Math.round(value)));
export const withMs = (value) => (value === null || value === undefined ? 'no reply' : `${ms(value)} ms`);
export const percent = (value) => (value === null || value === undefined ? '–'
  : value === 0 ? '0%' : value < 0.01 ? '<0.01%' : `${value < 1 ? value.toFixed(2) : value < 10 ? value.toFixed(1) : Math.round(value)}%`);

const format = (options) => { const f = new Intl.DateTimeFormat(undefined, options); return (t) => f.format(t); };
export const clock = format({ hour: '2-digit', minute: '2-digit' });
export const clockSeconds = format({ hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const day = format({ weekday: 'short', day: 'numeric', month: 'short' });
export const shortDay = format({ day: 'numeric', month: 'short' });
export const weekday = format({ weekday: 'short' });
export const moment = (t) => `${day(t)}, ${clock(t)}`;

export function duration(length) {
  const seconds = Math.max(1, Math.round(length / 1000));
  if (seconds < 90) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ${minutes % 60} min` : `${Math.round(hours / 24)} days`;
}
