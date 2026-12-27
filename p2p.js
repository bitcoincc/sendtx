// Send a transaction straight to a network's own nodes: no website, no node of one's own.
// It is offered to half of the nodes we reach; the other half are only listened to, so one of them
// announcing it means that it travelled. A node does not say why it leaves a transaction alone.
import { findPeers, compact, hash256 } from './peers.js';

const MSG_TX = 1, WITNESS = 0x40000000;

/** A raw transaction's id. Throws if it is not one whole transaction. */
export function txidOf(hex) {
  const bad = () => new Error('Not a whole raw transaction');
  if (!/^([0-9a-f]{2})+$/i.test(hex)) throw bad();
  const b = Buffer.from(hex, 'hex');
  try { // reading past the end throws
    const witness = b[4] === 0 && b[5] === 1, start = witness ? 6 : 4;
    let [inputs, at] = compact(b, start), n, len;
    for (let i = 0; i < inputs; i++) { [len, at] = compact(b, at + 36); at += len + 4; }
    [n, at] = compact(b, at);
    if (!inputs || !n) throw bad();
    while (n-- > 0) { [len, at] = compact(b, at + 8); at += len; }
    const end = at;
    if (witness) for (let i = 0; i < inputs; i++) {
      [n, at] = compact(b, at);
      while (n-- > 0) { [len, at] = compact(b, at); at += len; }
    }
    if (at + 4 !== b.length) throw bad();
    return hash256(Buffer.concat([b.subarray(0, 4), b.subarray(start, end), b.subarray(at)])).reverse().toString('hex');
  } catch { throw bad(); }
}

export function inventory(txid) {
  const b = Buffer.alloc(37);
  b[0] = 1; b.writeUInt32LE(MSG_TX, 1); Buffer.from(txid, 'hex').reverse().copy(b, 5);
  return b;
}

// does an inv or getdata name this transaction?
function names(payload, txid) {
  let [n, at] = compact(payload, 0);
  for (; n-- > 0; at += 36) {
    const type = payload.readUInt32LE(at) & ~WITNESS;
    if (type === MSG_TX && Buffer.from(payload.subarray(at + 4, at + 36)).reverse().toString('hex') === txid) return true;
  }
  return false;
}

/**
 * Offer a transaction to a network's nodes and wait for it to come round.
 * @returns {Promise<{txid: string, nodes: number, offered: number, asked: number, seen: boolean}>} the nodes
 *   reached, how many were offered the transaction and asked for it, and whether one of the others has announced it
 */
export async function sendToNodes(rawTx, { magic, port, peers, avoid, need, nodes = 8, timeout = 30000 }) {
  const txid = txidOf(rawTx), raw = Buffer.from(rawTx, 'hex'), offered = new Set(), asked = new Set();
  const until = Date.now() + timeout, pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const open = await findPeers({ magic, port, peers, avoid, need, nodes, timeout: timeout / 3 });
  let seen = false;
  try {
    for (const p of open) p.on = (command, payload) => {
      if (command === 'getdata' && offered.has(p) && !asked.has(p) && names(payload, txid)) { asked.add(p); p.send('tx', raw); }
      else if (command === 'inv' && !offered.has(p) && names(payload, txid)) seen = true;
    };
    for (const p of open.slice(0, Math.ceil(open.length / 2))) { offered.add(p); p.send('inv', inventory(txid)); }
    const alone = open.length === 1; // nobody to hear it from: enough once it is handed over
    while (!seen && !(alone && asked.size) && Date.now() < until) await pause(50);
    if (alone) await pause(500);
    return { txid, nodes: open.length, offered: offered.size, asked: asked.size, seen };
  } finally { for (const p of open) p.close(); }
}
