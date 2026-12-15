// Query pipeline: ECS injection -> L1 -> in-flight coalescing -> L2 -> upstream,
// with TTL clamping and age-adjusted TTLs on cache hits.

import {
  TYPES, DnsError, parseMessage, findOpt, parseOpt, encodeOpt, rebuildWithOpt, u16, u32, w16, w32,
} from './dns.js';
import { parseIP, isPublicIP, toSubnet, encodeEcs, decodeEcs, subnetKey } from './ip.js';

export const state = {
  l1: new Map(),
  inflight: new Map(),
  rate: new Map(),
  stats: { startedAt: Date.now(), requests: 0, l1Hits: 0, l2Hits: 0, coalesced: 0, misses: 0, upstreamErrors: 0 },
};

// ---------- L1: per-isolate LRU ----------
function l1Get(key) {
  const e = state.l1.get(key);
  if (!e) return null;
  if (e.expires <= Date.now()) { state.l1.delete(key); return null; }
  state.l1.delete(key);
  state.l1.set(key, e);
  return e;
}
function l1Set(key, e, max) {
  state.l1.delete(key);
  state.l1.set(key, e);
  while (state.l1.size > max) state.l1.delete(state.l1.keys().next().value);
}

// ---------- L2: Cache API (Cloudflare colo cache) ----------
let l2Cache;
async function getL2() {
  if (l2Cache !== undefined) return l2Cache;
  try {
    const c = globalThis.caches;
    l2Cache = c ? (c.default || (await c.open('edge-doh'))) : null;
  } catch {
    l2Cache = null;
  }
  return l2Cache;
}
const l2Url = (key) => 'https://edge-doh.cache/q/' + encodeURIComponent(key);

async function l2Get(key) {
  const c = await getL2();
  if (!c) return null;
  try {
    const r = await c.match(l2Url(key));
    if (!r) return null;
    const storedAt = Number(r.headers.get('x-stored-at'));
    const ttl = Number(r.headers.get('x-ttl'));
    if (!storedAt || !ttl || Date.now() >= storedAt + ttl * 1000) return null;
    const bytes = new Uint8Array(await r.arrayBuffer());
    return makeEntry(bytes, ttl, storedAt);
  } catch {
    return null;
  }
}
async function l2Put(key, e) {
  const c = await getL2();
  if (!c) return;
  try {
    await c.put(l2Url(key), new Response(e.bytes, {
      headers: {
        'content-type': 'application/dns-message',
        'cache-control': `public, max-age=${e.ttl}`,
        'x-stored-at': String(e.storedAt),
        'x-ttl': String(e.ttl),
      },
    }));
  } catch { /* cache is best effort */ }
}

function makeEntry(bytes, ttl, storedAt = Date.now()) {
  const m = parseMessage(bytes);
  const offsets = [];
  for (const r of m.records) if (r.type !== TYPES.OPT) offsets.push(r.ttlOff);
  return { bytes, ttl, storedAt, expires: storedAt + ttl * 1000, offsets, qEnd: m.qEnd };
}

/** Clone a cached answer for a client: its ID, its question spelling, aged TTLs. */
function materialize(e, id, question) {
  const b = e.bytes.slice();
  w16(b, 0, id);
  const age = Math.floor((Date.now() - e.storedAt) / 1000);
  if (age > 0) for (const off of e.offsets) { const t = u32(b, off); w32(b, off, t > age ? t - age : 0); }
  if (question && question.length === e.qEnd - 12 && sameCaseless(b, 12, question)) b.set(question, 12);
  return { bytes: b, ttl: Math.max(0, e.ttl - age) };
}
function sameCaseless(b, o, q) {
  for (let i = 0; i < q.length; i++) if ((b[o + i] | 0x20) !== (q[i] | 0x20)) return false;
  return true;
}

