#!/usr/bin/env node

import sendtx, { getNetworks } from './index.js';

const all = process.argv.slice(2), p2p = all.includes('--p2p');
const args = all.filter((a) => a !== '--p2p');

// Help text
if (args.includes('--help') || args.includes('-h') || args.length === 0) {
  const networks = Object.keys(getNetworks()).join(', ');
  console.log(`
sendtx - Broadcast raw transactions to Bitcoin, Litecoin, Vertcoin and testnets

Usage:
  sendtx <raw_tx_hex> [network]

Arguments:
  raw_tx_hex    Raw transaction in hexadecimal format
  network       Network to broadcast to (default: tbtc4)

Supported networks:
  ${networks}

Examples:
  sendtx 0200000001... tbtc4     # Broadcast to Bitcoin testnet4
  sendtx 0200000001... tbtc5     # Send to Bitcoin testnet5, straight to its nodes
  sendtx 0200000001... btc       # Broadcast to Bitcoin mainnet
  sendtx 0200000001... ltc       # Broadcast to Litecoin mainnet

Options:
  --p2p           Send straight to the network's nodes (tbtc3, tbtc5, signet, ltc, vtc)
  -h, --help      Show this help message
  -v, --version   Show version number
  --networks      List all supported networks
`);
  process.exit(0);
}

// Version
if (args.includes('--version') || args.includes('-v')) {
  const pkg = await import('./package.json', { with: { type: 'json' } });
  console.log(pkg.default.version);
  process.exit(0);
}

// List networks
if (args.includes('--networks')) {
  const networks = getNetworks();
  console.log('Supported networks:\n');
  for (const [id, config] of Object.entries(networks)) {
    const status = config.requiresConfig ? '(requires config)' : '';
    console.log(`  ${id.padEnd(10)} ${config.name} ${status}`);
  }
  process.exit(0);
}

// Main execution
const rawTx = args[0];
const network = args[1] || 'tbtc4';

if (!rawTx) {
  console.error('Error: Raw transaction hex is required');
  process.exit(1);
}

// Basic hex validation
if (!/^[a-fA-F0-9]+$/.test(rawTx)) {
  console.error('Error: Invalid transaction hex');
  process.exit(1);
}

try {
  const txid = await sendtx(rawTx, network, {
    p2p,
    onNodes: ({ offered, asked, seen }) => { if (seen) console.error(`${asked} of ${offered} nodes asked for it, and another node has it now`); },
  });
  console.log(txid);
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exit(1);
}
