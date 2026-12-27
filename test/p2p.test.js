import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import sendtx, { getNetworks } from '../index.js';
import { txidOf, inventory, sendToNodes } from '../p2p.js';
import { findPeers, message } from 'sendtx/peers';

const MAGIC = '46495645';
// the example of BIP 143 (P2WPKH), signed, and mainnet's first payment
const SEGWIT = '01000000000102fff7f7881a8099afa6940d42d1e7f6362bec38171ea3edf433541db4e4ad969f00000000494830450221008b9d1dc26ba6a9cb62127b02742fa9d754cd3bebf337f7a55d114c8e5cdd30be022040529b194ba3f9281a99f2b1c0a19c0489bc22ede944ccf4ecbab4cc618ef3ed01eeffffffef51e1b804cc89d182d279655c3aa89e815b1b309fe287d9b2b55d57b90ec68a0100000000ffffffff02202cb206000000001976a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac9093510d000000001976a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac000247304402203609e17b84f6a7d30c80bfa610b5b4542f32a8a0d5447a12fb1366d7f01cc44a0220573a954c4518331561406f90300e8f3358f51928d43c212a8caed02de67eebee0121025476c2e83188368da1ff3e292e7acafcdb3566bb0ad253f62fc70f07aeee635711000000';
const FIRST = '0100000001c997a5e56e104102fa209c6a852dd90660a20b2d9c352423edce25857fcd3704000000004847304402204e45e16932b8af514961a1d3a1a25fdf3f4f7732e9d624c6c61548ab5fb8cd410220181522ec8eca07de4860a4acdd12909d831cc56cbbac4622082221a8768d1d0901ffffffff0200ca9a3b00000000434104ae1a62fe09c5f51b13905f07f06b99a2f7159b2225f374cd378d71302fa28414e7aab37397f554a7df5f142c21c1b7303b8a0626f1baded5c72a704f7e6cd84cac00286bee0000000043410411db93e1dcdb8a016b49840f8c53bc1eb68a382e97b1482ecad7b148a6909a5cb2e0eaddfb84ccf9744464f82e160bfa9b8b64f9d4c03f999b8643f656b412a3ac00000000';

test('a transaction id leaves the witness out', () => {
  assert.equal(txidOf(FIRST), 'f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16');
  assert.equal(txidOf(SEGWIT), 'e8151a2af31c368a35053ddd4bdb285a8595c769a3ad83e0fa02314a602d4609');
});

test('what is not one whole transaction is refused', () => {
  for (const hex of ['', '00', 'zz', FIRST.slice(2), FIRST.slice(0, -2), FIRST + '00', SEGWIT.slice(0, -2), 'ff'.repeat(80)]) assert.throws(() => txidOf(hex), /whole raw transaction/);
});

const running = [];
afterEach(() => { for (const stop of running.splice(0)) stop(); }); // also when a test fails

// Pretend nodes, one per loopback address, on one port. What one takes, the others announce, as `spread` allows.
async function network({ wants = true, spread = true, shares = [], magic = MAGIC, garble = false, repeat = 1, leaves = 0, blake2b = 0, silent = false }, hosts = ['127.0.0.1', '127.0.0.2', '127.0.0.3', '127.0.0.4']) {
  const all = new Set(), got = [], servers = [];
  let port = 0;
  for (const host of hosts) {
    const server = net.createServer((s) => {
      let buf = Buffer.alloc(0);
      all.add(s); s.on('error', () => {}); s.on('close', () => all.delete(s));
      s.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 24 && buf.length >= 24 + buf.readUInt32LE(16)) {
          const size = buf.readUInt32LE(16), command = buf.toString('latin1', 4, 16).replace(/\0+$/, ''), payload = buf.subarray(24, 24 + size);
          buf = buf.subarray(24 + size);
          if (command === 'version') {
            if (hosts.indexOf(host) < blake2b) payload[7] |= 0x10; if (!silent) s.write(message(magic, 'version', payload)); s.write(message(magic, 'verack')); }
          const list = Array.isArray(shares) ? shares : shares[host] ?? []; // one list for all, or one for each
          if (command === 'getaddr' && list.length) s.write(message(magic, 'addr', Buffer.concat([Buffer.from([0xfd, list.length & 255, list.length >> 8]), ...list.map((x) => { const { ip, at = 0, bits = 0 } = x.ip ? x : { ip: x }, b = Buffer.alloc(30); b.writeUInt32LE(at, 0); b.writeUInt32LE(bits, 4); b.fill(255, 22, 24); Buffer.from(ip.split('.').map(Number)).copy(b, 24); b.writeUInt16BE(port, 28); return b; })])));
          if (command === 'getaddr' && hosts.indexOf(host) < leaves) setTimeout(() => s.end(), 100);
          if (command === 'inv') { if (garble) s.write(Buffer.concat([message(magic, 'getdata', payload).subarray(0, 23), Buffer.from([1]), payload])); else if (wants) for (let i = 0; i < repeat; i++) s.write(message(magic, 'getdata', payload)); }
          if (command === 'tx') { got.push(payload.toString('hex')); if (spread) for (const o of all) o.write(message(magic, 'inv', inventory(txidOf(payload.toString('hex'))))); }
        }
      });
    });
    await new Promise((r) => server.listen(port, host, r));
    port = server.address().port; servers.push(server);
  }
  const stop = () => { for (const s of all) s.destroy(); for (const s of servers.splice(0)) s.close(); };
  running.push(stop);
  return { got, stop, options: { magic: MAGIC, port, peers: hosts, nodes: hosts.length, timeout: 3000 } };
}

