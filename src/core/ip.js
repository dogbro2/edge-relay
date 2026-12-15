// IP parsing and EDNS0 Client Subnet (RFC 7871) helpers.

export function parseIP(s) {
  if (!s) return null;
  s = String(s).trim();
  if (s.startsWith('[')) s = s.slice(1, s.indexOf(']') > 0 ? s.indexOf(']') : undefined);
  const z = s.indexOf('%');
  if (z >= 0) s = s.slice(0, z);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) {
    const p = s.split('.').map(Number);
    if (p.some((n) => n > 255)) return null;
    return { family: 1, bytes: Uint8Array.from(p) };
  }
  const withPort = s.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (withPort) return parseIP(withPort[1]);
  if (!s.includes(':')) return null;

  let tail4 = null;
  const lc = s.lastIndexOf(':');
  if (s.slice(lc + 1).includes('.')) {
    const v4 = parseIP(s.slice(lc + 1));
    if (!v4 || v4.family !== 1) return null;
    tail4 = v4.bytes;
    s = s.slice(0, lc + 1) + '0:0';
  }
  const dbl = s.split('::');
  if (dbl.length > 2) return null;
  const head = dbl[0] ? dbl[0].split(':') : [];
  const tail = dbl.length === 2 && dbl[1] ? dbl[1].split(':') : [];
  let groups = head;
  if (dbl.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 0) return null;
    groups = [...head, ...Array(fill).fill('0'), ...tail];
  }
  if (groups.length !== 8) return null;
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-f]{1,4}$/i.test(groups[i])) return null;
    const n = parseInt(groups[i], 16);
    bytes[i * 2] = n >> 8;
    bytes[i * 2 + 1] = n & 255;
  }
  if (tail4) bytes.set(tail4, 12);
  if (bytes.subarray(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return { family: 1, bytes: bytes.slice(12) };
  }
  return { family: 2, bytes };
}

export function formatIP(family, bytes) {
  if (family === 1) {
    const b = [0, 0, 0, 0];
    for (let i = 0; i < 4 && i < bytes.length; i++) b[i] = bytes[i];
    return b.join('.');
  }
  const full = new Uint8Array(16);
  full.set(bytes.subarray(0, 16));
  const g = [];
  for (let i = 0; i < 8; i++) g.push(((full[i * 2] << 8) | full[i * 2 + 1]).toString(16));
  // compress the longest zero run
  let best = -1, bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (g[i] !== '0') { i++; continue; }
    let j = i;
    while (j < 8 && g[j] === '0') j++;
    if (j - i > bestLen && j - i > 1) { best = i; bestLen = j - i; }
    i = j;
  }
  if (best < 0) return g.join(':');
  return g.slice(0, best).join(':') + '::' + g.slice(best + bestLen).join(':');
}

/**
 * True for globally routable unicast addresses. Private, loopback, link-local,
 * CGNAT, documentation and ULA ranges are never sent as ECS (resolvers such as
 * Google answer REFUSED for them).
 */
export function isPublicIP(ip) {
  if (!ip) return false;
  const b = ip.bytes;
  if (ip.family === 1) {
    const [a, c] = [b[0], b[1]];
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && c >= 64 && c <= 127) || (a === 169 && c === 254) ||
      (a === 172 && c >= 16 && c <= 31) || (a === 192 && c === 168) ||
      (a === 192 && c === 0 && (b[2] === 0 || b[2] === 2)) || (a === 198 && (c === 18 || c === 19)) ||
      (a === 198 && c === 51 && b[2] === 100) || (a === 203 && c === 0 && b[2] === 113));
  }
  if ((b[0] & 0xe0) !== 0x20) return false;                 // only 2000::/3 is global unicast
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false; // 2001:db8::/32
  return true;
}

/** Truncate an address to a client subnet. */
export function toSubnet(ip, prefix) {
  const max = ip.family === 1 ? 32 : 128;
  prefix = Math.min(prefix, max);
  const len = Math.ceil(prefix / 8);
  const addr = ip.bytes.slice(0, len);
  if (prefix % 8 && len) addr[len - 1] &= (0xff << (8 - (prefix % 8))) & 0xff;
  return { family: ip.family, prefix, scope: 0, addr };
}

/** Parse "1.2.3.0/24" or "2001:db8::/56". */
export function parseSubnet(s) {
  if (!s) return null;
  const [a, p] = String(s).split('/');
  const ip = parseIP(a);
  if (!ip) return null;
  const max = ip.family === 1 ? 32 : 128;
  const prefix = p === undefined ? max : Number.parseInt(p, 10);
  if (!Number.isFinite(prefix) || prefix < 0 || prefix > max) return null;
  return toSubnet(ip, prefix);
}

export function encodeEcs({ family, prefix, scope = 0, addr }) {
  const out = new Uint8Array(4 + addr.length);
  out[0] = 0; out[1] = family; out[2] = prefix; out[3] = scope;
  out.set(addr, 4);
  return out;
}

export function decodeEcs(data) {
  if (!data || data.length < 4) return null;
  const family = (data[0] << 8) | data[1];
  return { family, prefix: data[2], scope: data[3], addr: data.slice(4) };
}

export function subnetKey(e) {
  if (!e) return '-';
  let h = '';
  for (const b of e.addr) h += b.toString(16).padStart(2, '0');
  return `${e.family}/${e.prefix}/${h}`;
}

export function subnetString(e) {
  if (!e) return null;
  return `${formatIP(e.family, e.addr)}/${e.prefix}`;
}

const IP_HEADERS = [
  'cf-connecting-ip',
  'x-nf-client-connection-ip',
  'true-client-ip',
  'x-real-ip',
  'x-vercel-forwarded-for',
  'x-forwarded-for',
];

export function clientIpFrom(headers) {
  for (const h of IP_HEADERS) {
    const v = headers.get(h);
    if (v) {
      const first = v.split(',')[0].trim();
      if (parseIP(first)) return first;
    }
  }
  return '';
}
