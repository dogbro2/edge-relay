// Web console: endpoint, client setup guides, live query tester, cache stats.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function originOf(request) {
  const u = new URL(request.url);
  const proto = request.headers.get('x-forwarded-proto');
  if (proto && proto !== u.protocol.replace(':', '')) u.protocol = proto + ':';
  return u.origin;
}

export function renderUI(request, cfg, state, version) {
  const origin = originOf(request);
  const endpoint = origin + cfg.dohPath;
  const base = cfg.uiPath === '/' ? '' : cfg.uiPath;
  const data = {
    endpoint,
    jsonUrl: cfg.jsonPath ? origin + cfg.jsonPath : endpoint,
    statsUrl: origin + base + '/stats',
    profileUrl: origin + base + '/apple.mobileconfig',
  };
  const facts = [
    ['上游', cfg.upstreams.map((u) => new URL(u).host).join(' → ') + (cfg.strategy === 'race' ? '（競速）' : '（故障轉移）')],
    ['ECS', cfg.ecsEnabled ? `開啟，IPv4 /${cfg.ecsV4}，IPv6 /${cfg.ecsV6}` : '關閉'],
    ['TTL', `${cfg.minTtl}s – ${cfg.maxTtl}s，否定快取上限 ${cfg.negativeTtl}s`],
    ['快取', `L1 記憶體 ${cfg.l1Enabled ? '開（' + cfg.l1Max + ' 筆）' : '關'}，L2 Cache API ${cfg.l2Enabled ? '開' : '關'}`],
    ['限流', cfg.rateLimit ? `${cfg.rateLimit} 次/分鐘/IP` : '關閉'],
  ];
  const html = PAGE
    .replace('__VERSION__', () => esc(version))
    .replace(/__ENDPOINT__/g, () => esc(endpoint))
    .replace('__FACTS__', () => facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join(''))
    .replace('__DATA__', () => JSON.stringify(data).replace(/</g, '\\u003c'));
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
    },
  });
}

