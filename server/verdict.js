// Turns the newest replies into one plain sentence: is it fine, and if not, where is the trouble?

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
};

/** recent: [{ rtt }], oldest first. usual: this target's normal latency in ms, or null. */
export function health(recent, usual) {
  const window = recent.slice(-12);
  if (window.length < 3) return { state: 'waiting', now: null };
  const replies = window.filter((s) => s.rtt !== null).map((s) => s.rtt);
  const now = median(replies);
  if (window.slice(-3).every((s) => s.rtt === null)) return { state: 'down', now: null };
  if (window.length - replies.length >= 2) return { state: 'lossy', now };
  // Both a factor and a margin: 1 ms to 4 ms at home is noise, 20 ms to 45 ms is not.
  if (usual !== null && now > usual * 1.5 + 8) return { state: 'slow', now };
  return { state: 'ok', now };
}

const ms = (value) => `${value < 10 ? value.toFixed(1) : Math.round(value)} ms`;
const list = (names) => (names.length > 3 ? `${names.length} targets` : names.join(names.length === 2 ? ' and ' : ', '));

/** targets: [{ name, scope, state, now, usual }] of everything that is switched on. */
export function verdict(targets) {
  const ready = targets.filter((t) => t.state !== 'waiting');
  if (!targets.length) return { mood: 'waiting', title: 'Nothing to watch yet', text: 'Add a target to get started.', now: null };
  if (!ready.length) return { mood: 'waiting', title: 'Taking a first look', text: 'The first replies are on their way.', now: null };

  const home = ready.filter((t) => t.scope === 'home');
  const away = ready.filter((t) => t.scope === 'internet');
  const main = away.length ? away : home;
  const bad = (group) => group.filter((t) => t.state !== 'ok');
  const down = (group) => group.filter((t) => t.state === 'down');
  const most = (some, group) => group.length > 0 && some.length * 2 > group.length;

  const now = median(main.filter((t) => t.now !== null).map((t) => t.now));
  const usual = median(main.filter((t) => t.usual !== null).map((t) => t.usual));
  const homeFine = home.length > 0 && bad(home).length === 0;
  const homeBad = most(bad(home), home);

  if (down(main).length === main.length) {
    if (!away.length) return { mood: 'down', title: 'No sign of life', text: `${list(main.map((t) => t.name))} stopped answering.`, now: null };
    if (homeFine) return { mood: 'down', title: 'The internet is out', text: 'Your home network still answers, so the trouble is past your router.', now: null };
    if (homeBad) return { mood: 'down', title: 'Nothing answers', text: 'Your home network is struggling too, so start with the router or the cable to it.', now: null };
    return { mood: 'down', title: 'The internet is out', text: 'None of your internet targets answer.', now: null };
  }

  if (most(bad(main), main)) {
    const lossy = main.filter((t) => t.state === 'lossy' || t.state === 'down').length * 2 >= bad(main).length;
    const what = lossy ? 'Some replies go missing.' : `Replies take ${ms(now)}${usual === null ? '' : `, normally ${ms(usual)}`}.`;
    let where = '';
    if (away.length && homeFine) where = ' Your home network is fine, so the trouble is past your router.';
    if (away.length && homeBad) where = ' Your home network is struggling too, so start with Wi-Fi or the router.';
    return { mood: 'choppy', title: 'A bit choppy', text: what + where, now };
  }

  const odd = bad(ready);
  if (odd.length) {
    const silent = odd.every((t) => t.state === 'down');
    const verb = silent ? (odd.length > 1 ? 'do not answer' : 'does not answer') : (odd.length > 1 ? 'are struggling' : 'is struggling');
    return { mood: 'choppy', title: 'Mostly smooth', text: `${list(odd.map((t) => t.name))} ${verb}. The rest is fine.`, now };
  }
  return { mood: 'good', title: 'Smooth sailing', text: usual === null ? 'Every reply is coming back nicely.' : `Everything answers as quickly as usual.`, now };
}
