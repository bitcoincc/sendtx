# sendtx

[![npm version](https://img.shields.io/npm/v/sendtx.svg)](https://www.npmjs.com/package/sendtx)
[![npm downloads](https://img.shields.io/npm/dm/sendtx.svg)](https://www.npmjs.com/package/sendtx)
[![license](https://img.shields.io/npm/l/sendtx.svg)](https://github.com/bitcoincc/sendtx/blob/gh-pages/LICENSE)
[![node](https://img.shields.io/node/v/sendtx.svg)](https://nodejs.org)

Broadcast raw transactions to Bitcoin, Litecoin, Vertcoin and testnets.

- **Through a website**, or **straight to the network's nodes**, with no website and no node of your own
- **Over Nostr**, from a web page, for someone listening to send
- Nine networks, no dependencies, in Node.js and in web pages

[Try it in your browser](https://bitcoincc.github.io/sendtx/send.html)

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
const txid2 = await sendtx(rawTxHex, 'btc');

// With custom options
const txid3 = await sendtx(rawTxHex, 'vtc', {
  endpoint: 'https://your-vertcoin-node/api/tx',
  timeout: 60000
});
```

### In a web page

The same module works in a web page, with nothing to install:

```html
<script type="module">
  import sendtx from 'https://cdn.jsdelivr.net/npm/sendtx/index.js';
</script>
```

The endpoint has to allow requests from web pages. All those below do, except the one for `txbt4`. Sending straight to the nodes, below, needs Node.js.

[send.html](https://bitcoincc.github.io/sendtx/send.html) is such a page: paste a signed transaction, choose a network and send it. Where no website lets it in, it posts on Nostr. `?network=tbtc5&tx=0200…` fills in the form and does not send.

### As CLI

```bash
# Broadcast to testnet4 (default)
sendtx 0200000001...

# Broadcast to mainnet
sendtx 0200000001... btc

# Send straight to a network's nodes, not through a website
sendtx 0200000001... signet --p2p

# Send what others post on Nostr for these networks
sendtx listen tbtc5 txbt4

# Show help
sendtx --help

# List networks
sendtx --networks
```

## Coming from 0.1.0

**Check your network name before you send.** 0.1.0 sends `btc` and `tbtc4` (the default) to mempool.guide, which follows the BLAKE2b chains. Now each chain has its own name:

| You want | 0.1.0 | 0.2.0 |
|---|---|---|
| Bitcoin | your own `endpoint` | `btc` |
| Bitcoin's testnet4 | your own `endpoint` | `tbtc4` (default) |
| The BLAKE2b chain | `btc` | `xbt` |
| Its testnet4 | `tbtc4` (default) | `txbt4` |

- `tbtc3` and `signet` now go through mempool.space
- When no answer comes, the error has a new text, and says that the transaction may have been sent
- The licence is now AGPL-3.0-or-later. It was MIT

New: testnet5, `--p2p`, `sendtx listen`, `postTx` and `findPeers`, all described below.

## Supported Networks

| Network | Description | Endpoint | `--p2p` |
|---------|-------------|----------|---------|
| `btc` | Bitcoin Mainnet | mempool.space/api/tx | Yes |
| `tbtc3` | Bitcoin Testnet3 | mempool.space/testnet/api/tx | Yes |
| `tbtc4` | Bitcoin Testnet4 | mempool.space/testnet4/api/tx | Yes |
| `xbt` | Bitcoin BLAKE2b | mempool.guide/api/tx | Yes |
| `txbt4` | Bitcoin BLAKE2b Testnet4 | mempool.guide/testnet4/api/tx | Yes |
| `tbtc5` | Bitcoin Testnet5 | None | Always |
| `signet` | Bitcoin Signet | mempool.space/signet/api/tx | Yes |
| `ltc` | Litecoin Mainnet | litecoinspace.org/api/tx | Yes |
| `vtc` | Vertcoin | Requires custom endpoint | Yes |

## Straight to the nodes

With `--p2p`, `sendtx` hands the transaction to the network itself. No website takes testnet5 transactions, so there it always does, unless you give an endpoint. It connects to up to eight nodes, offers the transaction to half of them, and listens to the rest. When one of those announces it, it has travelled, and `sendtx` prints its id. If that has not happened in 30 seconds, it says so and exits with an error. Nodes do not say why they leave a transaction alone. One node's word is enough for `sendtx`: a block is the real proof.

`btc` and `tbtc4` are Bitcoin and its testnet4; `xbt` and `txbt4` are the BLAKE2b chains that split from them. Their nodes are on the same networks, but those of the BLAKE2b chains say so when they are greeted (service bit 28). `sendtx` uses only those for `xbt` and `txbt4`, and leaves them out for `btc` and `tbtc4`. A BLAKE2b node that does not say so can slip through there. Few public nodes serve `txbt4`, so its website is the surer way.

This is not replay protection. If you had coins before the chains split, they may exist on both, and anyone can copy a payment from one to the other, however it was sent.

## Listening on Nostr

`sendtx listen` waits for transactions that others post on Nostr, for instance with `postTx` below, and sends them straight to the nodes. No node of your own is needed, and no key: it posts nothing itself. It needs Node.js 22 or newer.

```bash
sendtx listen tbtc5 txbt4 --relays wss://relay.example,ws://localhost:7777
```

- It sends only for the networks you name. Without `--relays` it listens where `postTx` posts
- `xbt` and `txbt4` have to be named in the event. One with only the magic is for `btc` or `tbtc4`
- For each network it takes at most 30 transactions a minute, at most 5 from one event, and tries four events at a time
- One that the nodes refuse takes 30 seconds, so of those it manages about 8 a minute. Anyone can post, and enough junk crowds others out
- "Not known to be sent" can also mean that the nodes had it already
- The nodes see your IP address, not that of whoever posted
- Choose relays that you trust: a bad one can fill its memory. To leave it running, use something that limits its memory and starts it again

## API

### sendtx(rawTx, network?, options?)

Broadcast a raw transaction.

- `rawTx` (string) - Raw transaction hex
- `network` (string) - Network identifier (default: `'tbtc4'`)
- `options` (object)
  - `p2p` (boolean) - Send straight to the network's nodes
  - `endpoint` (string) - Custom endpoint URL
  - `timeout` (number) - Request timeout in ms (default: 30000)
  - `onNodes` (function) - When sent straight to the nodes: told `{ txid, nodes, offered, asked, seen }`

Returns: `Promise<string>` - Transaction ID

If an endpoint does not answer, or does not let a web page read its answer, the error says that the transaction may have been sent. Check before paying again.

### findPeers({ magic, port, peers, avoid?, need?, nodes?, timeout? })

Finds nodes of any Bitcoin-like network, for uses other than sending. It starts from the hosts in `peers`, asks them for more, and returns those that answered. It throws if none did.

```javascript
import { getNetworks } from 'sendtx';
import { findPeers } from 'sendtx/peers';

const found = await findPeers(getNetworks().tbtc5);
for (const peer of found) {
  peer.on = (command, payload) => console.log(peer.ip, command, payload.length);
}
setTimeout(() => found.forEach((peer) => peer.close()), 60000);
```

- `avoid` (number) - Service bits: nodes that set one of them are left out
- `need` (number) - Service bits: nodes that do not set all of them are left out
- `nodes` (number) - How many are enough (default: 8)
- `timeout` (number) - Return what there is after this many ms (default: 10000)

Each node has `ip`, `gone` (true once it has hung up), `on`, `send(command, payload)` and `close()`. If your `on` throws, that node is dropped.

### postTx(rawTxs, network, { relays?, timeout? })

Posts a transaction on Nostr, for a listener to send. It works in a web page, also for networks without a website that lets pages in.

```javascript
import { postTx } from 'sendtx/nostr';

const relays = await postTx(rawTxHex, 'tbtc5'); // the relays that took it
```

**A relay taking it does not mean that it was sent.** Somebody has to be listening, and today that is only known for `tbtc5` and `txbt4`. Check that it arrived. If no relay answers, it may have been sent all the same: check before paying again.

In Node.js it needs version 22 or newer, and a web page has to be on https. One silent relay delays the answer until `timeout`.

- `rawTxs` (string or array) - Raw transaction hex. Several go in the order given, as one can spend from the one before it. Listeners take at most 5 at a time and drop the rest
- `relays` (array) - Where to post (default: the four that those listeners use)
- `timeout` (number) - How long a relay may take, in ms (default: 10000)

The format is the one proposed in [nostr-protocol/nips#476](https://github.com/nostr-protocol/nips/pull/476). `xbt` and `txbt4` have the same magic as `btc` and `tbtc4`. There it is left out for a `network` tag with our name, so that listeners that go by the magic do not send the transaction to the ordinary chain. One that ignores the magic still could, and anyone can do it on purpose.

### listen(networks, { relays?, log?, send? })

What `sendtx listen` does, from `sendtx/listen`. Returns a function that stops it.

- `networks` (string or array) - Network identifiers: only these are sent for
- `relays` (array) - Where to listen
- `log` (function) - Told what happens, one line at a time
- `send` (function) - To send in another way, such as through your own node: `(rawTx, network) => Promise<txid>`. It has to settle: one that never does holds one of the four places

### getNetworks()

Returns object with all supported network configurations.

### isSupported(network)

Check if a network is supported.

## License

AGPL-3.0-or-later
