// Platform-neutral fetch handler: (Request, env, opts) -> Response.
// Adapters for Workers, Pages, Vercel, Netlify, Deno and Node live outside core/.

import { getConfig } from './config.js';
import { DnsError, b64urlDecode, buildQuery, parseType } from './dns.js';
import { clientIpFrom, parseSubnet, encodeEcs, subnetString } from './ip.js';
import { resolve, rateLimited, state } from './resolver.js';
import { toJson } from './json.js';
import { renderUI, renderMobileconfig } from './ui.js';
import { disguise } from './disguise.js';

export const VERSION = '1.0.0';
const MAX_MSG = 65535;

class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

function cors(cfg, h = new Headers()) {
  if (cfg.cors) {
    h.set('access-control-allow-origin', cfg.cors);
    h.set('access-control-allow-methods', 'GET, POST, OPTIONS');
    h.set('access-control-allow-headers', 'content-type, accept');
    h.set('access-control-expose-headers', 'x-doh-cache, x-doh-ecs');
    h.set('access-control-max-age', '86400');
  }
  return h;
}

function cacheHeaders(cfg, h, ttl, cacheable) {
  if (!cacheable || ttl <= 0) { h.set('cache-control', 'no-store'); return; }
  if (cfg.cdnCache) {
    h.set('cache-control', `public, max-age=${ttl}, s-maxage=${ttl}`);
    h.set('cdn-cache-control', `max-age=${ttl}`);
  } else {
    h.set('cache-control', `private, max-age=${ttl}`);
  }
}

function text(cfg, status, body, type = 'text/plain; charset=utf-8') {
  const h = cors(cfg);
  h.set('content-type', type);
  h.set('cache-control', 'no-store');
  return new Response(body, { status, headers: h });
}

async function readBody(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_MSG) throw new HttpError(413, 'payload too large');
  const b = new Uint8Array(await request.arrayBuffer());
  if (b.length > MAX_MSG) throw new HttpError(413, 'payload too large');
  return b;
}

async function wire(request, url, cfg, ctx) {
  let query;
  if (request.method === 'POST') {
    const ct = (request.headers.get('content-type') || '').toLowerCase();
    if (!ct.startsWith('application/dns-message')) throw new HttpError(415, 'content-type must be application/dns-message');
    query = await readBody(request);
  } else {
    const d = url.searchParams.get('dns');
    if (d.length > 87382) throw new HttpError(414, 'dns parameter too long');
    try { query = b64urlDecode(d); } catch { throw new HttpError(400, 'invalid base64url in dns parameter'); }
  }
  const r = await resolve(query, cfg, ctx);
  const h = cors(cfg);
  h.set('content-type', 'application/dns-message');
  h.set('x-doh-cache', r.cache);
  if (r.ecs) h.set('x-doh-ecs', subnetString(r.ecs));
  cacheHeaders(cfg, h, r.ttl, request.method === 'GET');
  return new Response(r.bytes, { status: 200, headers: h });
}

async function json(request, url, cfg, ctx) {
  const sp = url.searchParams;
  const name = sp.get('name');
  if (!name) throw new HttpError(400, 'missing name parameter');
  const type = parseType(sp.get('type'));
  const flag = (k) => /^(1|true)$/i.test(sp.get(k) || '');
  const ecsParam = sp.get('edns_client_subnet') ?? sp.get('ecs');
  let ecs = null;
  if (ecsParam) {
    const s = parseSubnet(ecsParam);
    if (!s) throw new HttpError(400, 'invalid edns_client_subnet');
    ecs = encodeEcs(s);
  }
  const query = buildQuery(name, type, { cd: flag('cd'), dnssecOk: flag('do'), ecs });
  const t0 = Date.now();
  const r = await resolve(query, cfg, ctx);
  const body = toJson(r.bytes);
  if (r.ecs && !body.edns_client_subnet) body.edns_client_subnet = subnetString(r.ecs);
  const h = cors(cfg);
  h.set('content-type', 'application/dns-json; charset=utf-8');
  h.set('x-doh-cache', r.cache);
  h.set('server-timing', `resolve;dur=${Date.now() - t0}`);
  cacheHeaders(cfg, h, r.ttl, true);
  return new Response(JSON.stringify(body), { status: 200, headers: h });
}

function wantsHtml(request) {
  return (request.headers.get('accept') || '').includes('text/html');
}

/**
 * @param {Request} request
 * @param {Record<string,string>} env
 * @param {{ waitUntil?: (p: Promise<any>) => void, clientIp?: string }} [opts]
 */
export async function handleRequest(request, env = {}, opts = {}) {
  const cfg = getConfig(env);
  const url = new URL(request.url);
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
  const clientIp = opts.clientIp || clientIpFrom(request.headers);
  const ctx = { clientIp, waitUntil: opts.waitUntil };

  try {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(cfg) });

    const isDoh = path === cfg.dohPath;
    const isJson = cfg.jsonPath && path === cfg.jsonPath;
    if (isDoh || isJson) {
      if (rateLimited(cfg, clientIp)) return text(cfg, 429, 'rate limited');
      if (request.method === 'POST' && isDoh) return await wire(request, url, cfg, ctx);
      if (request.method === 'GET' || request.method === 'HEAD') {
        if (isDoh && url.searchParams.has('dns')) return await wire(request, url, cfg, ctx);
        if (url.searchParams.has('name')) return await json(request, url, cfg, ctx);
        if (cfg.disguise) return disguise(request, cfg.disguise, path);
        if (isDoh && cfg.uiEnabled && wantsHtml(request)) return renderUI(request, cfg, state, VERSION);
        throw new HttpError(400, 'expected ?dns= (RFC 8484) or ?name= (JSON)');
      }
      throw new HttpError(405, 'method not allowed');
    }

    // With a disguise on, the console is only served from a non-root UI_PATH.
    const uiOn = cfg.uiEnabled && cfg.uiPath && !(cfg.disguise && cfg.uiPath === '/');
    if (uiOn) {
      if (path === cfg.uiPath && request.method === 'GET') return renderUI(request, cfg, state, VERSION);
      const base = cfg.uiPath === '/' ? '' : cfg.uiPath;
      if (path === base + '/apple.mobileconfig') return renderMobileconfig(request, cfg);
      if (path === base + '/stats') {
        return text(cfg, 200, JSON.stringify({ version: VERSION, l1Entries: state.l1.size, ...state.stats }), 'application/json');
      }
    }
    if (cfg.disguise) return await disguise(request, cfg.disguise, path);
    if (path === '/health') return text(cfg, 200, JSON.stringify({ ok: true, version: VERSION }), 'application/json');
    if (path === '/robots.txt') return text(cfg, 200, 'User-agent: *\nDisallow: /\n');
    return text(cfg, 404, 'not found');
  } catch (e) {
    if (e instanceof HttpError) return text(cfg, e.status, e.message);
    if (e instanceof DnsError) return text(cfg, 400, 'bad DNS message: ' + e.message);
    return text(cfg, 502, 'upstream failure: ' + (e?.message || String(e)));
  }
}
