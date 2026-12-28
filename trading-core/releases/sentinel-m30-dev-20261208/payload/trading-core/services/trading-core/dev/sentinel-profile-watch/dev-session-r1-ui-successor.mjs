import { constants } from 'node:fs';
import { lstat, open, readFile, realpath, rename } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PRIVATE_RECEIPTS = '/var/lib/axodus/sentinel/profile-watch-dev-session-r1/receipts';
export const PUBLIC_MODEL = '/var/lib/axodus-public/sentinel-profile-watch-dev-r1/read-model.json';
const R1 = '/opt/axodus/sentinel-profile-watch-dev-session-r1/trading-core/services/trading-core/dev/sentinel-profile-watch';
const RECEIPT_NAME = /^[a-f0-9]{64}\.round\.json$/;
const fail = (code) => { throw new Error(code); };

async function directory(path, mode, owner, group = null) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== owner
    || (info.mode & 0o777) !== mode || (group !== null && info.gid !== group)
    || await realpath(path) !== path) fail('UI_PUBLICATION_DIRECTORY_UNTRUSTED');
}

export async function publishSanitizedReceipt({ receiptPath, readReceipt, project,
  privateDirectory = PRIVATE_RECEIPTS, publicModel = PUBLIC_MODEL, owner = process.getuid(),
  trustedPublicParent = false, publicGroup }) {
  if (typeof readReceipt !== 'function' || typeof project !== 'function') fail('UI_PUBLICATION_DEPENDENCY_MISSING');
  if (!Number.isSafeInteger(publicGroup) || publicGroup < 0) fail('UI_PUBLICATION_READER_GROUP_INVALID');
  if (dirname(receiptPath) !== privateDirectory || !RECEIPT_NAME.test(basename(receiptPath))
    || resolve(receiptPath) !== receiptPath) fail('UI_PUBLICATION_RECEIPT_PATH_INVALID');
  await directory(privateDirectory, 0o700, owner);
  const receiptInfo = await lstat(receiptPath);
  if (!receiptInfo.isFile() || receiptInfo.isSymbolicLink() || receiptInfo.uid !== owner
    || receiptInfo.nlink !== 1 || (receiptInfo.mode & 0o777) !== 0o600) fail('UI_PUBLICATION_RECEIPT_UNTRUSTED');
  const outputDirectory = dirname(publicModel);
  await directory(outputDirectory, 0o750, owner, publicGroup);
  if (!trustedPublicParent) {
    const parent = dirname(outputDirectory);
    await directory(parent, 0o755, 0);
  }
  let previousModel = null;
  try {
    const previous = await lstat(publicModel);
    if (!previous.isFile() || previous.isSymbolicLink() || previous.uid !== owner
      || previous.nlink !== 1 || previous.gid !== publicGroup
      || (previous.mode & 0o777) !== 0o640) fail('UI_PUBLICATION_TARGET_UNTRUSTED');
    const handle = await open(publicModel, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== previous.dev || opened.ino !== previous.ino
        || opened.uid !== owner || opened.gid !== publicGroup || (opened.mode & 0o777) !== 0o640
        || opened.nlink !== 1 || opened.size !== previous.size || opened.size > 1_000_000) {
        fail('UI_PUBLICATION_TARGET_UNTRUSTED');
      }
      previousModel = JSON.parse(await handle.readFile('utf8'));
    } finally { await handle.close(); }
  } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  const sourceReceipt = await readReceipt(receiptPath);
  const { projectReceiptForLivePublication } = await import('./sentinel-inconclusive-publication.mjs');
  let projected = projectReceiptForLivePublication(sourceReceipt, project);
  if (projected.lastRound?.terminalState === 'INCONCLUSIVE' && sourceReceipt.profileSymbols === undefined
    && previousModel?.schemaVersion === 1
    && previousModel.readModelVersion === 1 && previousModel.mode === 'RECORDED_R1M3'
    && previousModel.profileId === 'M30' && Array.isArray(previousModel.rows)
    && previousModel.rows.length > projected.rows.length) {
    const rows = previousModel.rows.map((row) => ({ ...row, recordedState: row.recordedState ?? row.state,
      state: 'STALE', confirmations: 0, skipped: true, observationAgeMs: null,
      softChecks: Object.fromEntries(Object.entries(row.softChecks ?? {}).map(([id, check]) =>
        [id, { ...check, status: 'PENDING' }])),
      reasons: [...new Set([...(Array.isArray(row.reasons) ? row.reasons : []), 'data:stale-or-invalid'])] }));
    projected = { ...projected, rows, newCandidates: [],
      history: [...(Array.isArray(previousModel.history) ? previousModel.history : []),
        ...(Array.isArray(projected.history) ? projected.history : [])].slice(-100),
      lastGoodCloseAt: previousModel.lastGoodCloseAt ?? (previousModel.lastRound?.terminalState === 'COMPLETED' ? previousModel.lastRound.closeAt : null) };
  }
  if (projected?.readModelVersion !== 1 || projected?.operationallyActionable !== false
    || projected?.mode !== 'RECORDED_R1M3') fail('UI_PUBLICATION_MODEL_INVALID');
  const bytes = Buffer.from(`${JSON.stringify(projected)}\n`);
  if (bytes.length > 1_000_000) fail('UI_PUBLICATION_MODEL_TOO_LARGE');
  const temporary = join(outputDirectory, `.read-model.${process.pid}.${Date.now()}.tmp`);
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(bytes);
    await file.chown(owner, publicGroup);
    await file.chmod(0o640);
    await file.sync();
  } finally { await file.close(); }
  try { await rename(temporary, publicModel); }
  catch (error) { await (await import('node:fs/promises')).unlink(temporary); throw error; }
  const folder = await open(outputDirectory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await folder.sync(); } finally { await folder.close(); }
  return { readModelVersion: 1, publicModel };
}

