// Netlify Edge Functions (Deno) entry.
import { handleRequest } from '../../src/core/handler.js';

export default (request, context) =>
  handleRequest(request, Netlify.env.toObject(), {
    clientIp: context.ip,
    waitUntil: typeof context.waitUntil === 'function' ? (p) => context.waitUntil(p) : undefined,
  });

export const config = { path: '/*' };
