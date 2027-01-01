// One function per kind of check. Each resolves to { rtt } in milliseconds, { rtt: null, error }
// when nothing came back, or { fault } when the check itself cannot run here. A fault says nothing
// about the connection, so it is shown to the user but never recorded as loss.
import { execFile } from 'node:child_process';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const windows = process.platform === 'win32';
const since = (start) => Number(process.hrtime.bigint() - start) / 1e6;

export function parsePing(output) {
  // Windows also exits with 0 for "destination host unreachable"; only a real reply has a TTL.
  if (!/ttl[=:]/i.test(output)) return null;
  const match = /[=<]\s*(\d+(?:[.,]\d+)?)\s*ms/i.exec(output);
  return match ? Number(match[1].replace(',', '.')) : null;
}

/** The wording differs between glibc, musl (the Docker image) and Windows. */
export const pingError = (output) =>
  (/not known|name resolution|does not resolve|no usable address|try again|could not find/i.test(output) ? 'Name not found' : 'No reply');

function ping(host, timeout) {
  const args = windows
    ? ['-n', '1', '-w', String(timeout), host]
    : ['-n', '-c', '1', '-W', String(Math.ceil(timeout / 1000)), host];
  return new Promise((resolve) => {
    execFile('ping', args, { timeout: timeout + 2000, windowsHide: true }, (error, stdout, stderr) => {
      const rtt = parsePing(stdout);
      if (rtt !== null) return resolve({ rtt });
      if (error?.code === 'ENOENT') return resolve({ fault: 'The ping program is missing' });
      if (/not permitted|permission denied|lacking privilege/i.test(stderr)) {
        return resolve({ fault: 'Lattitude is not allowed to ping here. See "Ping is not permitted" in the README' });
      }
      resolve({ rtt: null, error: pingError(stderr + stdout) });
    });
  });
}

export function splitHostPort(address) {
  const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d{1,5})$/.exec(address);
  return match && { host: match[1] ?? match[2], port: Number(match[3]) };
}

async function tcp(address, timeout) {
  const { host, port } = splitHostPort(address);
  // Looking up the name is not part of the trip, so do it before the clock starts.
  let ip;
  try { ip = (await dns.promises.lookup(host)).address; } catch { return { rtt: null, error: 'Name not found' }; }
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const socket = net.connect({ host: ip, port });
    const done = (result) => { socket.destroy(); resolve(result); };
    socket.setTimeout(timeout, () => done({ rtt: null, error: 'No reply' }));
    socket.on('connect', () => done({ rtt: since(start) }));
    socket.on('error', (e) => done({ rtt: null, error: e.code === 'ECONNREFUSED' ? 'Connection refused' : 'No reply' }));
  });
}

function web(address, timeout) {
  return new Promise((resolve) => {
    const client = address.startsWith('https:') ? https : http;
    const start = process.hrtime.bigint();
    let timer;
    const done = (result) => { clearTimeout(timer); request.destroy(); resolve(result); };
    const request = client.get(address, {
      agent: false, // a fresh connection each time, as a visitor would make
      rejectUnauthorized: false, // home servers often have their own certificate; nothing private is sent
      headers: { 'user-agent': 'Lattitude' },
    });
    timer = setTimeout(() => done({ rtt: null, error: 'No reply' }), timeout);
    request.on('response', (response) => {
      const rtt = since(start);
      done(response.statusCode >= 500 ? { rtt: null, error: `Error ${response.statusCode}` } : { rtt });
    });
    request.on('error', (e) => done({ rtt: null, error: e.code === 'ENOTFOUND' ? 'Name not found' : 'No connection' }));
  });
}

function nameserver(address, timeout) {
  return new Promise((resolve) => {
    const resolver = new dns.Resolver({ timeout, tries: 1 });
    resolver.setServers([address]);
    const start = process.hrtime.bigint();
    resolver.resolve4('example.com', (error) => {
      const answered = !error || ['ENODATA', 'ENOTFOUND'].includes(error.code);
      resolve(answered ? { rtt: since(start) } : { rtt: null, error: 'No answer' });
    });
  });
}

const kinds = { ping, tcp, web, dns: nameserver };

export async function probe({ kind, address, interval }) {
  const limit = kind === 'web' ? 10_000 : 3000;
  const timeout = Math.min(limit, Math.max(1000, interval * 1000));
  const result = await kinds[kind](address, timeout);
  if (result.rtt) result.rtt = Math.round(result.rtt * 1000) / 1000;
  return result;
}

const PRIVATE = /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|f[cd][0-9a-f]{2}:|fe80:|::1$|localhost$)|\.(local|lan|home|internal|home\.arpa)$|^[^.:]+$/i;
export function guessScope(kind, address) {
  let host = address;
  if (kind === 'web') host = new URL(address).hostname.replace(/^\[|\]$/g, '');
  if (kind === 'tcp') host = splitHostPort(address).host;
  return PRIVATE.test(host) ? 'home' : 'internet';
}

export const INTERVALS = [1, 2, 5, 10, 30, 60, 300];
const HOST = /^[a-z0-9_]([a-z0-9._:%-]*[a-z0-9])?$|^::[a-f0-9:.]*$/i; // never starts with "-": it goes on a command line

/** Checks what the browser sent. Throws an Error whose message can be shown to the user. */
export function validateTarget(input) {
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const kind = text(input.kind);
  let address = text(input.address);
  if (!Object.hasOwn(kinds, kind)) throw new Error('Choose what to check');
  if (!address) throw new Error('Fill in an address');
  if (address.length > 500) throw new Error('That address is too long');

  if (kind === 'web') {
    if (!/^[a-z]+:\/\//i.test(address)) address = `https://${address}`;
    let url;
    try { url = new URL(address); } catch { throw new Error('That is not a web address'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Use an http or https address');
    if (url.username || url.password) throw new Error('Leave the user name and password out of the address');
    address = url.href;
  } else if (kind === 'tcp') {
    const parts = splitHostPort(address);
    if (!parts || !HOST.test(parts.host) || parts.port < 1 || parts.port > 65535) {
      throw new Error('Use an address with a port, such as 192.168.1.10:22');
    }
  } else if (kind === 'dns') {
    if (!net.isIP(address)) throw new Error('Use the IP address of the DNS server, such as 1.1.1.1');
  } else if (!HOST.test(address)) {
    throw new Error('Use a name or IP address, such as example.com or 192.168.1.1');
  }

  const interval = Number(input.interval ?? 5);
  if (!INTERVALS.includes(interval)) throw new Error('Choose how often to check');
  const scope = ['home', 'internet'].includes(input.scope) ? input.scope : guessScope(kind, address);
  const name = (text(input.name) || address).slice(0, 60);
  return { name, kind, address, interval, scope, enabled: input.enabled !== false };
}
