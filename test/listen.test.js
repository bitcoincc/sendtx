import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { listen, transactionsIn } from 'sendtx/listen';
import { eventFor } from 'sendtx/nostr';

// a whole transaction, a different one for each n
const tx = (n) => `0200000001${n.toString(16).padStart(64, '0')}0000000000ffffffff01e8030000000000001976a914${'00'.repeat(20)}88ac00000000`;
const { WebSocket } = globalThis, skip = !globalThis.crypto, pause = (ms = 5) => new Promise((r) => setTimeout(r, ms));
let stop = () => {};
afterEach(() => { stop(); stop = () => {}; globalThis.WebSocket = WebSocket; });

const event = (network, txs = [tx(1)], change = {}) => ({ id: 'a'.repeat(64), kind: 28333, created_at: Math.floor(Date.now() / 1000), content: '', tags: [...network, ['transactions', ...txs]], ...change });
const named = (n) => [['network', n]], magic = (m) => [['magic', m]];

// pretend relays: hear(event) comes from all of them; `answers` holds back what is sent until it is let go
async function start(networks, { hold = false, relays = ['wss://one', 'wss://two'] } = {}) {
  const sockets = [], sent = [], lines = [], answers = [];
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; this.asked = []; sockets.push(this); setTimeout(() => this.onopen?.(), 1); }
    send(s) { this.asked.push(JSON.parse(s)); this.say('EOSE', 'sendtx'); }
    say(...a) { this.onmessage({ data: JSON.stringify(a) }); }
    close() { this.closed = true; }
  };
  const send = (hex, network) => { sent.push([network, hex]); return hold ? new Promise((yes, no) => answers.push({ yes, no })) : Promise.resolve('id'); };
  stop = listen(networks, { relays, log: (l) => lines.push(l), send });
  await pause();
  return { sockets, sent, lines, answers, hear: (e) => { for (const s of sockets) s.say('EVENT', 'sendtx', e); } };
}

test('which network an event is for', () => {
  const all = ['btc', 'xbt', 'tbtc4', 'txbt4', 'tbtc5'], of = (tags, networks = all) => transactionsIn(event(tags), networks)?.network ?? null;
  assert.equal(of(magic('f9beb4d9')), 'btc'); assert.equal(of(magic('1c163f28')), 'tbtc4'); assert.equal(of(magic('46495645')), 'tbtc5');
  assert.equal(of(named('xbt')), 'xbt'); assert.equal(of(named('txbt4')), 'txbt4'); assert.equal(of(named('tbtc5')), 'tbtc5');
  assert.equal(of([...named('xbt'), ...magic('f9beb4d9')]), 'xbt');
  // never one for the other, whichever we listen for
  assert.equal(of(magic('f9beb4d9'), ['xbt']), null); assert.equal(of(named('xbt'), ['btc']), null);
  assert.equal(of([...named('xbt'), ...magic('f9beb4d9')], ['btc']), null);
  assert.equal(of([...named('another'), ...magic('f9beb4d9')]), null);
  assert.equal(of([...named('tbtc5'), ...magic('f9beb4d9')]), null);
  assert.equal(of([['network'], ...magic('f9beb4d9')]), null);
  assert.equal(of([...named('btc'), ...named('xbt')]), null); assert.equal(of([...magic('f9beb4d9'), ...magic('46495645')]), null);
  assert.equal(of([]), null); assert.equal(of(magic('fabfb5da')), null); assert.equal(of(named('constructor')), null);
});

test('what is no transaction, or not of now, is left alone', () => {
  const of = (txs, change) => transactionsIn(event(named('tbtc5'), txs, change), ['tbtc5'])?.txs ?? null, now = Date.now() / 1000;
  assert.deepEqual(of([tx(1), 'zz', 5, null, `${tx(2)}00`]), [tx(1)]);
  assert.deepEqual(of([1, 2, 3, 4, 5, 6].map(tx)), [1, 2, 3, 4, 5].map(tx));
  assert.equal(of(['ab'.repeat(100)]), null); assert.equal(of([]), null);
  for (const change of [{ kind: 1 }, { tags: null }, { tags: [null, 5] }, { created_at: now - 1000 }, { created_at: now + 1000 }, { created_at: undefined }, { created_at: { valueOf: 1, toString: 1 } }]) assert.equal(of([tx(1)], change), null);
  for (const odd of [null, undefined, 5, 'x', []]) assert.equal(transactionsIn(odd, ['tbtc5']), null);
});

