// Minimal, allocation-light DNS wire format (RFC 1035 / 6891) toolkit.

export const TYPES = {
  A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, HINFO: 13, MX: 15, TXT: 16, AAAA: 28,
  SRV: 33, NAPTR: 35, DNAME: 39, OPT: 41, DS: 43, SSHFP: 44, RRSIG: 46, NSEC: 47,
  DNSKEY: 48, NSEC3: 50, TLSA: 52, SVCB: 64, HTTPS: 65, ANY: 255, CAA: 257,
};
export const TYPE_NAMES = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [v, k]));
export const RCODES = ['NOERROR', 'FORMERR', 'SERVFAIL', 'NXDOMAIN', 'NOTIMP', 'REFUSED'];

export const u16 = (b, o) => (b[o] << 8) | b[o + 1];
export const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
export function w16(b, o, v) { b[o] = (v >> 8) & 255; b[o + 1] = v & 255; }
export function w32(b, o, v) { b[o] = (v >>> 24) & 255; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255; }

export class DnsError extends Error {}

export function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function skipName(b, o) {
  while (o < b.length) {
    const l = b[o];
    if (l === 0) return o + 1;
    if ((l & 0xc0) === 0xc0) return o + 2;
    if (l & 0xc0) throw new DnsError('bad label');
    o += l + 1;
  }
  throw new DnsError('name overruns message');
}

export function readName(b, o) {
  let name = '';
  let end = -1;
  let jumps = 0;
  for (;;) {
    if (o >= b.length) throw new DnsError('name overruns message');
    const l = b[o];
    if (l === 0) { if (end < 0) end = o + 1; break; }
    if ((l & 0xc0) === 0xc0) {
      if (end < 0) end = o + 2;
      o = ((l & 0x3f) << 8) | b[o + 1];
      if (++jumps > 64) throw new DnsError('compression loop');
      continue;
    }
    if (o + 1 + l > b.length) throw new DnsError('label overruns message');
    let label = '';
    for (let i = o + 1; i <= o + l; i++) {
      const c = b[i];
      label += c === 0x2e || c === 0x5c ? '\\' + String.fromCharCode(c)
        : c > 0x20 && c < 0x7f ? String.fromCharCode(c) : '\\' + String(c).padStart(3, '0');
    }
    name += (name ? '.' : '') + label;
    o += l + 1;
  }
  return [name ? name + '.' : '.', end];
}

export function encodeName(name) {
  const labels = String(name).trim().replace(/\.$/, '').split('.').filter(Boolean);
  const parts = [];
  let total = 1;
  for (const lab of labels) {
    const bytes = new TextEncoder().encode(lab);
    if (bytes.length > 63) throw new DnsError('label too long');
    total += bytes.length + 1;
    parts.push(Uint8Array.of(bytes.length), bytes);
  }
  if (total > 255) throw new DnsError('name too long');
  parts.push(Uint8Array.of(0));
  return concat(parts);
}

/** Parse header, question and every RR position. Records are not copied. */
export function parseMessage(b) {
  if (!(b instanceof Uint8Array) || b.length < 12) throw new DnsError('message too short');
  const m = {
    id: u16(b, 0), flags: u16(b, 2),
    qd: u16(b, 4), an: u16(b, 6), ns: u16(b, 8), ar: u16(b, 10),
    questions: [], records: [], qEnd: 12,
  };
  let o = 12;
  for (let i = 0; i < m.qd; i++) {
    const start = o;
    const [name, e] = readName(b, o);
    if (e + 4 > b.length) throw new DnsError('truncated question');
    m.questions.push({ name, type: u16(b, e), cls: u16(b, e + 2), start, end: e + 4 });
    o = e + 4;
  }
  m.qEnd = o;
  const counts = [m.an, m.ns, m.ar];
  for (let s = 0; s < 3; s++) {
    for (let i = 0; i < counts[s]; i++) {
      const start = o;
      o = skipName(b, o);
      if (o + 10 > b.length) throw new DnsError('truncated record');
      const rdLen = u16(b, o + 8);
      const rdOff = o + 10;
      if (rdOff + rdLen > b.length) throw new DnsError('truncated rdata');
      m.records.push({
        section: s, start, type: u16(b, o), cls: u16(b, o + 2),
        ttl: u32(b, o + 4), ttlOff: o + 4, rdOff, rdLen, end: rdOff + rdLen,
      });
      o = rdOff + rdLen;
    }
  }
  return m;
}

export function findOpt(m) {
  const idx = m.records.findIndex((r) => r.section === 2 && r.type === TYPES.OPT);
  return { idx, rec: idx >= 0 ? m.records[idx] : null, last: idx < 0 || idx === m.records.length - 1 };
}

export function parseOpt(b, rec) {
  const options = [];
  let o = rec.rdOff;
  while (o + 4 <= rec.end) {
    const code = u16(b, o), len = u16(b, o + 2);
    if (o + 4 + len > rec.end) break;
    options.push({ code, data: b.slice(o + 4, o + 4 + len) });
    o += 4 + len;
  }
  return { udp: rec.cls, rawTtl: rec.ttl, do: !!(rec.ttl & 0x8000), options };
}

export function encodeOpt(udp, rawTtl, options) {
  let rd = 0;
  for (const op of options) rd += 4 + op.data.length;
  const out = new Uint8Array(11 + rd);
  out[0] = 0;
  w16(out, 1, TYPES.OPT);
  w16(out, 3, udp);
  w32(out, 5, rawTtl >>> 0);
  w16(out, 9, rd);
  let o = 11;
  for (const op of options) {
    w16(out, o, op.code); w16(out, o + 2, op.data.length);
    out.set(op.data, o + 4);
    o += 4 + op.data.length;
  }
  return out;
}

/**
 * Re-emit a message with its OPT record replaced (opt = bytes) or removed
 * (opt = null). Only call when the OPT record is last or absent, so no
 * compression pointer can reference shifted bytes.
 */
export function rebuildWithOpt(b, m, opt, id = m.id) {
  const parts = [b.subarray(0, m.qEnd)];
  let ar = 0;
  for (const r of m.records) {
    if (r.section === 2 && r.type === TYPES.OPT) continue;
    parts.push(b.subarray(r.start, r.end));
    if (r.section === 2) ar++;
  }
  if (opt) { parts.push(opt); ar++; }
  const out = concat(parts);
  w16(out, 0, id);
  w16(out, 10, ar);
  return out;
}

export function buildQuery(name, type, { rd = true, cd = false, dnssecOk = false, ecs = null } = {}) {
  const header = new Uint8Array(12);
  w16(header, 2, (rd ? 0x0100 : 0) | (cd ? 0x0010 : 0));
  w16(header, 4, 1);
  w16(header, 10, 1);
  const q = concat([encodeName(name), Uint8Array.of(type >> 8, type & 255, 0, 1)]);
  const options = ecs ? [{ code: 8, data: ecs }] : [];
  return concat([header, q, encodeOpt(1232, dnssecOk ? 0x8000 : 0, options)]);
}

export function parseType(t) {
  if (t === undefined || t === null || t === '') return TYPES.A;
  const s = String(t).trim().toUpperCase();
  if (/^\d+$/.test(s)) return Math.min(65535, Number(s));
  if (/^TYPE\d+$/.test(s)) return Math.min(65535, Number(s.slice(4)));
  if (s in TYPES) return TYPES[s];
  throw new DnsError(`unknown type ${t}`);
}

export function b64urlDecode(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b64urlEncode(b) {
  let bin = '';
  for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
