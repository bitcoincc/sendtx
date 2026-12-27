/**
 * sendtx - Broadcast raw transactions to Bitcoin, Litecoin, Vertcoin and testnets
 */

// Nothing is imported here, so that web pages can load it: see viaNodes

// The service bit that the BLAKE2b chains' nodes set. They are on the same networks as Bitcoin's and testnet4's
const NODE_BLAKE2B = 2 ** 28;

/**
 * Network configuration: a website that broadcasts, and what is needed to find the network's own nodes
 * (its message start, its usual port, names to start from, and service bits that its nodes set or do not set)
 */
const NETWORKS = {
  // Bitcoin mainnet
  btc: {
    name: 'Bitcoin Mainnet',
    endpoint: 'https://mempool.space/api/tx',
    method: 'POST',
    contentType: 'text/plain',
    magic: 'f9beb4d9',
    port: 8333,
    peers: ['seed.bitcoin.sprovoost.nl', 'seed.bitcoin.jonasschnelli.ch', 'seed.btc.petertodd.net', 'dnsseed.bluematt.me', 'dnsseed.emzy.de', 'seed.bitcoin.wiz.biz'],
    avoid: NODE_BLAKE2B,
  },
  // Bitcoin testnet3
  tbtc3: {
    name: 'Bitcoin Testnet3',
    endpoint: 'https://mempool.space/testnet/api/tx',
    method: 'POST',
    contentType: 'text/plain',
    magic: '0b110907',
    port: 18333,
    peers: ['testnet-seed.bitcoin.jonasschnelli.ch', 'seed.tbtc.petertodd.net', 'testnet-seed.bluematt.me', 'seed.testnet.achownodes.org'],
  },
  // Bitcoin testnet4
  tbtc4: {
    name: 'Bitcoin Testnet4',
    endpoint: 'https://mempool.space/testnet4/api/tx',
    method: 'POST',
    contentType: 'text/plain',
    magic: '1c163f28',
    port: 48333,
    peers: ['seed.testnet4.bitcoin.sprovoost.nl', 'seed.testnet4.wiz.biz'],
    avoid: NODE_BLAKE2B,
  },
  // The BLAKE2b chain that split from Bitcoin
  xbt: {
    name: 'Bitcoin BLAKE2b',
    endpoint: 'https://mempool.guide/api/tx',
    method: 'POST',
    contentType: 'text/plain',
    magic: 'f9beb4d9',
    port: 8333,
    peers: ['x10000009.dnsseed.bitcoin.dashjr-list-of-p2p-nodes.us', 'x10000009.seed.bitcoin.haf.ovh'],
    need: NODE_BLAKE2B,
  },
  // The BLAKE2b chain that split from testnet4
  txbt4: {
    name: 'Bitcoin BLAKE2b Testnet4',
    endpoint: 'https://mempool.guide/testnet4/api/tx',
    method: 'POST',
    contentType: 'text/plain',
    magic: '1c163f28',
    port: 48333,
    // the seed knows one node, so two others are named here
    peers: ['x10000009.seed.testnet-bitcoin.haf.ovh', '23.114.198.28', '207.81.196.105'],
    need: NODE_BLAKE2B,
  },
  // Bitcoin testnet5: no website takes its transactions, so they go straight to its nodes
  tbtc5: {
    name: 'Bitcoin Testnet5',
    method: 'POST', // for an endpoint of your own
    contentType: 'text/plain',
    magic: '46495645',
    port: 18353,
    peers: ['lapis.erisian.com.au', 'carmine.libbitcoin.net', 'wormer.libbitcoin.net'],
  },
  // Bitcoin signet
  signet: {
    name: 'Bitcoin Signet',
    endpoint: 'https://mempool.space/signet/api/tx',
    method: 'POST',
    contentType: 'text/plain',
    magic: '0a03cf40',
    port: 38333,
    peers: ['seed.signet.bitcoin.sprovoost.nl', 'seed.signet.achownodes.org'],
  },
  // Litecoin mainnet
  ltc: {
    name: 'Litecoin Mainnet',
    endpoint: 'https://litecoinspace.org/api/tx',
    method: 'POST',
    contentType: 'text/plain',
    magic: 'fbc0b6db',
    port: 9333,
    peers: ['seed-a.litecoin.loshan.co.uk', 'dnsseed.thrasher.io', 'dnsseed.litecointools.com', 'dnsseed.litecoinpool.org', 'dnsseed.koin-project.com'],
  },
  // Vertcoin (requires custom endpoint configuration)
  vtc: {
    name: 'Vertcoin',
    endpoint: null, // Must be configured via options
    method: 'POST',
    contentType: 'text/plain',
    magic: 'fabfb5da',
    port: 5889,
    peers: ['vtcseed.javerity.com', 'dnsseed.vertcoin.cc'],
    requiresConfig: true,
  },
};

