import { ORIGIN } from './one-shot.mjs';

const paths = new Set([
  'GET /fapi/v1/exchangeInfo',
  'GET /fapi/v1/premiumIndex',
  'GET /fapi/v1/order',
  'GET /fapi/v1/openOrders',
  'GET /fapi/v2/positionRisk',
  'POST /fapi/v1/order',
  'DELETE /fapi/v1/order',
]);

export class DemoOnlyTransport {
  #postCount = 0;
  constructor(fetchImpl = fetch) { this.fetchImpl = fetchImpl; }
  get(url, query = {}, headers = {}, timeoutMs = 5000) { return this.#request('GET', url, query, headers, timeoutMs); }
  post(url, query = {}, headers = {}, timeoutMs = 5000) { return this.#request('POST', url, query, headers, timeoutMs); }
  delete(url, query = {}, headers = {}, timeoutMs = 5000) { return this.#request('DELETE', url, query, headers, timeoutMs); }
  async #request(method, target, query, headers, timeoutMs) {
    let url;
    try { url = new URL(target); } catch { throw new Error('DEMO_TARGET_DENIED'); }
    if (url.origin !== ORIGIN || url.username || url.password || url.search || url.hash ||
        !paths.has(`${method} ${url.pathname}`)) throw new Error('DEMO_TARGET_DENIED');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000) throw new Error('DEMO_TIMEOUT_DENIED');
    if (Object.keys(headers).some(key => key !== 'X-MBX-APIKEY') ||
        (Object.keys(headers).length && typeof headers['X-MBX-APIKEY'] !== 'string')) throw new Error('DEMO_HEADER_DENIED');
    const publicRead = method === 'GET' &&
      (url.pathname === '/fapi/v1/exchangeInfo' || url.pathname === '/fapi/v1/premiumIndex');
    if (!publicRead && (!headers['X-MBX-APIKEY'] || !query.signature)) throw new Error('DEMO_AUTH_REQUIRED');
    if (method === 'POST' && this.#postCount++ !== 0) throw new Error('DEMO_SECOND_POST_DENIED');
    for (const [key, value] of Object.entries(query)) {
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(key) || typeof value !== 'string') throw new Error('DEMO_QUERY_DENIED');
      url.searchParams.set(key, value);
    }
    let response;
    try {
      response = await this.fetchImpl(url, { method, headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    } catch { throw new Error('DEMO_TRANSPORT_UNAVAILABLE'); }
    if (!Number.isInteger(response.status) || response.status < 100 || response.status > 599) throw new Error('DEMO_HTTP_INVALID');
    return {
      status: response.status,
      json: async () => {
        try {
          const text = await response.text();
          if (text.length > (url.pathname === '/fapi/v1/exchangeInfo' ? 4194304 : 131072)) throw new Error();
          return JSON.parse(text);
        } catch { throw new Error('DEMO_PAYLOAD_INVALID'); }
      },
    };
  }
}
