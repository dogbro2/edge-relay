// node test/run.mjs          offline unit tests + live queries against the upstreams
// node test/run.mjs --offline only the offline part
import assert from 'node:assert/strict';
import { handleRequest } from '../src/core/handler.js';
import { buildQuery, parseMessage, findOpt, parseOpt, b64urlEncode, TYPES, u32 } from '../src/core/dns.js';
import { parseIP, toSubnet, formatIP, decodeEcs, parseSubnet } from '../src/core/ip.js';
import { prepareQuery, processResponse, state } from '../src/core/resolver.js';
import { getConfig } from '../src/core/config.js';

const offline = process.argv.includes('--offline');
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('  ✓', name); };

console.log('offline');
await t('IPv4 / IPv6 parsing', () => {
  assert.deepEqual([...parseIP('203.0.113.77').bytes], [203, 0, 113, 77]);
  assert.equal(parseIP('::ffff:1.2.3.4').family, 1);
  assert.equal(formatIP(2, parseIP('2001:db8::1').bytes), '2001:db8::1');
  assert.equal(parseIP('1.2.3.4:5353').family, 1);
  assert.equal(parseIP('2001:db8::1:2:3:4:5:6:7'), null);
  assert.equal(parseIP('bogus'), null);
});
await t('subnet truncation', () => {
  assert.deepEqual([...toSubnet(parseIP('203.0.113.77'), 24).addr], [203, 0, 113]);
  assert.deepEqual([...toSubnet(parseIP('203.0.113.77'), 20).addr], [203, 0, 112]);
  assert.equal(toSubnet(parseIP('2001:db8:abcd:12ff::1'), 56).addr.length, 7);
  assert.equal(parseSubnet('10.1.2.3/16').addr.length, 2);
});

const cfg = getConfig({});
await t('ECS injection into a query without OPT', () => {
  const q = buildQuery('Example.COM', TYPES.A);
  const m0 = parseMessage(q);
  // strip OPT to simulate a bare client query
  const bare = q.slice(0, m0.qEnd); bare[11] = 0;
  const p = prepareQuery(bare, cfg, '9.9.9.23');
  const m = parseMessage(p.upstream);
  assert.equal(m.id, 0);
  const o = parseOpt(p.upstream, findOpt(m).rec);
  const e = decodeEcs(o.options.find((x) => x.code === 8).data);
  assert.equal(e.prefix, 24);
  assert.deepEqual([...e.addr], [9, 9, 9]);
  assert.ok(p.injected && !p.clientHadOpt);
  assert.ok(p.key.startsWith('example.com.|1|1|'));
});
await t('private / documentation IPs are never sent as ECS', () => {
  for (const ip of ['10.1.2.3', '192.168.1.1', '100.64.0.1', '127.0.0.1', '203.0.113.9', 'fd00::1', 'fe80::1', '2001:db8::1']) {
    assert.equal(prepareQuery(buildQuery('a.test', 1), cfg, ip).ecs, null, ip);
  }
  assert.equal(prepareQuery(buildQuery('a.test', 28), cfg, '2a01:4f8:1:2:3::9').ecs.prefix, 56);
});
await t('client ECS respected', () => {
  const ecs = new Uint8Array([0, 1, 16, 0, 10, 9]);
  const p = prepareQuery(buildQuery('a.test', 1, { ecs }), cfg, '198.51.100.23');
  assert.ok(!p.injected);
  assert.equal(p.ecs.prefix, 16);
});
await t('ECS disabled', () => {
  const c = getConfig({ ECS_ENABLED: 'false' });
  const p = prepareQuery(buildQuery('a.test', 1), c, '198.51.100.23');
  assert.equal(p.ecs, null);
  getConfig({});
});

function fakeAnswer(ttl, rcode = 0, withSoa = false) {
  // header + question(a.test A) + 1 answer (or SOA in authority)
  const q = [1, 97, 4, 116, 101, 115, 116, 0, 0, 1, 0, 1];
  const h = [0, 0, 0x81, 0x80 | rcode, 0, 1, 0, withSoa ? 0 : 1, 0, withSoa ? 1 : 0, 0, 0];
  const t4 = [(ttl >>> 24) & 255, (ttl >>> 16) & 255, (ttl >>> 8) & 255, ttl & 255];
  const rr = withSoa
    ? [0xc0, 12, 0, 6, 0, 1, ...t4, 0, 24, 0xc0, 12, 0xc0, 12, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 30]
    : [0xc0, 12, 0, 1, 0, 1, ...t4, 0, 4, 1, 2, 3, 4];
  return new Uint8Array([...h, ...q, ...rr]);
}
await t('TTL clamped up to MIN_TTL and down to MAX_TTL', () => {
  const lo = processResponse(fakeAnswer(5), cfg);
  assert.equal(lo.ttl, 60);
  assert.equal(u32(lo.bytes, parseMessage(lo.bytes).records[0].ttlOff), 60);
  assert.equal(processResponse(fakeAnswer(9999999), cfg).ttl, 86400);
});
await t('negative TTL from SOA minimum, capped by NEGATIVE_TTL', () => {
  const r = processResponse(fakeAnswer(3600, 3, true), cfg);
  assert.equal(r.rcode, 3);
  assert.equal(r.ttl, 60); // min(3600, soa.minimum 30) -> raised to min(MIN_TTL, NEGATIVE_TTL)
  assert.equal(processResponse(fakeAnswer(3600, 3, true), getConfig({ NEGATIVE_TTL: '20' })).ttl, 20);
  getConfig({});
});
await t('SERVFAIL is not cached', () => {
  assert.equal(processResponse(fakeAnswer(300, 2, true), cfg).ttl, 0);
});