export function renderMobileconfig(request, cfg) {
  const origin = originOf(request);
  const host = new URL(origin).hostname;
  const uuid = () => crypto.randomUUID().toUpperCase();
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>DNSSettings</key>
      <dict>
        <key>DNSProtocol</key><string>HTTPS</string>
        <key>ServerURL</key><string>${esc(origin + cfg.dohPath)}</string>
      </dict>
      <key>PayloadDisplayName</key><string>Edge DoH (${esc(host)})</string>
      <key>PayloadIdentifier</key><string>com.apple.dnsSettings.managed.${uuid()}</string>
      <key>PayloadType</key><string>com.apple.dnsSettings.managed</string>
      <key>PayloadUUID</key><string>${uuid()}</string>
      <key>PayloadVersion</key><integer>1</integer>
    </dict>
  </array>
  <key>PayloadDisplayName</key><string>Edge DoH (${esc(host)})</string>
  <key>PayloadIdentifier</key><string>edge-doh.${esc(host)}</string>
  <key>PayloadRemovalDisallowed</key><false/>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadUUID</key><string>${uuid()}</string>
  <key>PayloadVersion</key><integer>1</integer>
</dict>
</plist>`;
  return new Response(plist, {
    headers: {
      'content-type': 'application/x-apple-aspen-config; charset=utf-8',
      'content-disposition': `attachment; filename="edge-doh-${host}.mobileconfig"`,
      'cache-control': 'no-store',
    },
  });
}

const PAGE = String.raw`<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Edge DoH</title>
<style>
:root{--bg:#0b0f14;--card:#121821;--line:#1f2a37;--fg:#e6edf3;--mute:#8b98a5;--acc:#f6821f;--ok:#3fb950;--bad:#f85149}
*{box-sizing:border-box}body{margin:0;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang TC","Noto Sans TC",sans-serif;background:var(--bg);color:var(--fg)}
.wrap{max-width:880px;margin:0 auto;padding:40px 20px 80px}
h1{font-size:28px;margin:0 0 4px}h1 span{color:var(--acc)}h2{font-size:17px;margin:0 0 14px}
.sub{color:var(--mute);margin:0 0 28px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:22px;margin-bottom:18px}
.ep{display:flex;gap:10px;flex-wrap:wrap}.ep code{flex:1;min-width:260px;background:#0b0f14;border:1px solid var(--line);border-radius:10px;padding:12px 14px;font:14px ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all}
button,select,input{font:inherit;color:inherit;background:#0b0f14;border:1px solid var(--line);border-radius:10px;padding:10px 14px}
button{background:var(--acc);border-color:var(--acc);color:#111;font-weight:600;cursor:pointer}button.ghost{background:transparent;color:var(--fg);border-color:var(--line)}
dl{display:grid;grid-template-columns:90px 1fr;gap:6px 14px;margin:0}dt{color:var(--mute)}dd{margin:0}
.tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}.tabs button{background:transparent;color:var(--mute);border-color:var(--line);font-weight:500;padding:6px 12px}.tabs button.on{color:var(--fg);border-color:var(--acc)}
.guide{display:none;color:#c9d1d9}.guide.on{display:block}.guide ol{margin:0;padding-left:20px}
.q{display:flex;gap:8px;flex-wrap:wrap}.q input{flex:1;min-width:200px}
table{width:100%;border-collapse:collapse;margin-top:14px;font-size:14px}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--mute);font-weight:500}td.d{font-family:ui-monospace,Menlo,monospace;word-break:break-all}
.meta{color:var(--mute);font-size:13px;margin-top:10px}.pill{display:inline-block;padding:1px 8px;border-radius:99px;border:1px solid var(--line);margin-right:6px}
.ok{color:var(--ok)}.bad{color:var(--bad)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px}.stat{background:#0b0f14;border:1px solid var(--line);border-radius:10px;padding:10px 12px}.stat b{display:block;font-size:20px}.stat span{color:var(--mute);font-size:12px}
footer{color:var(--mute);font-size:13px;text-align:center;margin-top:30px}
</style>
</head>
<body><div class="wrap">
<h1>Edge <span>DoH</span></h1>
<p class="sub">私有 DNS over HTTPS 邊緣解析器 · ECS · TTL 管理 · 雙層快取 · v__VERSION__</p>

<div class="card">
  <h2>DoH 位址</h2>
  <div class="ep"><code id="ep">__ENDPOINT__</code><button id="copy">複製</button></div>
</div>

<div class="card">
  <h2>用戶端設定</h2>
  <div class="tabs" id="tabs">
    <button data-t="chrome" class="on">Chrome / Edge</button><button data-t="firefox">Firefox</button>
    <button data-t="apple">iOS / macOS</button><button data-t="win">Windows 11</button><button data-t="android">Android</button>
  </div>
  <div class="guide on" data-g="chrome"><ol>
    <li>Chrome：設定 → 隱私權和安全性 → 安全性 → 使用安全 DNS；Edge：設定 → 隱私權、搜尋與服務 → 使用安全 DNS。</li>
    <li>選「自訂」（或「選擇服務提供者 → 自訂」），貼上上方位址即可。</li></ol></div>
  <div class="guide" data-g="firefox"><ol>
    <li>設定 → 隱私權與安全性 → 啟用 DNS over HTTPS → 選「最大保護」。</li>
    <li>提供者選「自訂」，貼上上方位址。</li></ol></div>
  <div class="guide" data-g="apple"><ol>
    <li>用 Safari 開啟 <a id="prof" href="#" style="color:var(--acc)">描述檔</a> 並下載。</li>
    <li>iOS：設定 → 已下載描述檔 → 安裝；macOS：系統設定 → 隱私權與安全性 → 描述檔。</li></ol></div>
  <div class="guide" data-g="win"><ol>
    <li>系統管理員 PowerShell：<code>Add-DnsClientDohServerAddress -ServerAddress &lt;IP&gt; -DohTemplate __ENDPOINT__ -AutoUpgrade $true</code></li>
    <li>Windows 需要一個固定 IP 對應範本；更簡單的做法是直接在瀏覽器設定，或用 Clash / sing-box / AdGuard 等指定此 DoH。</li></ol></div>
  <div class="guide" data-g="android"><ol>
    <li>系統「私人 DNS」只支援 DoT，不支援 DoH。</li>
    <li>在 Chrome / Firefox 內依上方步驟設定，或使用 Intra、RethinkDNS 等 App 填入此位址。</li></ol></div>
</div>

<div class="card">
  <h2>即時查詢</h2>
  <form class="q" id="qf">
    <input id="qn" placeholder="example.com" value="cloudflare.com" autocomplete="off" spellcheck="false">
    <select id="qt"><option>A</option><option>AAAA</option><option>CNAME</option><option>MX</option><option>TXT</option><option>NS</option><option>SOA</option><option>HTTPS</option><option>CAA</option><option>SRV</option></select>
    <input id="qe" placeholder="ECS（選填，如 1.2.3.0/24）" style="max-width:220px">
    <button>查詢</button>
  </form>
  <div id="out"></div>
</div>

<div class="card">
  <h2>本節點狀態 <button class="ghost" id="rs" style="float:right;padding:4px 10px;font-size:13px">重新整理</button></h2>
  <dl>__FACTS__</dl>
  <div class="stats" id="st" style="margin-top:16px"></div>
  <p class="meta">統計為當前 isolate 的記憶體計數，不同邊緣節點各自獨立。</p>
</div>

<footer>RFC 8484 · RFC 7871 · 部署於 Cloudflare Workers / Pages · Vercel · Netlify</footer>
</div>
<script>
var D = __DATA__;
var $ = function (s) { return document.querySelector(s); };
$('#prof').href = D.profileUrl;
$('#copy').onclick = function () {
  navigator.clipboard.writeText(D.endpoint).then(function () { $('#copy').textContent = '已複製'; setTimeout(function () { $('#copy').textContent = '複製'; }, 1500); });
};
document.querySelectorAll('#tabs button').forEach(function (b) {
  b.onclick = function () {
    document.querySelectorAll('#tabs button').forEach(function (x) { x.classList.toggle('on', x === b); });
    document.querySelectorAll('.guide').forEach(function (g) { g.classList.toggle('on', g.dataset.g === b.dataset.t); });
  };
});
var RC = ['NOERROR','FORMERR','SERVFAIL','NXDOMAIN','NOTIMP','REFUSED'];
var TN = {1:'A',2:'NS',5:'CNAME',6:'SOA',12:'PTR',15:'MX',16:'TXT',28:'AAAA',33:'SRV',39:'DNAME',46:'RRSIG',64:'SVCB',65:'HTTPS',257:'CAA'};
function h(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
$('#qf').onsubmit = function (ev) {
  ev.preventDefault();
  var u = D.jsonUrl + '?name=' + encodeURIComponent($('#qn').value.trim()) + '&type=' + $('#qt').value;
  if ($('#qe').value.trim()) u += '&edns_client_subnet=' + encodeURIComponent($('#qe').value.trim());
  var t0 = performance.now();
  $('#out').innerHTML = '<p class="meta">查詢中…</p>';
  fetch(u, { headers: { accept: 'application/dns-json' } }).then(function (r) {
    var cache = r.headers.get('x-doh-cache') || '-';
    return r.text().then(function (t) { return { ok: r.ok, t: t, cache: cache }; });
  }).then(function (x) {
    var ms = Math.round(performance.now() - t0);
    if (!x.ok) { $('#out').innerHTML = '<p class="bad">' + h(x.t) + '</p>'; return; }
    var j = JSON.parse(x.t), rows = (j.Answer || []).concat(j.Authority || []);
    var s = '<table><tr><th>名稱</th><th>類型</th><th>TTL</th><th>資料</th></tr>';
    rows.forEach(function (a) { s += '<tr><td>' + h(a.name) + '</td><td>' + (TN[a.type] || a.type) + '</td><td>' + a.TTL + '</td><td class="d">' + h(a.data) + '</td></tr>'; });
    if (!rows.length) s += '<tr><td colspan="4" class="meta">無紀錄</td></tr>';
    s += '</table><p class="meta"><span class="pill ' + (j.Status === 0 ? 'ok' : 'bad') + '">' + (RC[j.Status] || j.Status) + '</span>'
      + '<span class="pill">' + h(x.cache) + '</span><span class="pill">' + ms + ' ms</span>'
      + (j.AD ? '<span class="pill ok">DNSSEC AD</span>' : '')
      + (j.edns_client_subnet ? '<span class="pill">ECS ' + h(j.edns_client_subnet) + '</span>' : '') + '</p>';
    $('#out').innerHTML = s;
    loadStats();
  }).catch(function (e) { $('#out').innerHTML = '<p class="bad">' + h(e.message) + '</p>'; });
};
function loadStats() {
  fetch(D.statsUrl).then(function (r) { return r.json(); }).then(function (s) {
    var hits = s.l1Hits + s.l2Hits + s.coalesced, total = hits + s.misses;
    var items = [['請求', s.requests], ['L1 命中', s.l1Hits], ['L2 命中', s.l2Hits], ['合併請求', s.coalesced], ['上游查詢', s.misses], ['命中率', total ? Math.round(hits * 100 / total) + '%' : '-'], ['L1 條目', s.l1Entries], ['上游錯誤', s.upstreamErrors]];
    $('#st').innerHTML = items.map(function (i) { return '<div class="stat"><b>' + i[1] + '</b><span>' + i[0] + '</span></div>'; }).join('');
  }).catch(function () {});
}
$('#rs').onclick = loadStats;
loadStats();
</script>
</body></html>`;
