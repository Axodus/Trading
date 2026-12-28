import http from 'node:http';
import https from 'node:https';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, lstat, realpath, unlink } from 'node:fs/promises';
import { isBinanceDevPublicEndpointAllowed, assertBinanceDevRuntimeNetworkAdmission } from './compiled.mjs';

const MAX_FRAME = 4 * 1024 * 1024;
export function admittedTarget(method, requestPath, headers = {}) {
  if (method !== 'GET' || typeof requestPath !== 'string' || !requestPath.startsWith('/') || requestPath.startsWith('//') || /[\\\r\n]/.test(requestPath)) throw new Error('GATEWAY_REQUEST_DENIED');
  const allowedHeaders = new Set(['host', 'connection', 'accept']);
  if (Object.keys(headers).some((key) => !allowedHeaders.has(key.toLowerCase()))) throw new Error('GATEWAY_HEADERS_DENIED');
  const scheme = requestPath.startsWith('/fapi/') ? 'https://fapi.binance.com' : 'wss://fstream.binance.com';
  const target = scheme + requestPath;
  if (!isBinanceDevPublicEndpointAllowed(method, target)) throw new Error('GATEWAY_TARGET_DENIED');
  return target;
}

// Upstream frame decoder: server frames MUST be unmasked. No binary feed accepted.
export class PublicFrameDecoder {
  buffer = Buffer.alloc(0); fragments = []; fragmentBytes = 0; fragmented = false;
  constructor(onText, onControl) { this.onText = onText; this.onControl = onControl; }
  push(chunk) {
    if (this.buffer.length + chunk.length > MAX_FRAME + 14) throw new Error('WS_BUFFER_LIMIT');
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const first = this.buffer[0], second = this.buffer[1], opcode = first & 15, final = !!(first & 128);
      if ((first & 112) || (second & 128)) throw new Error('WS_SERVER_FRAME_INVALID');
      let length = second & 127, offset = 2;
      if (length === 126) { if (this.buffer.length < 4) return; length = this.buffer.readUInt16BE(2); offset = 4; }
      if (length === 127) { if (this.buffer.length < 10) return; const n = this.buffer.readBigUInt64BE(2); if (n > BigInt(MAX_FRAME)) throw new Error('WS_FRAME_LIMIT'); length = Number(n); offset = 10; }
      if (length > MAX_FRAME || (opcode >= 8 && (!final || length > 125))) throw new Error('WS_FRAME_LIMIT');
      if (this.buffer.length < offset + length) return;
      const payload = this.buffer.subarray(offset, offset + length); this.buffer = this.buffer.subarray(offset + length);
      if (opcode >= 8) { if (![8, 9, 10].includes(opcode)) throw new Error('WS_CONTROL_INVALID'); this.onControl(opcode, payload); continue; }
      if (opcode === 1 && !this.fragmented) { this.fragments = []; this.fragmentBytes = 0; this.fragmented = true; }
      else if (opcode !== 0 || !this.fragmented) throw new Error('WS_OPCODE_INVALID');
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > MAX_FRAME) throw new Error('WS_MESSAGE_LIMIT');
      this.fragments.push(payload);
      if (final) { const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(this.fragments)); this.fragments = []; this.fragmentBytes = 0; this.fragmented = false; this.onText(text); }
    }
  }
}
function maskedControl(opcode, payload) {
  const mask = randomBytes(4), bytes = Buffer.alloc(6 + payload.length);
  bytes[0] = 128 | opcode; bytes[1] = 128 | payload.length; mask.copy(bytes, 2);
  for (let i = 0; i < payload.length; i++) bytes[i + 6] = payload[i] ^ mask[i % 4];
  return bytes;
}

export function createLiveUpstream({ request = https.request } = {}) {
  // Not enabled by any delivered CLI or composition. TLS verifies the fixed host;
  // no caller headers, arbitrary CONNECT, redirect following or TLS overrides.
  return {
    snapshot(target) {
      if (!isBinanceDevPublicEndpointAllowed('GET', target) || !target.startsWith('https:')) throw new Error('GATEWAY_TARGET_DENIED');
      return new Promise((resolve, reject) => {
        const req = request(target, { method: 'GET', rejectUnauthorized: true, timeout: 5000, headers: { Accept: 'application/json' } }, (res) => {
          let bytes = 0, body = '';
          res.on('data', (chunk) => { bytes += chunk.length; if (bytes > MAX_FRAME) res.destroy(new Error('UPSTREAM_RESPONSE_LIMIT')); else body += chunk.toString('utf8'); });
          res.on('error', reject);
          res.on('end', () => { if (res.statusCode !== 200) reject(new Error('UPSTREAM_STATUS_DENIED')); else resolve(body); });
        });
        req.on('timeout', () => req.destroy(new Error('UPSTREAM_TIMEOUT'))); req.on('error', reject); req.end();
      });
    },
    stream(target, emit) {
      if (!isBinanceDevPublicEndpointAllowed('GET', target) || !target.startsWith('wss:')) throw new Error('GATEWAY_TARGET_DENIED');
      const key = randomBytes(16).toString('base64'); let socket, closed = false;
      const req = request(target.replace(/^wss:/, 'https:'), { method: 'GET', rejectUnauthorized: true, timeout: 5000, headers: { Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key } });
      const close = () => { if (closed) return; closed = true; req.destroy(); socket?.destroy(); };
      const fail = () => { if (!closed) { emit({ type: 'ERROR' }); close(); } };
      req.on('response', (res) => { res.resume(); fail(); }); // Includes every redirect.
      req.on('timeout', fail); req.on('error', fail);
      req.on('upgrade', (res, upstream, head) => {
        socket = upstream;
        const expected = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        if (closed || res.statusCode !== 101 || res.headers['sec-websocket-accept'] !== expected || res.headers.upgrade?.toLowerCase() !== 'websocket' || res.headers['sec-websocket-extensions']) { fail(); return; }
        req.setTimeout(0); socket.setTimeout(30000, fail);
        const decoder = new PublicFrameDecoder((data) => emit({ type: 'MESSAGE', data }), (opcode, data) => {
          if (opcode === 9) socket.write(maskedControl(10, data));
          if (opcode === 8) { emit({ type: 'CLOSE' }); close(); }
        });
        const receive = (chunk) => { try { decoder.push(chunk); } catch { fail(); } };
        socket.on('data', receive); socket.on('error', fail); socket.on('close', () => { if (!closed) { emit({ type: 'CLOSE' }); close(); } });
        emit({ type: 'OPEN' }); if (head.length) receive(head);
      });
      req.end(); return { close };
    },
  };
}

