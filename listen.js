// Listen on Nostr for transactions and send them straight to their network's nodes: the other end of nostr.js.
// For Node.js 22 or newer. Anyone can post there, so there are limits, and what is no transaction is left alone.
// The event's own signature is not checked: a transaction carries its own, and the nodes check those.
import { createHash } from 'node:crypto';
import sendtx, { getNetworks, isSupported } from './index.js';
import { KIND, RELAYS } from './nostr.js';
import { txidOf } from './p2p.js';

const MIN_HEX = 120, MAX_HEX = 800000; // the smallest transaction there is, and the largest that nodes pass on
const PER_EVENT = 5, PER_MINUTE = 30, SIDE_BY_SIDE = 4; // the last two for each network
const KEEP = 900; // seconds. Relays give the last ten minutes' events again each time we ask

const whole = (hex) => { try { return !!txidOf(hex); } catch { return false; } };

/**
 * What an event asks us to send
 * @param {Object} event - The Nostr event
 * @param {string[]} networks - The networks we send for
 * @returns {{network: string, txs: string[]}|null} null when it is not for us
 */
export function transactionsIn(event, networks, now = Date.now() / 1000) {
  const tags = (name) => (Array.isArray(event?.tags) ? event.tags : []).filter((t) => Array.isArray(t) && t[0] === name), tag = (name) => tags(name)[0];
  if (event?.kind !== KIND || !Number.isFinite(event.created_at) || !(Math.abs(now - event.created_at) < KEEP)) return null;
  if (tags('network').length > 1 || tags('magic').length > 1) return null;
  const name = tag('network')?.[1], magic = tag('magic')?.[1], all = getNetworks();
  // The BLAKE2b chains have the magic of the ordinary ones, so they go by name only. A name we do not know, or one
  // that does not fit the magic, may mean another chain with the same magic: leave it alone
  const network = tag('network')
    ? networks.find((n) => n === name && (!tag('magic') || magic === all[n].magic))
    : networks.find((n) => !all[n].need && magic === all[n].magic);
  if (!network) return null;
  const txs = (tag('transactions') ?? []).slice(1, 1 + PER_EVENT)
    .filter((h) => typeof h === 'string' && h.length >= MIN_HEX && h.length <= MAX_HEX && whole(h));
  return txs.length ? { network, txs } : null;
}

// Stay connected to one relay. Asking again every few minutes also shows a connection that died quietly. A relay that
// is down or turns us away is tried less and less often, up to every ten minutes. -> a function that stops it
function follow(url, onEvent, log) {
  const FIRST = 5000, AGAIN = 300000, QUIET = 30000;
  let wait = FIRST, stop;
  const open = () => {
    let ws, beat, quiet, ended = false;
    const since = Date.now();
    const close = () => { ended = true; clearInterval(beat); clearTimeout(quiet); try { ws?.close(); } catch {} };
    const end = (why) => {
      if (ended) return;
      close();
      if (Date.now() - since > 60000) wait = FIRST;
      log(`${url}: ${why}; trying again in ${wait / 1000} s`);
      const timer = setTimeout(open, wait);
      stop = () => clearTimeout(timer);
      wait = Math.min(wait * 2, 600000);
    };
    const ask = () => {
      clearTimeout(quiet); quiet = setTimeout(end, QUIET, 'no answer');
      try { ws.send(JSON.stringify(['REQ', 'sendtx', { kinds: [KIND], since: Math.floor(Date.now() / 1000) - 600 }])); } catch { end('closed'); }
    };
    stop = close;
    quiet = setTimeout(end, QUIET, 'no connection');
    try { ws = new WebSocket(url); } catch (e) { return end(e.message); }
    ws.onopen = () => { if (ended) return; log(`${url}: connected`); ask(); beat = setInterval(ask, AGAIN); };
    ws.onmessage = (m) => {
      if (ended) return;
      let a; try { a = JSON.parse(m.data); } catch { return; }
      if (a?.[0] === 'EVENT') try { onEvent(a[2]); } catch {} // whatever a relay sends, it must not stop us
      if (a?.[0] === 'EOSE') clearTimeout(quiet);
      if (a?.[0] === 'CLOSED') end(`turned away: ${(typeof a[2] === 'string' ? a[2] : '').replace(/[^ -~]/g, '?').slice(0, 100)}`);
    };
    ws.onerror = ws.onclose = () => end('closed');
  };
  open();
  return () => stop();
}