test('sent once a node it was not offered to has it', async () => {
  const n = await network({});
  const r = await sendToNodes(FIRST, n.options);
  n.stop();
  assert.equal(r.seen, true); assert.equal(r.nodes, 4); assert.ok(r.asked >= 1 && r.asked <= 2);
  assert.equal(n.got[0], FIRST);
});

test('taken but not passed on is not called sent', async () => {
  const n = await network({ spread: false });
  const r = await sendToNodes(FIRST, n.options);
  n.stop();
  assert.deepEqual([r.asked, r.seen], [2, false]);
});

test('nobody asks for it', async () => {
  const n = await network({ wants: false });
  const r = await sendToNodes(FIRST, n.options);
  n.stop();
  assert.deepEqual([r.asked, r.seen], [0, false]); assert.equal(n.got.length, 0);
});

test('one node reached by name and by address counts once, and cannot vouch for itself', async () => {
  const n = await network({}, ['127.0.0.1']);
  const r = await sendToNodes(FIRST, { ...n.options, peers: ['127.0.0.1', 'localhost'] });
  n.stop();
  assert.deepEqual([r.nodes, r.asked, r.seen], [1, 1, false]);
});

test('a short timeout is kept, and still leaves the nodes time to answer', async () => {
  const n = await network({}), start = Date.now();
  const r = await sendToNodes(FIRST, { ...n.options, nodes: 8, timeout: 1200 });
  n.stop();
  assert.equal(r.seen, true); assert.ok(Date.now() - start < 1500);
});

test('a node that keeps asking gets it once', async () => {
  const n = await network({ repeat: 50, spread: false });
  await sendToNodes(FIRST, n.options);
  n.stop();
  assert.equal(n.got.length, 2);
});

test('nodes that hang up are not offered it, listened to or counted', async () => {
  const n = await network({ leaves: 2 });
  const r = await sendToNodes(FIRST, n.options);
  n.stop();
  assert.deepEqual([r.nodes, r.offered, r.asked, r.seen], [2, 1, 1, true]);
});

test('nodes of another network, garbled answers, and nobody there', async () => {
  const other = await network({ magic: '1c163f28' });
  await assert.rejects(sendToNodes(FIRST, other.options), /Could not reach/);
  other.stop();
  await assert.rejects(sendToNodes(FIRST, other.options), /Could not reach/);
  const bad = await network({ garble: true });
  assert.deepEqual((await sendToNodes(FIRST, bad.options)).asked, 0);
  bad.stop();
});

test('the other networks still go through their website', async () => {
  const { fetch } = globalThis, calls = [];
  globalThis.fetch = async (url, o) => { calls.push([url, o.method, o.headers['Content-Type'], o.body]); return new Response('ab'.repeat(32)); };
  try { assert.equal(await sendtx(FIRST, 'tbtc4'), 'ab'.repeat(32)); await sendtx(FIRST, 'tbtc5', { endpoint: 'https://example.com/tx' }); } finally { globalThis.fetch = fetch; }
  assert.deepEqual(calls, [['https://mempool.space/testnet4/api/tx', 'POST', 'text/plain', FIRST], ['https://example.com/tx', 'POST', 'text/plain', FIRST]]);
});

