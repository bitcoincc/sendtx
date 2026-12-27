// What index.js says about the networks, compared with github.com/bitcoin-desktop/schema, where that describes them.
// The library does not use the schema. Skipped where it is not installed (npm install).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { getNetworks } from 'sendtx';

const { resolve } = createRequire(import.meta.url);
let paths;
try { resolve('@bitcoin-desktop/schema/package.json'); paths = ['chain.jsonld', 'overlays/testnet5.jsonld'].map((f) => `@bitcoin-desktop/schema/schema/${f}`); } catch {}

const NAMES = { btc: 'mainnet', tbtc3: 'testnet', tbtc4: 'testnet4', signet: 'signet', tbtc5: 'testnet5' };
const SPLIT = { xbt: 'mainnet', txbt4: 'testnet4' }; // the BLAKE2b chains use the network they split from
const MISSING = ['ltc', 'vtc']; // not in the schema

test('the networks are as the schema has them', { skip: !paths && 'the schema is not installed' }, () => {
  const params = Object.fromEntries(paths.flatMap((p) => JSON.parse(readFileSync(resolve(p), 'utf8'))['@graph']).filter((x) => x['@type'] === 'btc:NetworkParams').map((x) => [x.name, x])), all = getNetworks();
  for (const [ours, theirs] of Object.entries({ ...NAMES, ...SPLIT })) {
    assert.ok(params[theirs], `the schema has no ${theirs}`);
    assert.deepEqual([all[ours].magic, all[ours].port], [params[theirs].magic, params[theirs].port], ours);
  }
  // a new network here has to go in one of the lists above, and one that the schema gets has to leave MISSING
  assert.deepEqual(Object.keys(all).sort(), [...Object.keys(NAMES), ...Object.keys(SPLIT), ...MISSING].sort());
  assert.ok(!Object.values(params).some((p) => p.magic === all.ltc.magic), 'the schema has ltc now: compare it too');
});
