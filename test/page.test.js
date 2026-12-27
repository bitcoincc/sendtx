// send.html in a headless browser, with pretend websites and relays. Skipped where there is no Chrome or Chromium;
// CHROME=/path/to/chrome picks one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { txidOf } from '../p2p.js';

const CHROME = process.env.CHROME ?? (process.env.PATH ?? '').split(':').flatMap((d) => ['google-chrome', 'chromium', 'chromium-browser', 'brave-browser'].map((n) => `${d}/${n}`)).find(existsSync);
const PLAIN = `0200000001${'11'.repeat(32)}0000000000ffffffff01e8030000000000001976a914${'00'.repeat(20)}88ac00000000`;
const SEGWIT = `02000000000101${'22'.repeat(32)}0000000000ffffffff01e80300000000000016${'0014'}${'00'.repeat(20)}02${'03aabbcc'}fd0001${'dd'.repeat(256)}00000000`;

// runs in the browser: each case opens the page in a frame, replaces what leaves it, and presses the button
async function drive(cases) {
  const out = [];
  for (const { query = '', site, relays = true, change = {}, press = true } of cases) {
    const frame = document.createElement('iframe'), left = [];
    frame.src = `/send.html${query}`; document.body.append(frame);
    await new Promise((r) => { frame.onload = r; });
    const w = frame.contentWindow, $ = (id) => w.document.getElementById(id), nets = $('form').elements.network, said = () => $('said').textContent + $('id').textContent;
    w.fetch = async (url, { body }) => { left.push([String(url), body]); if (!site) throw new TypeError('blocked'); return new w.Response(site[1], { status: site[0] }); };
    w.WebSocket = class {
      constructor(url) { this.url = url; setTimeout(() => this.onopen()); }
      send(s) { const e = JSON.parse(s)[1]; left.push([this.url, e.tags]); this.onmessage({ data: JSON.stringify(['OK', e.id, relays, '']) }); }
      close() {}
    };
    const before = { network: nets.value, tx: $('tx').value, how: $('how').textContent, button: $('send').textContent, said: said(), left: left.length };
    for (const [id, value] of Object.entries(change)) if (id === 'tx') { $(id).value = value; $(id).dispatchEvent(new w.Event('input')); } else [...nets].find((x) => x.value === value).click();
    if (press) { $('send').click(); while ($('send').disabled) await new Promise((r) => setTimeout(r, 10)); }
    out.push({ before, left, said: said(), look: $('result').className, link: $('see').hidden ? null : $('link').href, shown: !$('result').firstChild.hidden });
    frame.remove();
  }
  await fetch('/out', { method: 'POST', body: JSON.stringify(out) });
}

