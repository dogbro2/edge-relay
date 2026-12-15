// Cloudflare Pages Functions entry: a catch-all route that serves everything.
import { handleRequest } from '../../src/core/handler.js';

export const onRequest = (context) =>
  handleRequest(context.request, context.env, { waitUntil: (p) => context.waitUntil(p) });