export function withUiPublication(controller, publish) {
  if (typeof controller?.run !== 'function' || typeof controller?.preflight !== 'function'
    || typeof publish !== 'function') fail('UI_PUBLICATION_CONTROLLER_INVALID');
  return { preflight: () => controller.preflight(), async run() {
    const result = await controller.run();
    if (result.receiptPath) await publish(result.receiptPath);
    return { status: result.status, terminalState: result.terminalState ?? null,
      cursor: result.cursor ?? null, requests: result.requests ?? 0, receiptPath: null,
      receipt: result.receipt ? { evaluatedCount: result.receipt.evaluatedCount ?? null,
        universeCount: result.receipt.universeCount ?? null, closeAt: result.receipt.closeAt ?? null,
        failure: result.receipt.failure ?? null } : null };
  } };
}

export async function startSuccessor() {
  const [{ productionController }, { createDevSessionService }, { readReceiptFile, projectR1M3Receipt }] = await Promise.all([
    import(pathToFileURL(join(R1, 'dev-session-r1.mjs')).href),
    import(pathToFileURL(join(R1, 'dev-session-r1-service.mjs')).href),
    import(pathToFileURL(join(R1, 'receipt-read-model.mjs')).href),
  ]);
  const rows = (await readFile('/etc/group', 'utf8')).split('\n').filter((row) => row.startsWith('axodus:'));
  if (rows.length !== 1) fail('UI_PUBLICATION_READER_GROUP_INVALID');
  const publicGroup = Number(rows[0].split(':')[2]);
  if (!Number.isSafeInteger(publicGroup) || publicGroup < 0) fail('UI_PUBLICATION_READER_GROUP_INVALID');
  const controller = withUiPublication(productionController(), (receiptPath) =>
    publishSanitizedReceipt({ receiptPath, readReceipt: readReceiptFile, project: projectR1M3Receipt,
      publicGroup }));
  return createDevSessionService({ controller });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) fail('USAGE:dev-session-r1-ui-successor.mjs');
  await startSuccessor();
}
