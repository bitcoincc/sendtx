// Hand a transaction to whoever listens for them on Nostr, from a web page too. No dependencies.
// The format is that of nostr-protocol/nips#476: kind 28333, which relays pass on and need not keep.
// A relay taking it does not mean that it was sent: somebody has to be listening.
import { getNetworks, isSupported } from './index.js';

export const KIND = 28333;
export const RELAYS = ['wss://relay.primal.net', 'wss://purplerelay.com', 'wss://nostr.stakey.net', 'wss://soloco.nl'];

const P = 2n ** 256n - 2n ** 32n - 977n, N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const mod = (a, m = P) => ((a % m) + m) % m;
const hex = (n) => n.toString(16).padStart(64, '0');
const bytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const sha256 = async (b) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');
const random = () => BigInt(`0x${Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) => x.toString(16).padStart(2, '0')).join('')}`) % (N - 1n) + 1n;

function inverse(a) {
  let [r, s, x, y] = [mod(a), P, 1n, 0n];
  while (r > 1n) { const q = s / r; [r, s, x, y] = [s - q * r, r, y - q * x, x]; }
  return mod(x);
}
function add(a, b) {
  if (!a || !b) return a ?? b;
  if (a[0] === b[0] && a[1] !== b[1]) return null;
  const m = mod(a[0] === b[0] ? 3n * a[0] * a[0] * inverse(2n * a[1]) : (b[1] - a[1]) * inverse(b[0] - a[0]));
  const x = mod(m * m - a[0] - b[0]);
  return [x, mod(m * (a[0] - x) - a[1])];
}
function times(k) {
  let sum = null;
  for (let p = G; k; k >>= 1n, p = add(p, p)) if (k & 1n) sum = add(sum, p);
  return sum;
}

// A BIP 340 signature. Only for keys that are used once and thrown away: it takes no care to hide them from
// others on the same computer, and k must never be used twice
export async function signOnce(message, d, k) {
  const [key, r] = [times(d), times(k)], tag = await sha256(new TextEncoder().encode('BIP0340/challenge'));
  const e = BigInt(`0x${await sha256(bytes(tag + tag + hex(r[0]) + hex(key[0]) + message))}`);
  return hex(r[0]) + hex(mod((r[1] & 1n ? N - k : k) + e * (key[1] & 1n ? N - d : d), N));
}

/**
 * The event for one or more transactions, signed with a new key each time: a lasting one would link payments.
 * The BLAKE2b chains have the same magic as the ordinary ones, so there it is left out. Otherwise others who
 * follow the proposal would send the transaction to the ordinary chain, where it may be valid too. One who
 * does not look at the magic still could.
 */
export async function eventFor(rawTxs, network, now = Math.floor(Date.now() / 1000)) {
  if (!isSupported(network)) throw new Error(`Unknown network: ${network}. Supported: ${Object.keys(getNetworks()).join(', ')}`);
  const list = [rawTxs].flat(), { magic, need } = getNetworks()[network], d = random(), kind = KIND, content = '';
  if (!list.length || !list.every((t) => typeof t === 'string' && /^([0-9a-f]{2})+$/i.test(t))) throw new Error('Not a raw transaction in hex');
  const tags = [need ? ['network', network] : ['magic', magic], ['transactions', ...list.map((t) => t.toLowerCase())]], pubkey = hex(times(d)[0]);
  const id = await sha256(new TextEncoder().encode(JSON.stringify([0, pubkey, now, kind, tags, content])));
  return { id, pubkey, created_at: now, kind, tags, content, sig: await signOnce(id, d, random()) };
}

// -> true when the relay says that it took the event
const post = (url, event, timeout) => new Promise((resolve) => {
  let ws;
  const end = (ok) => { clearTimeout(timer); resolve(ok); try { ws?.close(); } catch {} };
  const timer = setTimeout(end, timeout, false);
  try { ws = new WebSocket(url); } catch { return end(false); }
  ws.onopen = () => ws.send(JSON.stringify(['EVENT', event]));
  ws.onmessage = (m) => { let a; try { a = JSON.parse(m.data); } catch { return; } if (a?.[0] === 'OK' && a[1] === event.id) end(a[2] === true); };
  ws.onerror = ws.onclose = () => end(false);
});

/**
 * Post transactions on Nostr, for a listener to send
 * @param {string|string[]} rawTxs - Raw transaction hex. Several go in the order given: one can spend from the one before it
 * @param {string} network - Network identifier, as for sendtx
 * @param {Object} options
 * @param {string[]} options.relays - Where to post (default: RELAYS)
 * @param {number} options.timeout - How long a relay may take, in ms (default: 10000)
 * @returns {Promise<string[]>} The relays that took it. That does not mean it was sent
 * @throws {Error} If no relay said that it took it
 */
export async function postTx(rawTxs, network, { relays = RELAYS, timeout = 10000 } = {}) {
  if (!globalThis.WebSocket) throw new Error('Nostr needs WebSocket: a web page, or Node.js 22 or newer');
  if (!globalThis.crypto?.subtle) throw new Error('Posting on Nostr needs a page on https');
  const event = await eventFor(rawTxs, network), took = await Promise.all(relays.map((url) => post(url, event, timeout)));
  if (!took.includes(true)) throw new Error('No relay said that it took it. It may have been sent: check before paying again');
  return relays.filter((_, i) => took[i]);
}
