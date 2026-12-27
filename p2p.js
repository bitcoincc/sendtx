// Send a transaction straight to a network's own nodes: no website, no node of one's own.
// It is offered to half of the nodes we reach; the other half are only listened to, so one of them
// announcing it means that it travelled. A node does not say why it leaves a transaction alone.
import net from 'node:net';
import { createHash } from 'node:crypto';

const sha256 = (b) => createHash('sha256').update(b).digest();
const hash256 = (b) => sha256(sha256(b));
const MSG_TX = 1, WITNESS = 0x40000000, MAX_MESSAGE = 4_100_000;

// a CompactSize number at `at` -> [number, the next position]
function compact(b, at) {
  const n = b.readUInt8(at);
  if (n < 0xfd) return [n, at + 1];
  if (n === 0xfd) return [b.readUInt16LE(at + 1), at + 3];
  if (n === 0xfe) return [b.readUInt32LE(at + 1), at + 5];
  return [Number(b.readBigUInt64LE(at + 1)), at + 9];
}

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

export function message(magic, command, payload = Buffer.alloc(0)) {
  const head = Buffer.alloc(24);
  head.write(magic, 0, 'hex'); head.write(command, 4, 'latin1'); head.writeUInt32LE(payload.length, 16);
  hash256(payload).copy(head, 20, 0, 4);
  return Buffer.concat([head, payload]);
}

function version() {
  const agent = Buffer.from('/sendtx/'), b = Buffer.alloc(80);
  b.writeInt32LE(70016, 0); b.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000)), 12);
  b.writeUInt32LE(Math.floor(Math.random() * 2 ** 32), 72);
  return Buffer.concat([b, Buffer.from([agent.length]), agent, Buffer.from([0, 0, 0, 0, 1])]); // height 0; 1: tell us of transactions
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

// the IPv4 addresses in an addr message that use this network's usual port
function addresses(payload, port) {
  const out = [];
  let [n, at] = compact(payload, 0);
  for (; n-- > 0; at += 30) {
    if (payload.readUInt16BE(at + 28) === port && payload.toString('hex', at + 12, at + 24) === '00000000000000000000ffff') out.push(payload.subarray(at + 24, at + 28).join('.'));
  }
  return out;
}

// One node, once we have greeted each other. `peer.on` is then told of every message.
function connect(host, port, magic, ms) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const peer = { get ip() { return socket.remoteAddress; }, get gone() { return socket.destroyed; }, on() {}, send(command, payload) { if (!socket.destroyed) socket.write(message(magic, command, payload)); }, close() { socket.destroy(); } };
    const fail = (why) => { clearTimeout(timer); socket.destroy(); reject(new Error(why)); };
    const timer = setTimeout(fail, ms, 'no answer');
    let buf = Buffer.alloc(0);
    socket.on('error', (e) => fail(e.message));
    socket.on('close', () => fail('closed'));
    socket.on('connect', () => peer.send('version', version()));
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 24) {
        const size = buf.readUInt32LE(16);
        if (buf.toString('hex', 0, 4) !== magic || size > MAX_MESSAGE) return fail('not a node of this network');
        if (buf.length < 24 + size) return;
        const command = buf.toString('latin1', 4, 16).replace(/\0+$/, ''), payload = buf.subarray(24, 24 + size), sum = buf.subarray(20, 24);
        buf = buf.subarray(24 + size);
        if (!hash256(payload).subarray(0, 4).equals(sum)) return fail('garbled message');
        if (command === 'version') peer.send('verack');
        else if (command === 'ping') { if (payload.length === 8) peer.send('pong', payload); }
        else if (command === 'verack') { clearTimeout(timer); resolve(peer); }
        else try { peer.on(command, payload); } catch { return fail('garbled message'); }
      }
    });
  });
}

/**
 * Offer a transaction to a network's nodes and wait for it to come round.
 * @returns {Promise<{txid: string, nodes: number, offered: number, asked: number, seen: boolean}>} the nodes
 *   reached, how many were offered the transaction and asked for it, and whether one of the others has announced it
 */
export async function sendToNodes(rawTx, { magic, port, peers, nodes = 8, timeout = 30000 }) {
  const txid = txidOf(rawTx), raw = Buffer.from(rawTx, 'hex');
  let open = [];
  const tried = new Set(), known = new Set(), offered = new Set(), asked = new Set();
  const until = Date.now() + timeout, ready = Date.now() + timeout / 3; // a third at most for finding nodes
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  let seen = false, done = false;
  const join = async (host) => {
    if (tried.has(host) || Date.now() >= ready) return;
    tried.add(host);
    let peer;
    try { peer = await connect(host, port, magic, Math.min(3000, ready - Date.now())); } catch { return; } // the others will do
    if (done || Date.now() >= ready || open.length >= nodes || open.some((p) => p.ip === peer.ip)) return peer.close(); // enough, or the same node by name and by address
    peer.on = (command, payload) => {
      if (command === 'addr') addresses(payload, port).forEach((a) => known.add(a));
      else if (command === 'getdata' && offered.has(peer) && !asked.has(peer) && names(payload, txid)) { asked.add(peer); peer.send('tx', raw); }
      else if (command === 'inv' && !offered.has(peer) && names(payload, txid)) seen = true;
    };
    open.push(peer);
  };
  const shuffled = (list) => list.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  try {
    await Promise.all(peers.map(join));
    if (!open.length) throw new Error('Could not reach any node of this network');
    for (const p of open) p.send('getaddr');
    const heard = Date.now() + Math.min(2000, (ready - Date.now()) / 2);
    while (known.size < nodes && Date.now() < heard) await pause(50);
    const dials = Promise.all(shuffled([...known]).slice(0, 4 * Math.max(0, nodes - open.length)).map(join)); // many are not there
    let dialled = false; dials.then(() => { dialled = true; });
    while (!dialled && open.length < nodes && Date.now() < ready) await pause(50);
    open = open.filter((p) => !p.gone);
    if (!open.length) throw new Error('Could not reach any node of this network');
    for (const p of shuffled(open).slice(0, Math.ceil(open.length / 2))) { offered.add(p); p.send('inv', inventory(txid)); }
    const alone = open.length === 1; // nobody to hear it from: enough once it is handed over
    while (!seen && !(alone && asked.size) && Date.now() < until) await pause(50);
    if (alone) await pause(500);
    return { txid, nodes: open.length, offered: offered.size, asked: asked.size, seen };
  } finally { done = true; for (const p of open) p.close(); }
}
