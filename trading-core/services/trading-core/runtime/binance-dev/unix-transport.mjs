import http from 'node:http';
import { admittedTarget } from './gateway.mjs';
const MAX = 4 * 1024 * 1024;
export function unixTransports(socketPath, { request = http.request } = {}) {
  if (!socketPath.startsWith('/')) throw new Error('UNIX_SOCKET_PATH_INVALID');
  return {
    rest: {
      get(path, query, timeoutMs) {
        const requestPath = path + '?' + new URLSearchParams(query);
        admittedTarget('GET', requestPath);
        return new Promise((resolve, reject) => {
          const req = request({ socketPath, path: requestPath, method: 'GET', timeout: timeoutMs }, (res) => {
            let bytes = 0, text = '';
            res.on('data', (chunk) => { bytes += chunk.length; if (bytes > MAX) res.destroy(new Error('UNIX_RESPONSE_LIMIT')); else text += chunk.toString('utf8'); });
            res.on('error', reject);
            res.on('end', () => resolve({ status: res.statusCode, headers: { get: (name) => res.headers[name.toLowerCase()] ?? null }, async text() { return text; }, async json() { return JSON.parse(text); } }));
          });
          req.on('timeout', () => req.destroy(new Error('UNIX_REQUEST_TIMEOUT'))); req.on('error', reject); req.end();
        });
      },
    },
    sockets: {
      connect(endpoint) {
        const url = new URL(endpoint), requestPath = url.pathname + url.search;
        if (admittedTarget('GET', requestPath) !== endpoint) throw new Error('UNIX_ENDPOINT_MISMATCH');
        const listeners = new Map(); let response, closed = false, buffer = '';
        const emit = (type, event = {}) => { for (const listener of listeners.get(type) ?? []) listener(event); };
        const req = request({ socketPath, path: requestPath, method: 'GET', headers: { accept: 'application/x-ndjson' } }, (res) => {
          response = res;
          if (res.statusCode !== 200) { emit('error'); res.destroy(); return; }
          res.setEncoding('utf8');
          res.on('data', (text) => {
            try {
              buffer += text;
              if (Buffer.byteLength(buffer) > MAX) throw new Error('UNIX_STREAM_LIMIT');
              let newline;
              while ((newline = buffer.indexOf('\n')) >= 0) {
                const event = JSON.parse(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1);
                if (event.type === 'OPEN') emit('open');
                else if (event.type === 'MESSAGE' && typeof event.data === 'string') emit('message', { data: event.data });
                else if (event.type === 'ERROR') emit('error');
                else if (event.type === 'CLOSE') emit('close');
                else throw new Error('UNIX_STREAM_EVENT_INVALID');
              }
            } catch { emit('error'); req.destroy(); }
          });
          res.on('error', () => { if (!closed) emit('error'); });
          res.on('end', () => { if (!closed) emit(buffer ? 'error' : 'close'); });
          res.on('close', () => { if (!closed) { closed = true; emit('close'); } });
        });
        req.on('error', () => { if (!closed) emit('error'); }); req.end();
        return { addEventListener(type, listener) { const list = listeners.get(type) ?? []; list.push(listener); listeners.set(type, list); }, close() { closed = true; response?.destroy(); req.destroy(); } };
      },
    },
  };
}