test('what postTx makes is sent once, though every relay gives it and gives it again', { skip }, async () => {
  const l = await start(['tbtc5', 'xbt']), e = await eventFor([tx(1), tx(2)], 'xbt');
  l.hear(e); l.hear(e); l.hear(await eventFor(tx(1), 'xbt')); l.hear(await eventFor(tx(3), 'tbtc5')); l.hear(await eventFor(tx(4), 'btc'));
  await pause();
  assert.deepEqual(l.sent.filter(([n]) => n === 'xbt'), [['xbt', tx(1)], ['xbt', tx(2)]]);
  assert.deepEqual(l.sent.filter(([n]) => n !== 'xbt'), [['tbtc5', tx(3)]]);
  assert.deepEqual(l.sockets[0].asked[0].slice(0, 2), ['REQ', 'sendtx']); assert.deepEqual(l.sockets[0].asked[0][2].kinds, [28333]);
  assert.ok(l.lines.includes('xbt: sent id'));
});

test('one event in its order, others beside it, and a refusal stops nothing', async () => {
  const l = await start('tbtc5', { hold: true });
  l.hear(event(named('tbtc5'), [tx(1), tx(2)]));
  for (let i = 3; i < 8; i++) l.hear(event(named('tbtc5'), [tx(i)], { id: `${i}`.repeat(64) }));
  assert.deepEqual(l.sent.map(([, t]) => t), [1, 3, 4, 5].map(tx));
  l.answers[0].no(new Error('nobody asked')); await pause();
  assert.deepEqual(l.sent.at(-1)[1], tx(2)); assert.equal(l.sent.length, 5);
  assert.ok(l.lines.includes('tbtc5: not known to be sent. nobody asked'));
  l.answers[1].yes('id'); await pause();
  assert.deepEqual(l.sent.at(-1)[1], tx(6));
  stop(); l.answers[2].yes('id'); await pause();
  assert.equal(l.sent.length, 6); assert.ok(l.sockets.every((s) => s.closed));
});

test('stopped between two of one event: the second stays', async () => {
  const l = await start('tbtc5', { hold: true });
  l.hear(event(named('tbtc5'), [tx(1), tx(2)])); stop(); l.answers[0].yes('id'); await pause();
  assert.equal(l.sent.length, 1);
});

test('a relay giving an old event again is not a new request, posting again is', async (t) => {
  const l = await start('tbtc5'), e = event(named('tbtc5')), now = Date.now();
  l.hear(e); t.mock.method(Date, 'now', () => now + 300000);
  l.hear(e); assert.equal(l.sent.length, 1);
  l.hear({ ...e, id: 'b'.repeat(64) }); await pause(); assert.equal(l.sent.length, 2);
});

test('a relay that changes the network of an event does not keep the true one out', async () => {
  const l = await start(['txbt4', 'tbtc5']);
  l.hear(event(named('tbtc5'))); l.hear(event(named('txbt4'))); await pause();
  assert.deepEqual(l.sent, [['tbtc5', tx(1)], ['txbt4', tx(1)]]);
});

