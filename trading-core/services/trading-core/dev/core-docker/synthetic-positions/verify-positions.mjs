/** One-shot exercise of the actual Positions data route without a socket. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createDashboardRoutes } from './routes.mjs';
import { readPositionsExecution } from './current-position.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const runId = process.env.AXODUS_CAUSAL_RUN_ID;
assert(process.permission && !process.permission.has('net') && !process.permission.has('child'));
assert.match(runId ?? '', /^[a-f0-9]{32}$/);

const core = await readFile('/core-result/receipt.json');
const accepted = await readFile('/core-result/lifecycle.accepted.json');
const projection = readPositionsExecution(runId, core, process.env.CORE_RECEIPT_SHA256, accepted);
assert(projection, 'CURRENT_POSITION_UNAVAILABLE');
assert.equal(projection.position, 'CLOSED_SIMULATED');

const route = createDashboardRoutes({ readCurrentPosition: async () => projection });
let status, body;
const handled = await route({ method: 'GET', url: '/dashboard/data' }, {
  setHeader() {},
  writeHead(code) { status = code; },
  end(bytes) { body = bytes; },
});
assert.equal(handled, true);
assert.equal(status, 200);
assert.deepEqual(JSON.parse(body), {currentPosition: projection, entryAllowed: false, executionAllowed: false});
console.log(JSON.stringify({ runId, receiptSha256: sha(core), lifecycleSha256: sha(accepted), response: JSON.parse(body) }));