export function createFixtureUpstream() {
  return {
    async snapshot() { return JSON.stringify({ lastUpdateId: 100, bids: [['99', '1']], asks: [['101', '1']] }); },
    stream(target, emit) {
      const url = new URL(target); let sequence = 100, tradeId = 0;
      const symbols = url.searchParams.get('streams').split('/').map((stream) => stream.split('@')[0]);
      const dataTimer = setInterval(() => {
        for (const symbol of symbols) {
          const depth = url.pathname.startsWith('/public');
          const data = depth ? { e: 'depthUpdate', s: symbol.toUpperCase(), U: sequence, u: sequence + 1, pu: sequence, E: Date.now(), b: [['99', '1']], a: [] }
            : { e: 'aggTrade', s: symbol.toUpperCase(), a: ++tradeId, p: '100', q: '1', T: Date.now(), m: false };
          emit({ type: 'MESSAGE', data: JSON.stringify({ stream: `${symbol}@${depth ? 'depth@100ms' : 'aggTrade'}`, data }) });
        }
        sequence += 1;
      }, 25);
      queueMicrotask(() => emit({ type: 'OPEN' }));
      return { close() { clearInterval(dataTimer); } };
    },
  };
}

export function createGatewayHandler(upstream) {
  let snapshots = 0, streams = 0;
  return async (req, res) => {
    let target;
    try { target = admittedTarget(req.method, req.url, req.headers); }
    catch { res.writeHead(403); res.end('DENIED'); return; }
    if (target.startsWith('https:')) {
      if (++snapshots > 4) { res.writeHead(429); res.end('SNAPSHOT_BUDGET'); return; }
      try { const text = await upstream.snapshot(target); if (Buffer.byteLength(text) > MAX_FRAME) throw new Error('SNAPSHOT_LIMIT'); res.writeHead(200, { 'content-type': 'application/json' }); res.end(text); }
      catch { res.writeHead(502); res.end('UPSTREAM_FAILED'); }
      return;
    }
    if (streams >= 2) { res.writeHead(429); res.end('STREAM_BUDGET'); return; }
    streams++; res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    let connection, ended = false;
    const cleanup = () => { if (ended) return; ended = true; streams--; connection?.close(); };
    res.once('close', cleanup);
    try {
      connection = upstream.stream(target, (event) => {
        if (ended) return;
        const line = JSON.stringify(event) + '\n';
        if (Buffer.byteLength(line) > MAX_FRAME || !res.write(line)) { cleanup(); res.destroy(); return; }
        if (event.type === 'ERROR' || event.type === 'CLOSE') { cleanup(); res.end(); }
      });
      if (ended) connection.close();
    } catch { cleanup(); res.destroy(); }
  };
}

export async function serveGateway(socketPath, mode = 'OFFLINE_FIXTURE') {
  if (mode !== 'OFFLINE_FIXTURE') assertBinanceDevRuntimeNetworkAdmission();
  const directory = socketPath.slice(0, socketPath.lastIndexOf('/'));
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o700 || await realpath(directory) !== directory) throw new Error('GATEWAY_SOCKET_ROOT_UNSAFE');
  // Never unlink an existing socket owned by an earlier session.
  const upstream = mode === 'OFFLINE_FIXTURE' ? createFixtureUpstream() : createLiveUpstream();
  const server = http.createServer({ maxHeaderSize: 4096 }, createGatewayHandler(upstream));
  server.maxConnections = 6; server.requestTimeout = 10000; server.headersTimeout = 5000;
  server.on('connect', (_req, socket) => socket.destroy()); server.on('upgrade', (_req, socket) => socket.destroy());
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
  await chmod(socketPath, 0o600);
  return { async close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await unlink(socketPath); } };
}
