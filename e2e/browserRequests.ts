import type { Request } from '@playwright/test'

// Compare against the configured test server, never a location selected by
// the page itself. A different port on the same host is another origin.
export function recordUnexpectedRequests(baseURL: string | undefined, unexpected: string[]) {
  const site = baseURL && new URL(baseURL)
  if (!site || !['http:', 'https:'].includes(site.protocol)) throw new Error('Set an HTTP(S) test baseURL.')
  return (request: Pick<Request, 'url' | 'method'>) => {
    const url = new URL(request.url())
    if (request.method() !== 'GET' || (url.protocol !== 'data:' && url.origin !== site.origin))
      unexpected.push(request.url())
  }
}
