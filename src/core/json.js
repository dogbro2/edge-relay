// Wire answer -> Google / Cloudflare style JSON (application/dns-json).

import { TYPES, TYPE_NAMES, parseMessage, findOpt, parseOpt, readName, u16, u32 } from './dns.js';
import { formatIP, decodeEcs, subnetString } from './ip.js';

function charStrings(b, o, end) {
  const out = [];
  while (o < end) {
    const l = b[o];
    out.push(new TextDecoder().decode(b.subarray(o + 1, Math.min(end, o + 1 + l))));
    o += l + 1;
  }
  return out;
}

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

function rdata(b, r) {
  const o = r.rdOff, end = r.end;
  try {
    switch (r.type) {
      case TYPES.A: return formatIP(1, b.subarray(o, end));
      case TYPES.AAAA: return formatIP(2, b.subarray(o, end));
      case TYPES.CNAME: case TYPES.NS: case TYPES.PTR: case TYPES.DNAME: return readName(b, o)[0];
      case TYPES.MX: return `${u16(b, o)} ${readName(b, o + 2)[0]}`;
      case TYPES.TXT: return charStrings(b, o, end).map((s) => JSON.stringify(s)).join(' ');
      case TYPES.SRV: return `${u16(b, o)} ${u16(b, o + 2)} ${u16(b, o + 4)} ${readName(b, o + 6)[0]}`;
      case TYPES.SOA: {
        const [mname, e1] = readName(b, o);
        const [rname, e2] = readName(b, e1);
        return [mname, rname, u32(b, e2), u32(b, e2 + 4), u32(b, e2 + 8), u32(b, e2 + 12), u32(b, e2 + 16)].join(' ');
      }
      case TYPES.CAA: {
        const tl = b[o + 1];
        const tag = new TextDecoder().decode(b.subarray(o + 2, o + 2 + tl));
        return `${b[o]} ${tag} ${JSON.stringify(new TextDecoder().decode(b.subarray(o + 2 + tl, end)))}`;
      }
      default: return `\\# ${r.rdLen} ${hex(b.subarray(o, end))}`;
    }
  } catch {
    return `\\# ${r.rdLen} ${hex(b.subarray(o, end))}`;
  }
}

export function toJson(b) {
  const m = parseMessage(b);
  const f = m.flags;
  const out = {
    Status: f & 0xf,
    TC: !!(f & 0x0200), RD: !!(f & 0x0100), RA: !!(f & 0x0080),
    AD: !!(f & 0x0020), CD: !!(f & 0x0010),
    Question: m.questions.map((q) => ({ name: q.name, type: q.type })),
  };
  const sections = [[], [], []];
  for (const r of m.records) {
    if (r.type === TYPES.OPT) continue;
    sections[r.section].push({ name: readName(b, r.start)[0], type: r.type, TTL: r.ttl, data: rdata(b, r) });
  }
  if (sections[0].length) out.Answer = sections[0];
  if (sections[1].length) out.Authority = sections[1];
  if (sections[2].length) out.Additional = sections[2];
  const opt = findOpt(m);
  if (opt.rec) {
    const ecs = parseOpt(b, opt.rec).options.find((x) => x.code === 8);
    if (ecs) { const e = decodeEcs(ecs.data); if (e) out.edns_client_subnet = `${subnetString(e)} (scope ${e.scope})`; }
  }
  return out;
}

export { TYPE_NAMES };