// ---------- request side ----------
export function prepareQuery(query, cfg, clientIp) {
  const m = parseMessage(query);
  if (m.flags & 0x8000) throw new DnsError('not a query');
  if (m.qd !== 1) throw new DnsError('exactly one question is required');
  const q = m.questions[0];
  const opt = findOpt(m);
  const o = opt.rec ? parseOpt(query, opt.rec) : null;
  const clientEcsOpt = o?.options.find((x) => x.code === 8);

  let ecs = null;
  let injected = false;
  let upstream;

  if (clientEcsOpt && (cfg.ecsRespectClient || !opt.last)) {
    ecs = decodeEcs(clientEcsOpt.data);
  } else if (cfg.ecsEnabled && opt.last) {
    let ip = parseIP(clientIp);
    if (!isPublicIP(ip)) ip = parseIP(cfg.ecsFallbackIp);
    if (isPublicIP(ip)) { ecs = toSubnet(ip, ip.family === 1 ? cfg.ecsV4 : cfg.ecsV6); injected = true; }
  }

  if (opt.last && (injected || clientEcsOpt && !ecs)) {
    const options = (o?.options || []).filter((x) => x.code !== 8 && x.code !== 12);
    if (injected) options.push({ code: 8, data: encodeEcs(ecs) });
    upstream = rebuildWithOpt(query, m, encodeOpt(o ? o.udp : 1232, o ? o.rawTtl : 0, options), 0);
  } else {
    upstream = query.slice();
    w16(upstream, 0, 0);
  }

  const key = [
    q.name.toLowerCase(), q.type, q.cls,
    o?.do ? 1 : 0, m.flags & 0x0010 ? 1 : 0, m.flags & 0x0100 ? 1 : 0,
    o ? 1 : 0, subnetKey(ecs),
  ].join('|');

  const plain = query.slice();
  w16(plain, 0, 0);

  return {
    id: m.id, key, upstream, plain, ecs, injected, clientHadOpt: !!o,
    question: query.slice(12, m.qEnd), qname: q.name, qtype: q.type,
  };
}

// ---------- response side ----------
export function processResponse(resp, cfg, { stripOpt = false, stripEcs = false } = {}) {
  let b = resp.slice();
  let m = parseMessage(b);
  if (!(m.flags & 0x8000)) throw new DnsError('upstream returned a query');
  const opt = findOpt(m);
  if (opt.rec && opt.last && (stripOpt || stripEcs)) {
    if (stripOpt) {
      b = rebuildWithOpt(b, m, null);
    } else {
      const o = parseOpt(b, opt.rec);
      if (o.options.some((x) => x.code === 8)) {
        b = rebuildWithOpt(b, m, encodeOpt(o.udp, o.rawTtl, o.options.filter((x) => x.code !== 8)));
      }
    }
    m = parseMessage(b);
  }

  const rcode = m.flags & 0x000f;
  const truncated = !!(m.flags & 0x0200);
  const negative = rcode === 3 || (rcode === 0 && m.an === 0);

  let negTtl = cfg.negativeTtl;
  const soa = m.records.find((r) => r.section === 1 && r.type === TYPES.SOA);
  if (negative && soa && soa.rdLen >= 22) negTtl = Math.min(soa.ttl, u32(b, soa.end - 4));
  negTtl = Math.min(cfg.negativeTtl, Math.max(Math.min(cfg.minTtl, cfg.negativeTtl), negTtl));

  let minAnswer = Infinity;
  for (const r of m.records) {
    if (r.type === TYPES.OPT) continue;
    const t = negative && r === soa ? negTtl : Math.min(cfg.maxTtl, Math.max(cfg.minTtl, r.ttl));
    w32(b, r.ttlOff, t);
    if (r.section === 0 && t < minAnswer) minAnswer = t;
  }

  let ttl = 0;
  if (!truncated) {
    if (rcode === 0 && m.an > 0) ttl = minAnswer;
    else if (negative) ttl = negTtl;
  }
  return { bytes: b, ttl, rcode };
}