/**
 * Broadcast a raw transaction to the specified network
 *
 * @param {string} rawTx - Raw transaction hex string
 * @param {string} network - Network identifier (btc, tbtc3, tbtc4, xbt, txbt4, tbtc5, signet, ltc, vtc)
 * @param {Object} options - Optional configuration
 * @param {boolean} options.p2p - Send straight to the network's nodes instead of a website
 * @param {string} options.endpoint - Custom endpoint URL (required for vtc)
 * @param {number} options.timeout - Request timeout in ms (default: 30000)
 * @param {Function} options.onNodes - Told { txid, nodes, offered, asked, seen } when it went straight to the nodes
 * @returns {Promise<string>} Transaction ID
 * @throws {Error} If broadcast fails
 */
export async function sendtx(rawTx, network = 'tbtc4', options = {}) {
  if (!isSupported(network)) {
    const supported = Object.keys(NETWORKS).join(', ');
    throw new Error(`Unknown network: ${network}. Supported: ${supported}`);
  }

  const config = NETWORKS[network];

  if (options.p2p || (config.endpoint === undefined && !options.endpoint)) return viaNodes(rawTx, config, options);

  const endpoint = options.endpoint || config.endpoint;

  if (!endpoint) {
    throw new Error(
      `Network "${network}" requires a custom endpoint. Pass { endpoint: "..." } in options, or { p2p: true } in Node.js.`
    );
  }

  const timeout = options.timeout || 30000;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  let answered = false;

  try {
    const response = await fetch(endpoint, {
      method: config.method,
      headers: {
        'Content-Type': config.contentType,
      },
      body: rawTx,
      signal: controller.signal,
    });

    const responseText = await response.text();
    answered = true;

    if (!response.ok) {
      throw new Error(
        `Broadcast failed (${response.status}): ${responseText}`
      );
    }

    // Response should be the txid
    const txid = responseText.trim();

    // Basic txid validation (64 hex chars)
    if (!/^[a-fA-F0-9]{64}$/.test(txid)) {
      throw new Error(`Unexpected response: ${responseText}`);
    }

    return txid;
  } catch (error) {
    if (answered) throw error;

    // Without an answer we cannot tell. A web page gets this too when the endpoint does not let it read the answer
    const why = error.name === 'AbortError' ? `Broadcast timed out after ${timeout}ms` : `No answer from ${endpoint} (${error.message})`;
    throw new Error(`${why}. It may have been sent: check before paying again`, { cause: error });
  } finally {
    clearTimeout(timeoutId);
  }
}

// It counts as sent only once a node we did not give it to has it
async function viaNodes(rawTx, config, options) {
  if (!globalThis.process?.versions?.node) throw new Error(`Only Node.js can send straight to the nodes of ${config.name}. In a web page, pass { endpoint: "..." } in options.`);
  const { sendToNodes } = await import('./p2p.js');
  const result = await sendToNodes(rawTx, { ...config, timeout: options.timeout || 30000 });
  options.onNodes?.(result);
  if (result.seen) return result.txid;
  const { txid, nodes, offered, asked } = result;
  if (!asked) throw new Error(`None of the ${offered} nodes offered ${txid} asked for it. They may have it already, refuse it, or have hung up`);
  if (nodes === 1) throw new Error(`One node asked for ${txid}, but no second node could be reached to confirm it`);
  throw new Error(`${asked} of ${offered} nodes asked for ${txid}, but no other node has announced it. They may have refused it`);
}

/**
 * Get list of supported networks
 * @returns {Object} Network configurations
 */
export function getNetworks() {
  return { ...NETWORKS };
}

/**
 * Check if a network is supported
 * @param {string} network - Network identifier
 * @returns {boolean}
 */
export function isSupported(network) {
  return Object.hasOwn(NETWORKS, network);
}

// Default export
export default sendtx;
