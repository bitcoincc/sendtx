import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { eventFor, postTx, signOnce } from 'sendtx/nostr';

const { WebSocket } = globalThis, sha = (...parts) => createHash('sha256').update(Buffer.concat(parts.map((p) => Buffer.from(p, 'hex')))).digest('hex');
afterEach(() => { globalThis.WebSocket = WebSocket; });

test("signatures: BIP 340's own examples", { skip: !globalThis.crypto }, async () => {
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n, z = (s) => s.padStart(64, '0');
  const tagged = (name, ...parts) => { const t = createHash('sha256').update(name).digest('hex'); return sha(t, t, ...parts); };
  for (const [d, odd, key, aux, m, sig] of [
    [z('3'), false, 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9', z(''), z(''), 'e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca821525f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0'],
    ['b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef', true, 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659', z('1'), '243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89', '6896bd60eeae296db48a229ff71dfe071bde413e6d43f917dc8dcf8c78de33418906d11ac976abccb20b091292bff4ea897efcb639ea871cfa95f6de339e4b0a'],
  ]) {
    // the examples make k from the key; which of d and N - d they use depends on the public key
    const k = [d, z((N - BigInt(`0x${d}`)).toString(16))].map((s) => {
      const t = z((BigInt(`0x${s}`) ^ BigInt(`0x${tagged('BIP0340/aux', aux)}`)).toString(16));
      return BigInt(`0x${tagged('BIP0340/nonce', t, key, m)}`) % N;
    });
    const made = await Promise.all(k.map((n) => signOnce(m, BigInt(`0x${d}`), n)));
    assert.ok(made.includes(sig), `${odd}`);
  }
});

test('the event: the magic for ordinary chains, only our name for the BLAKE2b ones', { skip: !globalThis.crypto }, async () => {
  const e = await eventFor(['AB01', 'cd'], 'btc', 5), other = await eventFor('ab01', 'xbt', 5);
  assert.deepEqual([e.kind, e.created_at, e.content, e.tags], [28333, 5, '', [['magic', 'f9beb4d9'], ['transactions', 'ab01', 'cd']]]);
  assert.deepEqual(other.tags, [['network', 'xbt'], ['transactions', 'ab01']]);
  assert.deepEqual((await eventFor('ab', 'txbt4')).tags[0], ['network', 'txbt4']);
  assert.equal(e.id, createHash('sha256').update(JSON.stringify([0, e.pubkey, 5, 28333, e.tags, ''])).digest('hex'));
  assert.notEqual(e.pubkey, other.pubkey); assert.match(e.sig, /^[0-9a-f]{128}$/);
  for (const bad of ['', 'abc', 'zz', [], ['ab', ''], undefined, 1234]) await assert.rejects(eventFor(bad, 'btc'), /Not a raw transaction/);
  await assert.rejects(eventFor('ab', 'nope'), /Unknown network/);
});

test('the event is what gets signed', { skip: !globalThis.crypto }, async (t) => {
  const made = [];
  t.mock.method(crypto, 'getRandomValues', (b) => { b.fill(made.length + 7); made.push(BigInt(`0x${Buffer.from(b).toString('hex')}`) + 1n); return b; });
  const e = await eventFor('ab', 'btc');
  assert.equal(made.length, 2); assert.equal(e.sig, await signOnce(e.id, ...made));
});

test('posting: which relays took it, and an error when none did', { skip: !globalThis.crypto }, async (t) => {
  globalThis.WebSocket = class {
    constructor(url) { if (url === 'bad') throw new Error('no'); this.url = url; setTimeout(() => (url === 'down' ? this.onerror() : this.onopen())); }
    send(s) { const [, e] = JSON.parse(s), say = (...a) => this.onmessage({ data: JSON.stringify(a) }); say('NOTICE', 'hello'); say('OK', 'another', true); if (this.url !== 'mute') say('OK', e.id, this.url === 'yes', ''); }
    close() {}
  };
  assert.deepEqual(await postTx('ab', 'tbtc5', { relays: ['no', 'yes', 'down', 'bad', 'mute'], timeout: 50 }), ['yes']);
  await assert.rejects(postTx('ab', 'tbtc5', { relays: ['no', 'down'] }), /No relay said that it took it\. It may have been sent/);
  globalThis.WebSocket = undefined;
  await assert.rejects(postTx('ab', 'tbtc5'), /needs WebSocket/);
  globalThis.WebSocket = class { constructor() { assert.fail('posted'); } };
  t.mock.getter(crypto, 'subtle', () => undefined);
  await assert.rejects(postTx('ab', 'tbtc5'), /page on https/);
});

test('a web page can load it: it imports only index.js', () => {
  assert.deepEqual(readFileSync(new URL('../nostr.js', import.meta.url), 'utf8').match(/\bfrom '.*?'|\bimport\(.*?\)/g), ["from './index.js'"]);
});
