// Runtime configuration. Every key has a hard-coded fallback; set a variable
// (wrangler.jsonc "vars", the Cloudflare dashboard, Vercel / Netlify env) only
// when you want to override the default.

export const DEFAULTS = Object.freeze({
  DOH_PATH: '/dns-query',          // RFC 8484 endpoint (use a secret path for a private resolver)
  JSON_PATH: '/resolve',           // JSON API (application/dns-json), "" to disable
  UI_PATH: '/',                    // web console path, "" to disable
  UI_ENABLED: 'true',
  UPSTREAM_DOH: 'https://dns.google/dns-query,https://cloudflare-dns.com/dns-query',
  UPSTREAM_STRATEGY: 'failover',   // failover | race
  UPSTREAM_TIMEOUT_MS: '2500',
  ECS_ENABLED: 'true',
  ECS_IPV4_PREFIX: '24',
  ECS_IPV6_PREFIX: '56',
  ECS_RESPECT_CLIENT: 'true',      // keep an ECS option the client already sent
  ECS_FALLBACK_IP: '',             // used when the client IP is unknown
  MIN_TTL: '60',
  MAX_TTL: '86400',
  NEGATIVE_TTL: '300',             // cap for NXDOMAIN / NODATA caching
  CACHE_L1_ENABLED: 'true',        // per-isolate in-memory LRU
  CACHE_L1_MAX_ENTRIES: '5000',
  CACHE_L2_ENABLED: 'true',        // Cache API (Cloudflare colo cache) when the runtime has one
  CDN_CACHE: 'false',              // add s-maxage / CDN-Cache-Control to GET answers
  RATE_LIMIT_RPM: '0',             // per client IP per minute per isolate, 0 = off
  CORS_ORIGIN: '*',
  DISGUISE: '',                    // decoy for every other path: "" off | nginx | 404 | https://site-to-mirror
});

const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v).trim());

function int(v, def, lo, hi) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(hi, Math.max(lo, n));
}

function normPath(p) {
  p = String(p || '').trim();
  if (!p || /^(off|false|none|disabled?)$/i.test(p)) return '';
  if (!p.startsWith('/')) p = '/' + p;
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p;
}

let lastEnv;
let lastCfg;

export function getConfig(env = {}) {
  if (env === lastEnv && lastCfg) return lastCfg;
  const g = (k) => {
    const v = env?.[k];
    return v === undefined || v === null ? DEFAULTS[k] : String(v).trim();
  };
  const minTtl = int(g('MIN_TTL'), 60, 0, 604800);
  const cfg = {
    dohPath: normPath(g('DOH_PATH')) || '/dns-query',
    jsonPath: normPath(g('JSON_PATH')),
    uiPath: normPath(g('UI_PATH')),
    uiEnabled: truthy(g('UI_ENABLED')),
    upstreams: g('UPSTREAM_DOH').split(/[\s,]+/).filter((u) => /^https:\/\//i.test(u)),
    strategy: /^race$/i.test(g('UPSTREAM_STRATEGY')) ? 'race' : 'failover',
    timeout: int(g('UPSTREAM_TIMEOUT_MS'), 2500, 200, 30000),
    ecsEnabled: truthy(g('ECS_ENABLED')),
    ecsV4: int(g('ECS_IPV4_PREFIX'), 24, 0, 32),
    ecsV6: int(g('ECS_IPV6_PREFIX'), 56, 0, 128),
    ecsRespectClient: truthy(g('ECS_RESPECT_CLIENT')),
    ecsFallbackIp: g('ECS_FALLBACK_IP'),
    minTtl,
    maxTtl: Math.max(minTtl, int(g('MAX_TTL'), 86400, 0, 604800)),
    negativeTtl: int(g('NEGATIVE_TTL'), 300, 0, 86400),
    l1Enabled: truthy(g('CACHE_L1_ENABLED')),
    l1Max: int(g('CACHE_L1_MAX_ENTRIES'), 5000, 1, 1000000),
    l2Enabled: truthy(g('CACHE_L2_ENABLED')),
    cdnCache: truthy(g('CDN_CACHE')),
    rateLimit: int(g('RATE_LIMIT_RPM'), 0, 0, 1000000),
    cors: g('CORS_ORIGIN'),
    disguise: /^(off|false|none|0)$/i.test(g('DISGUISE')) ? '' : g('DISGUISE'),
  };
  if (!cfg.upstreams.length) cfg.upstreams = DEFAULTS.UPSTREAM_DOH.split(',');
  lastEnv = env;
  lastCfg = cfg;
  return cfg;
}
