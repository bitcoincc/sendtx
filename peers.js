// Find some of a network's nodes and greet them, ready to talk to. No dependencies.
// It starts from the nodes it is given, asks each one it reaches for more, and takes turns between
// the answers it has so far: what a node claims only orders its own.
import net from 'node:net';
import { Resolver } from 'node:dns/promises';
import { createHash } from 'node:crypto';

const MAX_MESSAGE = 4_100_000, MAX_ADDRESSES = 1000; // the second is what nodes keep to themselves
const sha256 = (b) => createHash('sha256').update(b).digest();
export const hash256 = (b) => sha256(sha256(b));

// a CompactSize number at `at` -> [number, the next position]
export function compact(b, at) {
  const n = b.readUInt8(at);
  if (n < 0xfd) return [n, at + 1];
  if (n === 0xfd) return [b.readUInt16LE(at + 1), at + 3];
  if (n === 0xfe) return [b.readUInt32LE(at + 1), at + 5];
  return [Number(b.readBigUInt64LE(at + 1)), at + 9];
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

// the IPv4 addresses in an addr message that use this network's usual port and whose service bits fit,
// the most recently seen first
function addresses(payload, port, fits) {
  const out = [];
  let [n, at] = compact(payload, 0);
  if (n > MAX_ADDRESSES) throw new Error('too many');
  for (; n-- > 0; at += 30) {
    if (payload.readUInt16BE(at + 28) === port && fits(payload.readBigUInt64LE(at + 4)) && payload.toString('hex', at + 12, at + 24) === '00000000000000000000ffff') out.push([payload.subarray(at + 24, at + 28).join('.'), payload.readUInt32LE(at)]);
  }
  return out.sort((a, b) => b[1] - a[1]).map(([host]) => host);
}

// One node, once we have greeted each other. `peer.on` is then told of every message.
// Until then `waiting` holds the way to give up on it.
function connect(host, port, magic, fits, ms, waiting) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const peer = { get ip() { return socket.remoteAddress; }, get gone() { return socket.destroyed; }, on() {}, send(command, payload) { if (socket.writableLength > MAX_MESSAGE) socket.destroy(); /* it does not read */ if (!socket.destroyed) socket.write(message(magic, command, payload)); }, close() { socket.destroy(); } };
    const fail = (why) => { clearTimeout(timer); waiting.delete(fail); socket.destroy(); reject(new Error(why)); };
    const timer = setTimeout(fail, ms, 'no answer');
    waiting.add(fail);
    let buf = Buffer.alloc(0), introduced = false;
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
        if (command === 'version') { if (size < 12 || !fits(payload.readBigUInt64LE(4))) return fail('not wanted'); introduced = true; peer.send('verack'); }
        else if (command === 'ping') { if (payload.length === 8) peer.send('pong', payload); }
        else if (command === 'verack') { if (!introduced) return fail('did not say what it is'); clearTimeout(timer); waiting.delete(fail); resolve(peer); }
        else try { peer.on(command, payload); } catch { return fail('garbled message'); }
      }
    });
  });
}

const shuffled = (list) => list.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);

/**
 * Connect to some of a network's nodes, in random order. Close each one when done with it.
 * @param {Object} options
 * @param {string} options.magic - The network's message start, in hex
 * @param {number} options.port - The network's usual port
 * @param {string[]} options.peers - Hosts to start from; a name can stand for many
 * @param {number} options.avoid - Service bits: nodes that set one of them are left out (default: none)
 * @param {number} options.need - Service bits: nodes that do not set all of them are left out (default: none)
 * @param {number} options.nodes - How many are enough (default: 8)
 * @param {number} options.timeout - Return what there is after this many ms (default: 10000)
 * @returns {Promise<Array<{ip: string, gone: boolean, on: Function, send: Function, close: Function}>>}
 *   set `on` to be told of each message: (command, payload)
 * @throws {Error} If no node answered
 */
export async function findPeers({ magic, port, peers, avoid = 0, need = 0, nodes = 8, timeout = 10000 }) {
  const until = Date.now() + timeout, pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const open = [], tried = new Set(), known = new Map() /* host -> its turn */, waiting = new Set();
  const fits = (services) => !(services & BigInt(avoid)) && (services & BigInt(need)) === BigInt(need);
  const here = () => open.filter((p) => !p.gone); // some hang up
  let done = false;
  const join = async (host) => {
    if (tried.has(host) || Date.now() >= until) return;
    tried.add(host);
    let peer;
    try { peer = await connect(host, port, magic, fits, Math.min(3000, until - Date.now()), waiting); } catch { return; } // the others will do
    if (done || here().length >= nodes || open.some((p) => p.ip === peer.ip)) return peer.close(); // too late, enough, or the same node by name and by address
    let given = 0; // by this node
    peer.on = (command, payload) => { if (command === 'addr') for (const host of addresses(payload, port, fits)) if (given < MAX_ADDRESSES) known.set(host, Math.min(given++, known.get(host) ?? Infinity)); };
    open.push(peer);
    peer.send('getaddr');
  };
  const dns = new Resolver({ timeout: 2000, tries: 1 });
  let timer;
  const slow = new Promise((r) => { timer = setTimeout(r, Math.min(2500, timeout / 3)); }); // a name that takes longer is left out
  await Promise.all(peers.map(async (host) => { // a name can stand for many nodes
    const ips = net.isIP(host) ? [host] : await Promise.race([dns.resolve4(host).catch(() => [host]), slow]);
    for (const ip of ips ?? []) known.set(ip, -1); // these are tried first
  }));
  dns.cancel(); clearTimeout(timer);
  let quiet = Date.now() + Math.min(2000, (until - Date.now()) / 2); // no new addresses until then: there are no more
  const over = () => here().length >= nodes || Date.now() >= Math.min(quiet, until);
  while (true) {
    if (over()) {
      await pause(Math.min(200, Math.max(0, until - Date.now()))); // some hang up at once
      if (over()) break;
    }
    const next = shuffled([...known].filter(([host]) => !tried.has(host))).sort((a, b) => a[1] - b[1]).slice(0, 4 * (nodes - here().length)); // many are not there
    if (!next.length) { await pause(50); continue; }
    let dialled = false;
    Promise.all(next.map(([host]) => join(host))).then(() => { dialled = true; });
    while (!dialled && here().length < nodes && Date.now() < until) await pause(50);
    quiet = Date.now() + 1000;
  }
  done = true;
  for (const giveUp of waiting) giveUp('too late');
  const found = here();
  if (!found.length) throw new Error('Could not reach any node of this network');
  for (const p of found) p.on = () => {};
  return shuffled(found);
}
