// Cloudflare Workers entry.
import { handleRequest } from './core/handler.js';

export default {
  fetch(request, env, ctx) {
    return handleRequest(request, env, { waitUntil: (p) => ctx.waitUntil(p) });
  },
};
