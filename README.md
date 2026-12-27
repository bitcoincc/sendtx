# sendtx

[![npm version](https://img.shields.io/npm/v/sendtx.svg)](https://www.npmjs.com/package/sendtx)
[![npm downloads](https://img.shields.io/npm/dm/sendtx.svg)](https://www.npmjs.com/package/sendtx)
[![license](https://img.shields.io/npm/l/sendtx.svg)](https://github.com/bitcoincc/sendtx/blob/gh-pages/LICENSE)
[![node](https://img.shields.io/node/v/sendtx.svg)](https://nodejs.org)

Broadcast raw transactions to Bitcoin, Litecoin, Vertcoin and testnets.

## Installation

```bash
npm install sendtx
```

## Usage

### As a module

```javascript
import sendtx from 'sendtx';

// Broadcast to Bitcoin testnet4 (default)
const txid = await sendtx(rawTxHex);

// Broadcast to specific network
const txid = await sendtx(rawTxHex, 'btc');

// With custom options
const txid = await sendtx(rawTxHex, 'vtc', {
  endpoint: 'https://your-vertcoin-node/api/tx',
  timeout: 60000
});
```

### As CLI

```bash
# Broadcast to testnet4 (default)
sendtx 0200000001...

# Broadcast to mainnet
sendtx 0200000001... btc

# Show help
sendtx --help

# List networks
sendtx --networks
```

## Supported Networks

| Network | Description | Endpoint |
|---------|-------------|----------|
| `btc` | Bitcoin Mainnet | mempool.guide/api/tx |
| `tbtc3` | Bitcoin Testnet3 | mempool.guide/testnet/api/tx |
| `tbtc4` | Bitcoin Testnet4 | mempool.guide/testnet4/api/tx |
| `tbtc5` | Bitcoin Testnet5 | None: sent straight to its nodes |
| `signet` | Bitcoin Signet | mempool.guide/signet/api/tx |
| `ltc` | Litecoin Mainnet | litecoinspace.org/api/tx |
| `vtc` | Vertcoin | Requires custom endpoint |

## Straight to the nodes

No website takes testnet5 transactions, so `sendtx` hands them to the network itself. It connects to up to eight nodes, offers the transaction to half of them, and listens to the rest. When one of those announces it, it has travelled, and `sendtx` prints its id. If that has not happened in 30 seconds, it says so and exits with an error. Nodes do not say why they leave a transaction alone. One node's word is enough for `sendtx`: a block is the real proof.

## API

### sendtx(rawTx, network?, options?)

Broadcast a raw transaction.

- `rawTx` (string) - Raw transaction hex
- `network` (string) - Network identifier (default: `'tbtc4'`)
- `options` (object)
  - `endpoint` (string) - Custom endpoint URL
  - `timeout` (number) - Request timeout in ms (default: 30000)
  - `onNodes` (function) - For networks without a website: told `{ txid, nodes, offered, asked, seen }`

Returns: `Promise<string>` - Transaction ID

### findPeers({ magic, port, peers, nodes?, timeout? })

Finds nodes of any Bitcoin-like network, for uses other than sending. It starts from the hosts in `peers`, asks them for more, and returns those that answered.

```javascript
import { getNetworks } from 'sendtx';
import { findPeers } from 'sendtx/peers';

const found = await findPeers(getNetworks().tbtc5);
for (const peer of found) {
  peer.on = (command, payload) => console.log(peer.ip, command, payload.length);
}
setTimeout(() => found.forEach((peer) => peer.close()), 60000);
```

- `nodes` (number) - How many are enough (default: 8)
- `timeout` (number) - Return what there is after this many ms (default: 10000)

### getNetworks()

Returns object with all supported network configurations.

### isSupported(network)

Check if a network is supported.

## License

AGPL-3.0-or-later
