// The Lattitude face. Its mood follows the connection, here and in the browser tab.
const SKIN = { good: ['#2bb3a3', '#8be0d3'], choppy: ['#f0a92e', '#fbd98d'], down: ['#e0605a', '#f6b0a6'], waiting: ['#8a9ba5', '#c6d1d7'] };
const INK = '#12303b';
const eyes = `<g fill="${INK}"><ellipse cx="23" cy="31" rx="3.4" ry="4.4"/><ellipse cx="41" cy="31" rx="3.4" ry="4.4"/></g>
<g fill="#fff"><circle cx="24.3" cy="29.3" r="1.3"/><circle cx="42.3" cy="29.3" r="1.3"/></g>`;
const line = (d) => `<path d="${d}" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
const LOOK = {
  good: eyes + line('M37 22.5q4.5-4 9-.5') + line('M25 40.5q8 6.5 14.5-1.5'),
  choppy: eyes + line('M19 24.5l6.5-3M45 24.5l-6.5-3') + line('M22.5 43q3.2-4 6.4 0t6.4 0t6.4 0'),
  down: line('M20 28l6 6m0-6l-6 6M38 28l6 6m0-6l-6 6') + line('M25 45q7-6.5 14 0'),
  waiting: line('M19.5 31q3.5 3 7 0M37.5 31q3.5 3 7 0') + `<ellipse cx="32" cy="42" rx="2.6" ry="3" fill="${INK}"/>`,
};

export function face(mood) {
  const [skin, light] = SKIN[mood] ?? SKIN.waiting;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" aria-hidden="true"><g transform="rotate(-9 32 32)">
<circle cx="32" cy="32" r="29" fill="${skin}"/>
<g fill="none" stroke="${light}" stroke-width="2.2" stroke-linecap="round"><path d="M14.5 12.5q17.5 7 35 0"/><path d="M5.5 24q5 2.6 9 3.4M58.5 24q-5 2.6-9 3.4"/><path d="M8.5 47q23.5 9.5 47 0"/></g>
<g fill="#ff8f7d" opacity=".55"><ellipse cx="16.5" cy="38.5" rx="3.8" ry="2.4"/><ellipse cx="47.5" cy="38.5" rx="3.8" ry="2.4"/></g>
${LOOK[mood] ?? LOOK.waiting}</g></svg>`;
}
