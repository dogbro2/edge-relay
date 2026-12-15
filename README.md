# Edge DoH

為 Cloudflare Workers 與 Pages 打造的高性能 DNS over HTTPS（RFC 8484）邊緣代理，同時支援 Vercel、Netlify、Deno 與 Node。零依賴，同一份核心程式碼跑在所有平台上。

- **私有 DoH 解析器**：自訂端點後綴（`DOH_PATH`），可選限流
- **TTL 管理**：`MIN_TTL` / `MAX_TTL` 夾緊，NXDOMAIN / NODATA 依 SOA 計算否定快取並以 `NEGATIVE_TTL` 封頂；快取命中時 TTL 按經過時間遞減
- **EDNS0 Client Subnet（RFC 7871）**：依用戶端 IP 自動注入 /24（IPv4）或 /56（IPv6）子網，讓 CDN 回應就近節點；私有、保留、文件用位址一律不送；上游拒絕 ECS 時自動不帶 ECS 重試；回應中移除注入的 ECS，不洩漏給用戶端
- **雙層快取 + 流量控制**：L1 為 isolate 內記憶體 LRU，L2 為 Cloudflare Cache API（同機房所有 isolate 共用）；相同查詢的併發請求合併成一次上游查詢；SERVFAIL / REFUSED / 截斷回應不快取
- **上游策略**：`failover`（依序，SERVFAIL / REFUSED / 逾時自動換下一個）或 `race`（同時查詢取最快）
- **相容性**：RFC 8484 GET（`?dns=`）與 POST、JSON API（`/resolve?name=&type=`，Google / Cloudflare 格式）、CORS、保留 DNS 0x20 大小寫
- **網頁控制台**：顯示 DoH 位址、各平台設定教學、即時查詢工具、快取命中統計，並提供 iOS / macOS 描述檔下載

## 直接使用

部署完成後，DoH 位址就是 **部署網域 + `DOH_PATH`**：

```
https://<你的網域>/dns-query
```

- **Chrome / Edge**：設定 → 隱私權和安全性 → 安全性 → 使用安全 DNS → 自訂，貼上位址
- **Firefox**：設定 → 隱私權與安全性 → DNS over HTTPS → 最大保護 → 自訂
- **iOS / macOS**：用 Safari 開啟 `https://<你的網域>/apple.mobileconfig` 安裝描述檔
- **Android**：系統「私人 DNS」只支援 DoT；請在 Chrome / Firefox 內設定，或用 Intra、RethinkDNS
- **命令列**：`curl --doh-url https://<你的網域>/dns-query https://example.com`

> 私有使用時，把 `DOH_PATH` 改成難以猜測的後綴（例如 `/q-7f3a9c2e`），並把 `UI_PATH` 改成另一個秘密路徑或設 `UI_ENABLED=false`，因為控制台會顯示完整位址。再設 `DISGUISE=nginx`（或填一個網站網址做鏡像）、`JSON_PATH=off`，首頁和其他路徑看起來就像普通網站。路徑變數填 `off` 等同空字串（有些平台不收空值）。

## 選擇平台

| 平台 | 入口 | L2 快取 | ECS 用戶端 IP | 說明 |
| --- | --- | --- | --- | --- |
| Cloudflare Workers | `src/worker.js` + `wrangler.jsonc` | ✅（需自訂網域） | `cf-connecting-ip` | 推薦，延遲最低 |
| Cloudflare Pages | `pages/` | ✅（需自訂網域） | `cf-connecting-ip` | 可用 Git 自動部署 |
| Vercel | `api/doh.js` + `vercel.json` | —（用 `CDN_CACHE`） | `x-real-ip` | Edge Runtime |
| Netlify | `netlify/edge-functions/doh.js` | —（用 `CDN_CACHE`） | `context.ip` | Deno Edge |
| Deno Deploy | `deno.js` | 視平台而定 | `remoteAddr` | |
| Node / VPS | `dev/node-server.js` | — | socket / `x-forwarded-for` | 本機測試或自架 |

> Cloudflare 的 Cache API 在 `*.workers.dev` 上不生效（官方限制），綁定自訂網域後 L2 才會啟用；L1、合併請求在所有平台都有效。

### Cloudflare Workers

```bash
git clone https://github.com/dogbro2/edge-relay.git && cd edge-relay
npm install
npx wrangler login
npx wrangler deploy          # 部署到 edge-doh.<子網域>.workers.dev
```

綁定自訂網域：取消 `wrangler.jsonc` 中 `routes` 那一行的註解並改成你的網域，或在儀表板 Workers → edge-doh → 設定 → 網域與路由新增。

### Cloudflare Pages

**命令列：**

```bash
npm install
cd pages
npx wrangler pages deploy    # 首次會建立 edge-doh 專案
```

**Git 自動部署：** 儀表板 → Workers 和 Pages → 建立 → Pages → 連結 Git 存放庫，設定：

- 根目錄：`pages`
- 建置命令：留空
- 建置輸出目錄：`public`

變數在 `pages/wrangler.jsonc` 的 `vars`，或在 Pages 專案 → 設定 → 變數和祕密中設定。

### Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/dogbro2/edge-relay)

```bash
npx vercel deploy --prod
```

或在 Vercel 匯入此存放庫，Framework 選 Other，其餘留空。變數在 Project → Settings → Environment Variables 設定（重新部署後生效）。建議設定 `CDN_CACHE=true` 讓 Vercel CDN 快取 GET 回應（見下方說明）。

### Netlify

[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/dogbro2/edge-relay)

