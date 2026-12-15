// Vercel Edge Function entry. vercel.json rewrites every path here.
import { handleRequest } from '../src/core/handler.js';

export const config = { runtime: 'edge' };

export default function handler(request, context) {
  // A rewrite may hand the original path over as ?__p=…; restore it.
  const url = new URL(request.url);
  const p = url.searchParams.get('__p');
  if (p !== null) {
    url.searchParams.delete('__p');
    url.pathname = p.startsWith('/') ? p : '/' + p;
    request = new Request(url, request);
  }
  return handleRequest(request, process.env, {
    waitUntil: context && typeof context.waitUntil === 'function' ? (x) => context.waitUntil(x) : undefined,
  });
}
