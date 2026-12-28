import assert from 'node:assert/strict';
import { get } from 'node:http';
import { normalizeCompassV3 } from './compass-v3-readonly.mjs';

const url = 'http://127.0.0.1:4177/api/compass?profile=M30';
const response = await new Promise((resolve, reject) => {
  const request = get(url, { headers: { accept: 'application/json', 'cache-control': 'no-store' } }, res => {
    let bytes = 0;
    const chunks = [];
    res.on('data', chunk => { bytes += chunk.length; if (bytes > 2_000_000) request.destroy(new Error('COMPASS_RESPONSE_TOO_LARGE')); else chunks.push(chunk); });
    res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), receivedAt: new Date().toISOString() }));
  });
  request.setTimeout(2500, () => request.destroy(new Error('COMPASS_READ_TIMEOUT')));
  request.on('error', reject);
});
assert.equal(response.status, 200, `COMPASS_HTTP_${response.status}`);
const body = JSON.parse(response.body);
const result = normalizeCompassV3(body, response.receivedAt, Date.parse(response.receivedAt));
assert.equal(result.reason, 'READ_ONLY_CONTRACT_VALID', result.reason);
assert.equal(result.entryAllowed, false);
assert.equal(result.rows.length, body.eligibleCount);
console.log(JSON.stringify({ check: 'SENTINEL_V3_COMPASS_READ_ONLY', receivedAt: response.receivedAt,
  modelVersion: result.modelVersion, eligibleCount: result.eligibleCount, classifiedCount: result.classifiedCount,
  counts: result.counts, sentinelCloseAt: result.sentinelCloseAt, m5CloseAt: result.m5CloseAt,
  validUntil: result.validUntil, entryAllowed: false, simulatedFills: 0 }));
