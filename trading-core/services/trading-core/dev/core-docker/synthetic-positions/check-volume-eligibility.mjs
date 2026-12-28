// Offline eligibility check. No worker, simulator or Dashboard instance is started.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [bundleArg] = process.argv.slice(2);
assert(bundleArg && process.permission && !process.permission.has('net'));
const bundle = resolve(bundleArg);
const staging = resolve(bundle, 'staging');
const load = path => import(pathToFileURL(resolve(staging, path)).href);
const { aggregate } = await load('producer/scenario-aggregate.mjs');
const { evaluateInterval } = await load('producer/lib/profiles/selection.mjs');
const { applySelectionLifecycle } = await load('producer/lib/profiles/lifecycle.mjs');
const { projectMicrotrend } = await load('producer/lib/white-rabbit-m15.mjs');
const { qualifyM15 } = await load(
  'payload/core/opt/axodus-trial/product/trading-core/services/trading-core/dev/white-rabbit/qualified-m15.mjs',
);

const input = await readFile(resolve(staging, 'trajectory/source-m1.json'));
assert.deepEqual(input, await readFile(resolve(staging, 'producer/inputs/source-m1.json')));
const { bars, domain, intervalMs, symbol } = JSON.parse(input);
assert.equal(domain, 'SYNTHETIC_DEV_FIXTURE');
assert.equal(intervalMs, 60_000);
assert.equal(symbol, 'TESTUSDT');
assert.equal(bars.length, 1515);

const cutoff = Date.parse('2027-01-16T18:00:00Z');
const step = 900_000;
const observedAt = cutoff + 1000;
const observation = cutoff + 300_200;
const evaluation = observation + 250;
const iso = time => new Date(time).toISOString();
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const m15 = aggregate(bars, 15, cutoff, observedAt, symbol).slice(-97);
const selection = evaluateInterval({
  symbol, supported: true, bars: m15, close: cutoff, observedAt, step,
  calibration: {
    mode: 'PROVISIONAL_DEV',
    minimumSlopeFraction: 0.0001,
    maximumSlopeDifferenceFraction: null,
    contraryClosesInFive: null,
  },
});
const selected = applySelectionLifecycle(selection, m15, { close: cutoff, step });
assert.equal(selected.state, 'ELIGIBLE');
assert.equal(selected.direction, 'LONG');
assert.equal(Math.round(selected.quoteVolume24h * 100), 1_002_146_115);

// Pass the selected row through the pure consumer contracts using a synthetic test envelope.
const evidenceSha256 = sha(m15);
const view = {
  schemaVersion: 1, profileId: 'M15', trigger: 'SCHEDULE',
  terminalState: 'COMPLETED', freshness: 'CURRENT', operationallyActionable: false,
  closeAt: iso(cutoff), availableAt: iso(observedAt), validUntil: iso(cutoff + step),
  projectedAt: iso(observation), evidenceSha256, snapshotId: sha(['M15', 'SCHEDULE', evidenceSha256]),
  coverage: { supported: 1, evaluated: 1, missing: 0 },
  rows: [{ ...selected, profile: 'M15', skipped: false }],
};
const m5 = aggregate(bars, 5, cutoff + 300_000, evaluation, symbol).slice(-96);
assert.equal(m5.length, 96);
const compass = projectMicrotrend(view, {
  [symbol]: { m5, evidenceDeadlineAt: iso(cutoff + 600_000) },
}, evaluation);
const qualification = qualifyM15(view, compass, evaluation, evaluation);
assert.equal(qualification.status, 'QUALIFIED');
assert.deepEqual(qualification.symbols, [symbol]);
assert.equal(qualification.entryAllowed, false);
console.log(JSON.stringify({
  scope: 'DEV_OFFLINE_PURE_CONTRACTS_TEST_ENVELOPE',
  series: { m1: bars.length, m5: m5.length, m15: m15.length },
  cutoff: view.closeAt,
  quoteVolume24h: selected.quoteVolume24h.toFixed(2),
  selection: { symbol, state: selected.state, direction: selected.direction, reasons: selected.reasons },
  compass: { status: compass.status, admission: compass.rows[0].admission, temperature: compass.rows[0].temperatureM5 },
  core: { status: qualification.status, symbols: qualification.symbols, entryAllowed: qualification.entryAllowed },
}, null, 2));