test('nothing that a relay says, or that log and send do, ends it', async () => {
  const l = await start('tbtc5', { hold: true, relays: ['wss://one'] }), [s] = l.sockets, odd = { toString: 1, valueOf: 1 };
  for (const x of [null, 5, 'x', [], {}, odd, [odd]]) {
    s.say(x); s.say('EVENT', 'sendtx', x); s.say('EOSE', x); s.onmessage({ data: x });
    s.say('EVENT', 'sendtx', event([['network', x]])); s.say('EVENT', 'sendtx', event([['magic', x]])); s.say('EVENT', 'sendtx', event(named('tbtc5'), [x]));
    for (const key of ['id', 'kind', 'tags', 'created_at']) s.say('EVENT', 'sendtx', event(named('tbtc5'), [tx(1)], { [key]: x }));
  }
  assert.equal(l.sent.length, 0);
  l.hear(event(named('tbtc5'), [tx(1), tx(2)])); l.answers[0].no(undefined); await pause();
  assert.equal(l.sent.length, 2); assert.ok(l.lines.includes('tbtc5: not known to be sent. undefined'));
  s.say('CLOSED', 'sendtx', odd); assert.ok(s.closed); stop();
  const sent = []; stop = listen('tbtc5', { relays: ['wss://one'], log: () => { throw new Error('log'); }, send: async (t) => { sent.push(t); } });
  await pause(); l.sockets.at(-1).say('EVENT', 'sendtx', event(named('tbtc5'), [tx(1), tx(2)])); await pause();
  assert.equal(sent.length, 2);
});

test('too many on one network do not hold up another', async () => {
  const l = await start(['tbtc5', 'signet']);
  for (let i = 1; i <= 40; i++) l.hear(event(named('tbtc5'), [tx(i)], { id: i.toString(16).padStart(64, '0') }));
  l.hear(event(named('signet'), [tx(99)], { id: 'f'.repeat(64) }));
  await pause(20);
  assert.equal(l.sent.filter(([n]) => n === 'tbtc5').length, 30); assert.equal(l.sent.filter(([n]) => n === 'signet').length, 1);
  assert.equal(l.lines.filter((x) => /too many/.test(x)).length, 1);
});

test('a relay that turns us away is tried again, less and less often', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const starting = start('tbtc5', { relays: ['wss://one'] }), { mock: { timers } } = t;
  timers.tick(5);
  const l = await starting;
  l.sockets[0].say('CLOSED', 'sendtx', 'no\u001b[2J'); assert.ok(l.sockets[0].closed);
  assert.ok(l.lines.includes('wss://one: turned away: no?[2J; trying again in 5 s'));
  timers.tick(4999); assert.equal(l.sockets.length, 1); timers.tick(1); assert.equal(l.sockets.length, 2);
  l.sockets[1].onclose(); timers.tick(9999); assert.equal(l.sockets.length, 2); timers.tick(1); assert.equal(l.sockets.length, 3);
  timers.tick(5); assert.equal(l.sockets[2].asked.length, 1); l.sockets[2].send = () => {}; // connected, and from now on it says nothing
  timers.tick(300000); assert.ok(!l.sockets[2].closed); timers.tick(30000); assert.ok(l.sockets[2].closed); assert.ok(l.lines.some((x) => /no answer/.test(x)));
  stop(); timers.tick(3600000); assert.equal(l.sockets.length, 3);
});

test('mistakes are told at once', async () => {
  globalThis.WebSocket = class { constructor() { assert.fail('connected'); } };
  assert.throws(() => listen([]), /at least one network/); assert.throws(() => listen(['tbtc5', 'nope']), /Unknown network: nope/);
  assert.throws(() => listen('tbtc5', { relays: [] }), /at least one relay/); assert.throws(() => listen('tbtc5', { relays: ['relay.example'] }), /Not a relay/);
  assert.throws(() => listen('tbtc5', { relays: ['ws://127.0.0.1:1 x'] }), /Not a relay/);
  globalThis.WebSocket = undefined;
  assert.throws(() => listen('tbtc5'), /Node.js 22/);
  const cli = (...args) => new Promise((r) => execFile(process.execPath, [new URL('../cli.js', import.meta.url).pathname, 'listen', ...args], { timeout: 10000 }, (e, out, err) => r([e?.code, err])));
  const said = await Promise.all([cli(), cli('nope'), cli('tbtc5', '--relays'), cli('tbtc5', '--relay', 'wss://one')]);
  for (const [i, what] of [/at least one network/, /Unknown network/, /Not a relay/, /Unknown option: --relay\n/].entries()) { assert.equal(said[i][0], 1); assert.match(said[i][1], what); }
});