test('from one known node to the ones it knows, and no more than asked for', async () => {
  const ips = ['127.0.0.1', '127.0.0.2', '127.0.0.3', '127.0.0.4'];
  const n = await network({ shares: [...ips, '127.0.0.9'] }, ips);
  const all = await findPeers({ ...n.options, peers: ['127.0.0.1'] });
  const two = await findPeers({ ...n.options, peers: ['127.0.0.1'], nodes: 2 });
  assert.deepEqual(all.map((p) => p.ip).sort(), ips); assert.equal(two.length, 2);
  for (const p of [...all, ...two]) p.close();
  n.stop();
});

test('dead starting nodes do not matter while one is there', async () => {
  const n = await network({});
  const found = await findPeers({ ...n.options, peers: ['127.0.0.7', '127.0.0.8', 'no-such-host.invalid', ...n.options.peers] });
  for (const p of found) p.close();
  n.stop();
  assert.equal(found.length, 4);
});

test('p2p goes to the nodes', async () => {
  const n = await network({}), { ltc } = getNetworks(), { port, peers, magic } = ltc;
  Object.assign(ltc, n.options);
  try { assert.equal(await sendtx(FIRST, 'ltc', { p2p: true }), txidOf(FIRST)); } finally { Object.assign(ltc, { port, peers, magic }); n.stop(); }
  await assert.rejects(sendtx(FIRST, 'vtc'), /requires a custom endpoint/);
});

test('nodes of the BLAKE2b chains are left out where they share the network', async () => {
  const { btc, tbtc4, signet } = getNetworks();
  assert.deepEqual([btc.avoid, tbtc4.avoid, signet.avoid], [0x10000000, 0x10000000, undefined]);
  const n = await network({ blake2b: 2 });
  const without = await findPeers({ ...n.options, avoid: btc.avoid }), all = await findPeers(n.options);
  for (const p of [...without, ...all]) p.close();
  n.stop();
  assert.deepEqual([without.map((p) => p.ip).sort(), all.length], [['127.0.0.3', '127.0.0.4'], 4]);
});

test('what is sent leaves them out too, and so does what other nodes say about them', async () => {
  const n = await network({ blake2b: 2 }), avoid = 0x10000000;
  const r = await sendToNodes(FIRST, { ...n.options, avoid });
  n.stop();
  assert.deepEqual([r.nodes, r.seen], [2, true]);
  const said = await network({ shares: [{ ip: '127.0.0.2', bits: avoid }, '127.0.0.3'] });
  const found = await findPeers({ ...said.options, peers: ['127.0.0.1'], avoid });
  for (const p of found) p.close();
  said.stop();
  assert.deepEqual(found.map((p) => p.ip).sort(), ['127.0.0.1', '127.0.0.3']);
});

const range = (net) => Array.from({ length: 40 }, (_, i) => `127.0.${net}.${i + 1}`);

test('a node cannot put its own addresses first by calling them recent', async () => {
  const honest = range(1), hostile = range(2), starts = ['127.0.0.1', '127.0.0.2'];
  const n = await network({ shares: { [starts[0]]: honest, [starts[1]]: hostile.map((ip) => ({ ip, at: 0xffffffff })) } }, [...starts, ...honest, ...hostile]);
  const found = await findPeers({ ...n.options, peers: starts, nodes: 22 });
  for (const p of found) p.close();
  n.stop();
  assert.equal(found.length, 22); assert.ok(found.filter((p) => honest.includes(p.ip)).length >= 5);
});

test('of what one node knows, the most recently seen come first', async () => {
  const hosts = range(1), recent = hosts.slice(-4);
  const n = await network({ shares: hosts.map((ip) => ({ ip, at: recent.includes(ip) ? 2000 : 1000 })) }, ['127.0.0.1', ...hosts]);
  const found = await findPeers({ ...n.options, peers: ['127.0.0.1'], nodes: 2 }); // four are tried for the one still needed
  for (const p of found) p.close();
  n.stop();
  assert.ok(found.length === 2 && found.every((p) => p.ip === '127.0.0.1' || recent.includes(p.ip)));
});

test('nodes that greet and hang up do not take the place of others', async () => {
  const hosts = Array.from({ length: 8 }, (_, i) => `127.0.0.${i + 1}`), n = await network({ leaves: 4, shares: hosts }, hosts);
  const found = await findPeers({ ...n.options, peers: hosts.slice(0, 4), nodes: 4 });
  for (const p of found) p.close();
  n.stop();
  assert.deepEqual(found.map((p) => p.ip).sort(), hosts.slice(4));
});