await t('disguise: nginx front page, secret console, JSON off', async () => {
  const env = { DISGUISE: 'nginx', UI_PATH: '/c-secret', JSON_PATH: 'off', DOH_PATH: '/q-x' };
  const html = { headers: { accept: 'text/html' } };
  const home = await handleRequest(new Request('https://x.test/', html), env);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Welcome to nginx!/);
  const miss = await handleRequest(new Request('https://x.test/resolve?name=a.com'), env);
  assert.equal(miss.status, 404);
  assert.match(await miss.text(), /<center>nginx<\/center>/);
  assert.equal((await handleRequest(new Request('https://x.test/health'), env)).status, 404);
  assert.equal((await handleRequest(new Request('https://x.test/q-x', html), env)).status, 404);
  const ui = await handleRequest(new Request('https://x.test/c-secret', html), env);
  assert.match(await ui.text(), /https:\/\/x\.test\/q-x/);
  assert.equal((await handleRequest(new Request('https://x.test/', html), { DISGUISE: '404' })).status, 404);
  assert.equal(getConfig({ DISGUISE: 'off' }).disguise, '');
});
await t('HTTP errors', async () => {
  const r1 = await handleRequest(new Request('https://x.test/dns-query'), {});
  assert.equal(r1.status, 400);
  const r2 = await handleRequest(new Request('https://x.test/dns-query', { method: 'POST', body: 'x', headers: { 'content-type': 'text/plain' } }), {});
  assert.equal(r2.status, 415);
  const r3 = await handleRequest(new Request('https://x.test/dns-query?dns=AAAA'), {});
  assert.equal(r3.status, 400);
  assert.equal((await handleRequest(new Request('https://x.test/nope'), {})).status, 404);
  const ui = await handleRequest(new Request('https://x.test/', { headers: { accept: 'text/html' } }), {});
  assert.equal(ui.status, 200);
  assert.match(await ui.text(), /https:\/\/x\.test\/dns-query/);
  const prof = await handleRequest(new Request('https://x.test/apple.mobileconfig'), {});
  assert.match(await prof.text(), /<string>HTTPS<\/string>/);
  assert.equal((await handleRequest(new Request('https://x.test/', { headers: { accept: 'text/html' } }), { UI_ENABLED: 'false' })).status, 404);
  getConfig({});
});

if (!offline) {
  console.log('live (upstream: dns.google, cloudflare-dns.com)');
  const env = {};
  const hdr = { 'cf-connecting-ip': '1.1.1.77' };
  await t('RFC 8484 GET, then L1 hit with aged TTL', async () => {
    const q = buildQuery('cloudflare.com', TYPES.A);
    q[0] = 0xab; q[1] = 0xcd;
    const url = 'https://x.test/dns-query?dns=' + b64urlEncode(q);
    const r = await handleRequest(new Request(url, { headers: hdr }), env);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/dns-message');
    assert.equal(r.headers.get('x-doh-cache'), 'MISS');
    assert.equal(r.headers.get('x-doh-ecs'), '1.1.1.0/24');
    const b = new Uint8Array(await r.arrayBuffer());
    const m = parseMessage(b);
    assert.equal(m.id, 0xabcd);
    assert.ok(m.an > 0);
    const r2 = await handleRequest(new Request(url, { headers: hdr }), env);
    assert.equal(r2.headers.get('x-doh-cache'), 'HIT-L1');
    assert.equal(parseMessage(new Uint8Array(await r2.arrayBuffer())).id, 0xabcd);
  });
  await t('RFC 8484 POST + request coalescing', async () => {
    const mk = () => new Request('https://x.test/dns-query', {
      method: 'POST', headers: { 'content-type': 'application/dns-message', ...hdr }, body: buildQuery('github.com', TYPES.AAAA),
    });
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => handleRequest(mk(), env)));
    const tags = rs.map((r) => r.headers.get('x-doh-cache'));
    assert.equal(tags.filter((x) => x === 'MISS').length, 1, tags.join());
    assert.ok(state.stats.coalesced >= 4);
  });
  await t('JSON API with ECS hint and NXDOMAIN', async () => {
    const r = await handleRequest(new Request('https://x.test/resolve?name=www.google.com&type=A&edns_client_subnet=1.0.0.0/24'), env);
    const j = await r.json();
    assert.equal(j.Status, 0);
    assert.ok(j.Answer.length);
    assert.match(j.edns_client_subnet, /^1\.0\.0\.0\/24/);
    const nx = await (await handleRequest(new Request('https://x.test/resolve?name=nonexistent-' + Date.now() + '.example&type=A'), env)).json();
    assert.equal(nx.Status, 3);
    assert.ok(nx.Authority[0].TTL <= 300);
  });
  await t('MX / TXT decode', async () => {
    const j = await (await handleRequest(new Request('https://x.test/resolve?name=gmail.com&type=MX'), env)).json();
    assert.match(j.Answer[0].data, /^\d+ .+\.$/);
    const tx = await (await handleRequest(new Request('https://x.test/resolve?name=google.com&type=TXT'), env)).json();
    assert.match(tx.Answer[0].data, /^"/);
  });
}
console.log(`\n${n} passed`);