/**
 * Listen for transactions and send them, until stopped
 * @param {string|string[]} networks - Network identifiers, as for sendtx: only these are sent for
 * @param {Object} options
 * @param {string[]} options.relays - Where to listen (default: those that postTx posts to)
 * @param {Function} options.log - Told what happens, one line at a time
 * @param {Function} options.send - Sends one: (rawTx, network) => Promise<txid> (default: straight to the nodes).
 *   It has to settle: one that never does holds one of four places for good
 * @returns {Function} Stops listening. What is being sent at that moment is finished
 */
export function listen(networks, { relays = RELAYS, log = () => {}, send = (tx, network) => sendtx(tx, network, { p2p: true }) } = {}) {
  const names = [...new Set([networks].flat())];
  if (!names.length) throw new Error('Name at least one network to listen for');
  for (const n of names) if (!isSupported(n)) throw new Error(`Unknown network: ${n}. Supported: ${Object.keys(getNetworks()).join(', ')}`);
  if (!relays.length) throw new Error('Name at least one relay to listen on');
  for (const r of relays) if (!/^wss?:\/\/[^\s/]/.test(r) || !URL.canParse(r)) throw new Error(`Not a relay: ${r}. One starts with wss://`);
  if (!globalThis.WebSocket) throw new Error('Listening on Nostr needs Node.js 22 or newer');

  // For each network. recent: transaction -> when it came, as every relay sends its own copy. line: what still has to go out
  const state = new Map(names.map((n) => [n, { recent: new Map(), line: [], waiting: 0, busy: 0, told: -Infinity }]));
  const handled = new Map(); // event and transaction -> when
  const say = (line) => { try { log(line); } catch {} };
  let stopped = false;

  // The transactions of one event go in their order: one can spend from the one before it
  async function next(network, s) {
    if (stopped || s.busy >= SIDE_BY_SIDE || !s.line.length) return;
    s.busy++;
    for (const tx of s.line.shift()) {
      if (stopped) break;
      try { say(`${network}: sent ${await send(tx, network)}`); } catch (e) { say(`${network}: not known to be sent. ${e?.message ?? e}`); }
      s.waiting--;
    }
    s.busy--;
    next(network, s);
  }

  function onEvent(event) {
    const now = Date.now(), found = transactionsIn(event, names, now / 1000);
    if (!found || typeof event.id !== 'string' || event.id.length !== 64) return;
    const { network } = found, s = state.get(network), fresh = [];
    for (const [k, t] of s.recent) if (now - t > 60000) s.recent.delete(k);
    for (const [k, t] of handled) if (now - t > 2 * KEEP * 1000) handled.delete(k);
    for (const tx of found.txs) {
      // of all its bytes, not its id: otherwise a copy with a spoiled signature could keep the good one out
      const hash = createHash('sha256').update(tx, 'hex').digest('hex'), key = `${network} ${event.id} ${hash}`; // a relay can change an event and keep its id
      if (s.recent.has(hash) || handled.has(key)) continue;
      if (s.recent.size >= PER_MINUTE || s.waiting >= PER_MINUTE) {
        if (now - s.told > 60000) { s.told = now; say(`${network}: too many transactions, dropping some`); }
        break; // the rest may spend from this one
      }
      s.recent.set(hash, now); handled.set(key, now); s.waiting++;
      fresh.push(tx);
    }
    if (fresh.length) { s.line.push(fresh); next(network, s); }
  }

  const stops = [...new Set(relays)].map((url) => follow(url, onEvent, say));
  return () => { stopped = true; for (const stop of stops) stop(); };
}