```bash
npx netlify deploy --prod
```

或在 Netlify 匯入此存放庫（`netlify.toml` 已設定好）。Edge Functions 只讀得到 UI / CLI 設定的環境變數（Site configuration → Environment variables），`netlify.toml` 的 `[build.environment]` 對它無效。

### Deno / Node

```bash
deno run --allow-net --allow-env deno.js
node dev/node-server.js       # PORT=8787
```

## 環境變數

全部都有內建預設值，只有要覆蓋時才需要設定。Cloudflare 上可寫在 `wrangler.jsonc` 的 `vars`，或在儀表板設定（儀表板的值在下次 `wrangler deploy` 時會被 `vars` 覆蓋，擇一管理即可）。

| 變數 | 預設 | 說明 |
| --- | --- | --- |
| `DOH_PATH` | `/dns-query` | DoH 端點路徑（即「後綴」） |
| `JSON_PATH` | `/resolve` | JSON API 路徑，`""` 關閉（`DOH_PATH?name=` 仍可用） |
| `UI_PATH` | `/` | 控制台路徑，`""` 關閉；`/apple.mobileconfig`、`/stats` 掛在其下 |
| `UI_ENABLED` | `true` | 關閉網頁控制台、描述檔與統計 |
| `DISGUISE` | `""` | 首頁偽裝：`nginx`（nginx 歡迎頁，其他路徑 nginx 404）、`404`（全部 404）、`https://網站`（反向代理該網站）；開啟後 `UI_PATH=/` 失效，控制台只在非根目錄的 `UI_PATH` 提供 |
| `UPSTREAM_DOH` | `https://dns.google/dns-query,https://cloudflare-dns.com/dns-query` | 上游 DoH，逗號分隔 |
| `UPSTREAM_STRATEGY` | `failover` | `failover` 依序；`race` 同時查詢取最快 |
| `UPSTREAM_TIMEOUT_MS` | `2500` | 單一上游逾時 |
| `ECS_ENABLED` | `true` | 自動注入 ECS |
| `ECS_IPV4_PREFIX` | `24` | IPv4 子網長度（0–32） |
| `ECS_IPV6_PREFIX` | `56` | IPv6 子網長度（0–128） |
| `ECS_RESPECT_CLIENT` | `true` | 用戶端已帶 ECS 時保留（例如 `/32` 或 `/0` 退出） |
| `ECS_FALLBACK_IP` | `""` | 取不到公網用戶端 IP 時改用此 IP 的子網 |
| `MIN_TTL` | `60` | TTL 下限（秒） |
| `MAX_TTL` | `86400` | TTL 上限（秒） |
| `NEGATIVE_TTL` | `300` | NXDOMAIN / NODATA 快取上限（秒） |
| `CACHE_L1_ENABLED` | `true` | isolate 記憶體快取 |
| `CACHE_L1_MAX_ENTRIES` | `5000` | L1 LRU 筆數 |
| `CACHE_L2_ENABLED` | `true` | Cache API 快取 |
| `CDN_CACHE` | `false` | GET 回應加 `s-maxage` / `CDN-Cache-Control`，讓平台 CDN 快取 |
| `RATE_LIMIT_RPM` | `0` | 每 IP 每分鐘上限（每個 isolate 各自計算），`0` 關閉 |
| `CORS_ORIGIN` | `*` | CORS 來源，`""` 不送 CORS 標頭 |

### 注意事項

- **ECS 與上游**：Cloudflare 1.1.1.1 基於隱私不支援 ECS，因此預設以 Google 為主、Cloudflare 為備援。若想要 ECS 效果，主上游請選支援 ECS 的服務（如 `dns.google`、`dns.alidns.com`、`doh.pub`）。
- **快取鍵** 包含：名稱（不分大小寫）、類型、類別、DO / CD / RD 位元、是否帶 OPT、ECS 子網。相同子網的用戶共用快取，不同子網互不污染。
- **CDN_CACHE**：平台 CDN 只按 URL 快取，開啟後同一個 GET 查詢會被所有用戶共用（ECS 不再區分）。適合個人或同區域使用；需要精準就近解析時保持關閉。
- **回應標頭**：`x-doh-cache`（`HIT-L1` / `HIT-L2` / `COALESCED` / `MISS`）與 `x-doh-ecs`（實際使用的子網）方便除錯。
- **其他端點**：`/health` 健康檢查；`/stats` 當前 isolate 的命中統計。

## 測試

```bash
npm test                     # 離線單元測試 + 對上游的實際查詢
node test/run.mjs --offline  # 只跑離線測試
npx wrangler dev             # 本機 Workers
curl "http://localhost:8787/resolve?name=cloudflare.com&type=AAAA"
```

## 專案結構

```
src/core/        平台無關核心
  config.js      環境變數與預設值
  dns.js         DNS 報文解析 / 建構（壓縮指標、OPT、base64url）
  ip.js          IP 解析、公網判斷、ECS 編解碼、用戶端 IP 擷取
  resolver.js    ECS 注入 → L1 → 合併請求 → L2 → 上游，TTL 處理
  json.js        報文轉 JSON
  handler.js     路由、HTTP 處理、CORS、快取標頭
  ui.js          網頁控制台與 Apple 描述檔
src/worker.js    Cloudflare Workers 入口
pages/           Cloudflare Pages（functions/[[path]].js + wrangler.jsonc）
api/doh.js       Vercel Edge Function
netlify/         Netlify Edge Function
deno.js          Deno 入口
dev/             Node 伺服器
test/            測試
```

## 授權

[MIT](LICENSE)
