// Who may talk to the server: only pages the server itself gave out on this computer. A website open in the same
// browser is refused (its Origin is another), and so is a name that was pointed at this computer (its Host is another).

/** Pure: why a request is refused, or null. `port` is the one people use; `api`: it asks for data or an action, not for a page. */
export function hostRefusal(headers: { host?: string; origin?: string; 'sec-fetch-site'?: string }, port: number, api = false): string | null {
  const own = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!own.includes((headers.host ?? '').toLowerCase())) return `Open the program at http://127.0.0.1:${port}.`;
  if (headers.origin !== undefined && !own.some((h) => `http://${h}` === headers.origin!.toLowerCase())) return 'This request comes from another website and is refused.';
  // A picture or a hidden request of another website carries no Origin. The browser says where it comes from in this header; a
  // link to a page may come from anywhere, the program's data and actions only from its own pages.
  if (api && /^(cross|same)-site$/i.test(headers['sec-fetch-site'] ?? '')) return 'This request comes from another website and is refused.';
  return null;
}

/** The pages load everything from the server itself. */
const PAGE_POLICY = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "img-src 'self' data: blob:", "connect-src 'self'", "worker-src 'self'",
  "manifest-src 'self'", "object-src 'none'", "frame-src 'none'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'",
].join('; ');

/** Pure: the headers that keep an answer from being used in another way than meant. */
export function securityHeadersFor(contentType: string): Record<string, string> {
  const out: Record<string, string> = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin' };
  if (contentType.toLowerCase().startsWith('text/html')) Object.assign(out, { 'Content-Security-Policy': PAGE_POLICY, 'X-Frame-Options': 'DENY', 'Cross-Origin-Opener-Policy': 'same-origin' });
  return out;
}
