// What index.js says about the networks, compared with github.com/bitcoin-desktop/schema, where that describes them.
// The library does not use the schema. Skipped where it is not installed (npm install).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { getNetworks } from 'sendtx';

let path;
try { path = createRequire(import.meta.url).resolve('@bitcoin-desktop/schema/schema/chain.jsonld'); } catch {}

const NAMES = { btc: 'mainnet', tbtc3: 'testnet', tbtc4: 'testnet4', signet: 'signet' };
const SPLIT = { xbt: 'mainnet', txbt4: 'testnet4' }; // the BLAKE2b chains use the network they split from
const MISSING = ['tbtc5', 'ltc', 'vtc']; // not in the schema

test('the networks are as the schema has them', { skip: !path && 'the schema is not installed' }, () => {
  const params = Object.fromEntries(JSON.parse(readFileSync(path, 'utf8'))['@graph'].filter((x) => x['@type'] === 'btc:NetworkParams').map((x) => [x.name, x])), all = getNetworks();
  for (const [ours, theirs] of Object.entries({ ...NAMES, ...SPLIT })) {
    assert.ok(params[theirs], `the schema has no ${theirs}`);
    assert.deepEqual([all[ours].magic, all[ours].port], [params[theirs].magic, params[theirs].port], ours);
  }
  // a new network here has to go in one of the lists above, and one that the schema gets has to leave MISSING
  assert.deepEqual(Object.keys(all).sort(), [...Object.keys(NAMES), ...Object.keys(SPLIT), ...MISSING].sort());
  for (const n of ['tbtc5', 'ltc']) assert.ok(!Object.values(params).some((p) => p.magic === all[n].magic), `the schema has ${n} now: compare it too`);
});
