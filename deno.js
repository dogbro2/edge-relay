// Deno / Deno Deploy entry:  deno run --allow-net --allow-env deno.js
import { handleRequest } from './src/core/handler.js';

Deno.serve((request, info) =>
  handleRequest(request, Deno.env.toObject(), { clientIp: info?.remoteAddr?.hostname }));
