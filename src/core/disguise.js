// Decoy front page. When DISGUISE is set, every request that is not the DoH
// endpoint, the JSON API or a non-root console path gets a page that looks
// like an ordinary web server instead of a DNS resolver.
//   DISGUISE=""            off (default)
//   DISGUISE="nginx"       stock "Welcome to nginx!" page, nginx 404 elsewhere
//   DISGUISE="404"         nginx-style 404 for every path
//   DISGUISE="https://…"   reverse-proxy that site (path and query kept)

const NGINX_HOME = `<!DOCTYPE html>
<html>
<head>
<title>Welcome to nginx!</title>
<style>
html { color-scheme: light dark; }
body { width: 35em; margin: 0 auto;
font-family: Tahoma, Verdana, Arial, sans-serif; }
</style>
</head>
<body>
<h1>Welcome to nginx!</h1>
<p>If you see this page, the nginx web server is successfully installed and
working. Further configuration is required.</p>

<p>For online documentation and support please refer to
<a href="http://nginx.org/">nginx.org</a>.<br/>
Commercial support is available at
<a href="http://nginx.com/">nginx.com</a>.</p>

<p><em>Thank you for using nginx.</em></p>
</body>
</html>
`;

const NGINX_404 = `<html>
<head><title>404 Not Found</title></head>
<body>
<center><h1>404 Not Found</h1></center>
<hr><center>nginx</center>
</body>
</html>
`;

function page(status, body) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html', 'cache-control': 'no-store', server: 'nginx' },
  });
}

const HOP = ['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length',
  'set-cookie', 'strict-transport-security', 'content-security-policy', 'alt-svc'];

async function proxy(request, target) {
  const src = new URL(request.url);
  const dst = new URL(target);
  const base = dst.pathname.replace(/\/+$/, '');
  dst.pathname = base + src.pathname;
  dst.search = src.search;
  const h = new Headers();
  for (const k of ['accept', 'accept-language', 'user-agent', 'if-none-match', 'if-modified-since', 'range']) {
    const v = request.headers.get(k);
    if (v) h.set(k, v);
  }
  let r;
  try {
    r = await fetch(dst.toString(), {
      method: request.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: h,
      redirect: 'manual',
    });
  } catch {
    return page(502, NGINX_404.replace(/404 Not Found/g, '502 Bad Gateway'));
  }
  const out = new Headers(r.headers);
  for (const k of HOP) out.delete(k);
  const loc = out.get('location');
  if (loc) {
    try {
      const l = new URL(loc, dst);
      if (l.host === dst.host) {
        l.protocol = src.protocol; l.host = src.host;
        if (base && l.pathname.startsWith(base)) l.pathname = l.pathname.slice(base.length) || '/';
        out.set('location', l.toString());
      }
    } catch {}
  }
  return new Response(r.body, { status: r.status, headers: out });
}

/** @returns {Promise<Response>|Response} */
export function disguise(request, mode, path) {
  if (/^https?:\/\//i.test(mode)) return proxy(request, mode);
  if (/^nginx$/i.test(mode) && path === '/') return page(200, NGINX_HOME);
  return page(404, NGINX_404);
}