test('too many addresses, replies never read, and no introduction', async () => {
  const many = await network({ shares: Array(1001).fill('127.0.0.2') }, ['127.0.0.1']);
  await assert.rejects(findPeers(many.options), /Could not reach/);
  many.stop();
  const n = await network({}, ['127.0.0.1']), [peer] = await findPeers(n.options);
  for (let i = 0; i < 10; i++) peer.send('ping', Buffer.alloc(1_000_000));
  assert.equal(peer.gone, true);
  n.stop();
  const silent = await network({ silent: true });
  await assert.rejects(findPeers(silent.options), /Could not reach/);
  silent.stop();
});

test('nothing keeps the process alive afterwards', async () => {
  const n = await network({}), start = Date.now();
  const code = `import { findPeers } from 'sendtx/peers'; for (const p of await findPeers(${JSON.stringify({ ...n.options, timeout: 10000 })})) p.close();`;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], { cwd: new URL('..', import.meta.url) });
  n.stop();
  assert.ok(Date.now() - start < 1800);
});

const root = new URL('..', import.meta.url), run = (...args) => promisify(execFile)(process.execPath, args, { cwd: root });

test('a web page can load it, and is told what it cannot do', async () => {
  assert.doesNotMatch(readFileSync(new URL('index.js', root), 'utf8'), /^\s*(import|export)\b[^;(]*\bfrom\b|^\s*import\s*['"]/m); // it stands alone
  const { stdout } = await run('--input-type=module', '-e', `const { log } = console; delete globalThis.process;
    const { sendtx } = await import('./index.js'); globalThis.fetch = async (url) => new Response('ab'.repeat(32));
    log(await sendtx('00', 'btc'), await sendtx('00', 'tbtc5', { endpoint: 'https://example.com/tx' }), await sendtx('00', 'tbtc5').catch((e) => e.message));`);
  assert.equal(stdout.trim(), `${'ab'.repeat(32)} ${'ab'.repeat(32)} Only Node.js can send straight to the nodes of Bitcoin Testnet5. In a web page, pass { endpoint: "..." } in options.`);
});

test('a website that starts to answer and stalls is given up on', async () => {
  const server = createServer((q, s) => { s.writeHead(200); s.write('ab'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  running.push(() => { server.closeAllConnections?.(); server.close(); });
  await assert.rejects(sendtx('00', 'btc', { endpoint: `http://127.0.0.1:${server.address().port}`, timeout: 300 }), /timed out after 300ms\. It may have been sent/);
});

test('the command line: version, and a mistyped option', async () => {
  assert.equal((await run('cli.js', '--version')).stdout.trim(), JSON.parse(readFileSync(new URL('package.json', root))).version);
  await assert.rejects(run('cli.js', '00', 'tbtc4', '--p2'), (e) => e.code === 1 && /Unknown option: --p2/.test(e.stderr));
  await assert.rejects(sendtx('00', 'constructor'), /Unknown network/);
});

test('each name means one chain, for the website and for the nodes', async () => {
  const { btc, tbtc4, xbt, txbt4 } = getNetworks(), bit = 0x10000000;
  for (const c of [btc, tbtc4]) assert.deepEqual([new URL(c.endpoint).host, c.avoid, c.need], ['mempool.space', bit, undefined]);
  for (const c of [xbt, txbt4]) assert.deepEqual([new URL(c.endpoint).host, c.avoid, c.need], ['mempool.guide', undefined, bit]);
  const n = await network({ blake2b: 2, shares: [{ ip: '127.0.0.2', bits: bit }, '127.0.0.3'] });
  const found = await findPeers({ ...n.options, peers: ['127.0.0.1'], need: bit });
  for (const p of found) p.close();
  assert.deepEqual(found.map((p) => p.ip).sort(), ['127.0.0.1', '127.0.0.2']);
  const r = await sendToNodes(FIRST, { ...n.options, need: bit });
  assert.deepEqual([r.nodes, r.seen], [2, true]);
});

test('no answer is not called a failure, an answer is', async () => {
  await assert.rejects(sendtx('00', 'btc', { endpoint: 'http://127.0.0.1:1/' }), /^Error: No answer from http:\/\/127\.0\.0\.1:1\/ \(.+\)\. It may have been sent/);
  const { fetch } = globalThis;
  globalThis.fetch = async () => new Response('bad-txns', { status: 400 });
  try { await assert.rejects(sendtx('00', 'btc'), { message: 'Broadcast failed (400): bad-txns' }); } finally { globalThis.fetch = fetch; }
});