// ---------- upstream ----------
async function fetchOne(url, body, timeout) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/dns-message', accept: 'application/dns-message' },
      body,
      signal: ac.signal,
    });
    if (!r.ok) throw new Error(`${new URL(url).host} HTTP ${r.status}`);
    const out = new Uint8Array(await r.arrayBuffer());
    if (out.length < 12) throw new Error(`${new URL(url).host} short answer`);
    return out;
  } finally {
    clearTimeout(timer);
  }
}

async function queryUpstream(cfg, body) {
  const urls = cfg.upstreams;
  if (cfg.strategy === 'race' && urls.length > 1) {
    return Promise.any(urls.map(async (u) => {
      const r = await fetchOne(u, body, cfg.timeout);
      const rc = u16(r, 2) & 0xf;
      if (rc === 2 || rc === 5) throw new Error('rcode ' + rc);
      return r;
    })).catch(() => fetchOne(urls[0], body, cfg.timeout));
  }
  let lastErr, lastServfail;
  for (const u of urls) {
    try {
      const r = await fetchOne(u, body, cfg.timeout);
      const rc = u16(r, 2) & 0xf;
      if (rc === 2 || rc === 5) { lastServfail = r; continue; } // SERVFAIL / REFUSED: try the next one
      return r;
    } catch (e) {
      lastErr = e;
      state.stats.upstreamErrors++;
    }
  }
  if (lastServfail) return lastServfail;
  throw lastErr || new Error('no upstream');
}

// ---------- rate limit ----------
export function rateLimited(cfg, ip) {
  if (!cfg.rateLimit || !ip) return false;
  const win = Math.floor(Date.now() / 60000);
  if (state.rate.size > 50000) state.rate.clear();
  const r = state.rate.get(ip);
  if (!r || r.win !== win) { state.rate.set(ip, { win, n: 1 }); return false; }
  return ++r.n > cfg.rateLimit;
}

// ---------- main entry ----------
export async function resolve(query, cfg, { clientIp = '', waitUntil } = {}) {
  state.stats.requests++;
  const p = prepareQuery(query, cfg, clientIp);

  if (cfg.l1Enabled) {
    const e = l1Get(p.key);
    if (e) { state.stats.l1Hits++; return { ...materialize(e, p.id, p.question), cache: 'HIT-L1', ecs: p.ecs }; }
  }

  let flight = state.inflight.get(p.key);
  let status = 'MISS';
  if (flight) {
    state.stats.coalesced++;
    status = 'COALESCED';
  } else {
    flight = (async () => {
      if (cfg.l2Enabled) {
        const e = await l2Get(p.key);
        if (e) { state.stats.l2Hits++; e.l2 = true; return e; }
      }
      state.stats.misses++;
      let raw = await queryUpstream(cfg, p.upstream);
      // Some upstreams reject a subnet (FORMERR / REFUSED): retry once without ECS.
      if (p.injected && [1, 5].includes(u16(raw, 2) & 0xf)) raw = await queryUpstream(cfg, p.plain);
      const r = processResponse(raw, cfg, {
        stripOpt: !p.clientHadOpt,
        stripEcs: p.injected,
      });
      const e = makeEntry(r.bytes, r.ttl);
      if (r.ttl > 0 && cfg.l2Enabled) {
        const job = l2Put(p.key, e);
        if (waitUntil) waitUntil(job);
      }
      return e;
    })();
    state.inflight.set(p.key, flight);
    flight.finally(() => state.inflight.delete(p.key)).catch(() => {});
  }

  const e = await flight;
  if (e.l2 && status === 'MISS') status = 'HIT-L2';
  if (cfg.l1Enabled && e.ttl > 0) l1Set(p.key, e, cfg.l1Max);
  return { ...materialize(e, p.id, p.question), cache: status, ecs: p.ecs };
}
