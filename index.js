/**
 * sendtx - Broadcast raw transactions to Bitcoin, Litecoin, Vertcoin and testnets
 */

/**
 * Network configuration with broadcast endpoints
 */
const NETWORKS = {
  // Bitcoin mainnet
  btc: {
    name: 'Bitcoin Mainnet',
    endpoint: 'https://mempool.space/api/tx',
    method: 'POST',
    contentType: 'text/plain',
  },
  // Bitcoin testnet3
  tbtc3: {
    name: 'Bitcoin Testnet3',
    endpoint: 'https://mempool.space/testnet/api/tx',
    method: 'POST',
    contentType: 'text/plain',
  },
  // Bitcoin testnet4
  tbtc4: {
    name: 'Bitcoin Testnet4',
    endpoint: 'https://mempool.space/testnet4/api/tx',
    method: 'POST',
    contentType: 'text/plain',
  },
  // Bitcoin signet
  signet: {
    name: 'Bitcoin Signet',
    endpoint: 'https://mempool.space/signet/api/tx',
    method: 'POST',
    contentType: 'text/plain',
  },
  // Litecoin mainnet
  ltc: {
    name: 'Litecoin Mainnet',
    endpoint: 'https://litecoinspace.org/api/tx',
    method: 'POST',
    contentType: 'text/plain',
  },
  // Vertcoin (requires custom endpoint configuration)
  vtc: {
    name: 'Vertcoin',
    endpoint: null, // Must be configured via options
    method: 'POST',
    contentType: 'text/plain',
    requiresConfig: true,
  },
};

/**
 * Broadcast a raw transaction to the specified network
 *
 * @param {string} rawTx - Raw transaction hex string
 * @param {string} network - Network identifier (btc, tbtc3, tbtc4, signet, ltc, vtc)
 * @param {Object} options - Optional configuration
 * @param {string} options.endpoint - Custom endpoint URL (required for vtc)
 * @param {number} options.timeout - Request timeout in ms (default: 30000)
 * @returns {Promise<string>} Transaction ID
 * @throws {Error} If broadcast fails
 */
export async function sendtx(rawTx, network = 'tbtc4', options = {}) {
  const config = NETWORKS[network];

  if (!config) {
    const supported = Object.keys(NETWORKS).join(', ');
    throw new Error(`Unknown network: ${network}. Supported: ${supported}`);
  }

  const endpoint = options.endpoint || config.endpoint;

  if (!endpoint) {
    throw new Error(
      `Network "${network}" requires a custom endpoint. Pass { endpoint: "..." } in options.`
    );
  }

  const timeout = options.timeout || 30000;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(endpoint, {
      method: config.method,
      headers: {
        'Content-Type': config.contentType,
      },
      body: rawTx,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const responseText = await response.text();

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
    clearTimeout(timeoutId);

    if (error.name === 'AbortError') {
      throw new Error(`Broadcast timed out after ${timeout}ms`);
    }

    throw error;
  }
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
  return network in NETWORKS;
}

// Default export
export default sendtx;