async function browse(cases) {
  const profile = mkdtempSync(join(tmpdir(), 'sendtx-'));
  let child, timer, server;
  try {
    return await new Promise((resolve, reject) => {
      server = http.createServer((q, s) => {
        const path = new URL(q.url, 'http://x').pathname;
        if (path === '/out') { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { s.end(); resolve(JSON.parse(b)); }); return; }
        if (path === '/') { s.setHeader('Content-Type', 'text/html'); s.end(`<body><script>(${drive})(${JSON.stringify(cases)}).catch((e) => fetch('/out', { method: 'POST', body: JSON.stringify(String(e)) }))</script>`); return; }
        if (!['/send.html', '/index.js', '/nostr.js', '/inter.woff2'].includes(path)) { s.statusCode = 404; s.end(); return; }
        s.setHeader('Content-Type', path.endsWith('.js') ? 'text/javascript' : 'text/html'); s.end(readFileSync(new URL(`..${path}`, import.meta.url)));
      });
      server.listen(0, '127.0.0.1', () => {
        child = spawn(CHROME, ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
        child.on('error', reject); timer = setTimeout(() => reject(new Error('the browser did not finish')), 30000);
      });
    });
  } finally {
    clearTimeout(timer);
    if (child?.pid && child.exitCode === null) { const gone = new Promise((r) => child.on('exit', r)); child.kill(); await gone; }
    server.closeAllConnections?.(); server.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

test('send.html', { skip: !CHROME && 'no browser' }, async (t) => {
  const q = (network, tx = PLAIN) => `?network=${network}&tx=${tx}`, id = 'ab'.repeat(32);
  const cases = {
    waits: { query: q('btc'), press: false }, site: { query: q('btc'), site: [200, id] }, xbt: { query: q('xbt'), site: [200, id] }, refused: { query: q('tbtc4'), site: [400, 'bad-txns'] }, lost: { query: q('signet') },
    nostr: { query: q('tbtc5', SEGWIT) }, blake: { query: q('txbt4') }, unheard: { query: q('vtc') }, norelay: { query: q('tbtc5'), relays: false },
    none: { query: `?tx=${PLAIN}` }, unknown: { query: q('nope') }, mark: { query: '?network=%3Cb%3E&tx=%3Cb%3E', press: false },
    short: { query: q('btc', PLAIN.slice(0, -2)) }, long: { query: q('btc', `${SEGWIT}00`) }, words: { query: q('btc', 'abandon ability') }, empty: { query: '?network=btc' },
    pasted: { site: [200, id], change: { network: 'ltc', tx: ` ${PLAIN.slice(0, 50).toUpperCase()}\n${PLAIN.slice(50)}\n` } },
  };
  const list = await browse(Object.values(cases));
  assert.ok(Array.isArray(list), String(list));
  const r = Object.fromEntries(Object.keys(cases).map((k, i) => [k, list[i]]));

  await t.test('a link fills in the form and sends nothing', () => {
    assert.deepEqual([r.waits.before.network, r.waits.before.tx, r.waits.left], ['btc', PLAIN, []]);
    assert.equal(r.waits.before.button, 'Send on Bitcoin Mainnet'); assert.equal(r.waits.before.how, 'Goes to mempool.space.');
    assert.ok(list.every((x) => x.before.left === 0));
    assert.deepEqual([r.waits.shown, r.mark.shown], [false, true]);
    assert.match(r.mark.said, /does not know the network "<b>"/);
  });
  await t.test('through a website', () => {
    assert.deepEqual(r.site.left, [['https://mempool.space/api/tx', PLAIN]]); assert.equal(r.site.said, `Sent to Bitcoin Mainnet. Its id:${id}`); assert.equal(r.site.look, 'good');
    assert.deepEqual(r.xbt.left, [['https://mempool.guide/api/tx', PLAIN]]);
    assert.deepEqual(r.pasted.left, [['https://litecoinspace.org/api/tx', PLAIN]]);
    assert.equal(r.refused.look, 'bad'); assert.match(r.refused.said, /400.*bad-txns/);
    assert.equal(r.lost.look, 'bad'); assert.match(r.lost.said, /It may have been sent: check before paying again/);
  });
  await t.test('over Nostr', () => {
    assert.equal(r.nostr.left.length, 4); assert.deepEqual(r.nostr.left[0][1], [['magic', '46495645'], ['transactions', SEGWIT]]);
    assert.match(r.nostr.said, /^Posted: 4 of 4 relays took it\. It should be sent/); assert.ok(r.nostr.said.endsWith(txidOf(SEGWIT))); assert.equal(r.nostr.look, 'good'); assert.equal(r.unheard.look, 'warn');
    assert.equal(r.unheard.left.length, 4); assert.deepEqual(r.unheard.left[0][1][0], ['magic', 'fabfb5da']);
    assert.deepEqual(r.blake.left[0][1][0], ['network', 'txbt4']); assert.equal(r.blake.look, 'good'); assert.match(r.blake.said, /It should be sent within a minute/);
    assert.match(r.unheard.before.how, /Nobody is known to be listening/); assert.match(r.unheard.said, /does not mean it was sent/); assert.ok(r.unheard.said.endsWith(txidOf(PLAIN)));
    assert.equal(r.norelay.look, 'bad'); assert.match(r.norelay.said, /It may have been sent/);
  });
  await t.test('a link to look at it, once there is something to see', () => {
    assert.equal(r.site.link, `https://mempool.space/tx/${id}`); assert.equal(r.xbt.link, `https://mempool.guide/tx/${id}`); assert.equal(r.pasted.link, `https://litecoinspace.org/tx/${id}`);
    assert.equal(r.nostr.link, `https://testnet5.info/testnet5/tx/${txidOf(SEGWIT)}`); assert.equal(r.blake.link, `https://mempool.guide/testnet4/tx/${txidOf(PLAIN)}`);
    for (const k of ['waits', 'refused', 'lost', 'norelay', 'unheard', 'none', 'short']) assert.equal(r[k].link, null);
  });
  await t.test('mistakes send nothing', () => {
    for (const k of ['none', 'unknown']) { assert.deepEqual([r[k].before.network, r[k].left], ['', []]); assert.match(r[k].said, /Choose a network first/); }
    for (const k of ['short', 'long', 'words', 'empty']) { assert.deepEqual(r[k].left, []); assert.match(r[k].said, /not a whole transaction in hex\. Nothing was sent/); }
  });
});
