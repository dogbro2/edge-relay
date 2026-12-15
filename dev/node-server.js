// Local / VPS server on Node 18+:  node dev/node-server.js  (PORT=8787)
import http from 'node:http';
import { handleRequest } from '../src/core/handler.js';

const port = Number(process.env.PORT || 8787);
http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const url = `http://${req.headers.host || 'localhost:' + port}${req.url}`;
  const request = new Request(url, {
    method: req.method,
    headers: req.headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
  });
  const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const r = await handleRequest(request, process.env, { clientIp: req.headers['x-forwarded-for'] ? undefined : ip });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log(`edge-doh on http://localhost:${port}/dns-query`));
