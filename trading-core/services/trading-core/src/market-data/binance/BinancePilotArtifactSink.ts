import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, stat } from 'node:fs/promises';
import path from 'node:path';

export type PilotArtifactKind = 'raw' | 'normalized';

export interface BinancePilotArtifactSinkOptions {
  artifactRoot: string;
  runId: string;
  maxTotalBytes: number;
  maxFileBytes: number;
  maxRecordBytes: number;
  diskWatchdogBytes?: number;
}

export interface PilotArtifactReceipt {
  relativePath: string;
  bytes: number;
  sha256: string;
  records: number;
}

export interface PilotSessionReceipt {
  schemaVersion: '1';
  runId: string;
  source: { venue: 'BINANCE'; market: 'USD_M_FUTURES'; environment: 'MAINNET_PUBLIC_DATA' | 'SYNTHETIC_OFFLINE' };
  startedAt: string;
  stoppedAt: string;
  terminationReason: string;
  implementation: { collectorRevision: string; normalizationRevision: string; endpointContractRevision: string };
  endpointConfiguration: readonly string[];
  counts: Readonly<Record<string, number>>;
  resourceObservations: Readonly<Record<string, number>>;
  artifacts: readonly PilotArtifactReceipt[];
  integrity: 'COMPLETE' | 'PARTIAL' | 'INVALID';
  symbolValidity?: Readonly<Record<string, string>>;
}

export class BinancePilotArtifactSink {
  private readonly artifactFiles = new Map<string, { bytes: number; records: number }>();
  private constructor(private readonly root: string, private readonly runDir: string, private readonly options: BinancePilotArtifactSinkOptions) {}

  static async create(options: BinancePilotArtifactSinkOptions): Promise<BinancePilotArtifactSink> {
    validateOptions(options);
    const root = path.resolve(options.artifactRoot);
    const rootInfo = await lstat(root);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('PILOT_ARTIFACT_ROOT_NOT_REAL_DIRECTORY');
    if ((await realpath(root)) !== root) throw new Error('PILOT_ARTIFACT_ROOT_NOT_CANONICAL');
    const runDir = path.join(root, options.runId);
    try { await mkdir(runDir, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error(`PILOT_RUN_DIRECTORY_CREATE_FAILED:${error instanceof Error ? error.message : 'unknown'}`);
    }
    const runInfo = await lstat(runDir);
    if (!runInfo.isDirectory() || runInfo.isSymbolicLink() || (await realpath(runDir)) !== runDir) throw new Error('PILOT_RUN_DIRECTORY_NOT_CANONICAL');
    if ((runInfo.mode & 0o777) !== 0o700) throw new Error('PILOT_RUN_DIRECTORY_PERMISSIONS_INVALID');
    if ((await readdir(runDir)).length !== 0) throw new Error('PILOT_RUN_DIRECTORY_MUST_BE_EMPTY');
    return new BinancePilotArtifactSink(root, runDir, options);
  }

  getRunDirectory(): string { return this.runDir; }

  async append(kind: PilotArtifactKind, symbol: string, stream: string, value: unknown): Promise<void> {
    validateName(symbol, /^[A-Z0-9]{1,32}$/);
    validateName(stream, /^[a-z0-9-]{1,32}$/);
    const canonical = stableStringify(value);
    const line = `${canonical}\n`;
    const recordBytes = Buffer.byteLength(line);
    if (recordBytes > this.options.maxRecordBytes) throw new Error('PILOT_RECORD_LIMIT_EXCEEDED');
    const base = `${kind}-${symbol}-${stream}`;
    const index = this.currentFileIndex(base, recordBytes);
    const name = `${base}-${String(index).padStart(4, '0')}.partial.ndjson`;
    const target = path.join(this.runDir, name);
    assertChildPath(this.runDir, target);
    const info = await lstatIfExists(target);
    if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error('PILOT_ARTIFACT_TARGET_NOT_REGULAR_FILE');
    if (this.options.diskWatchdogBytes !== undefined && (await this.totalRunBytes()) + recordBytes >= this.options.diskWatchdogBytes) throw new Error('PILOT_DISK_WATCHDOG_LIMIT');
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0);
    const file = await open(target, flags, 0o600);
    try {
      const afterOpen = await file.stat();
      if (!afterOpen.isFile()) throw new Error('PILOT_ARTIFACT_TARGET_NOT_REGULAR_FILE');
      const state = this.artifactFiles.get(name) ?? { bytes: afterOpen.size, records: 0 };
      if (state.bytes + recordBytes > this.options.maxFileBytes) throw new Error('PILOT_ARTIFACT_FILE_LIMIT_EXCEEDED');
      const total = await this.totalRunBytes();
      if (total + recordBytes > this.options.maxTotalBytes) throw new Error('PILOT_ARTIFACT_STORAGE_LIMIT_EXCEEDED');
      await file.writeFile(line, { encoding: 'utf8' });
      state.bytes += recordBytes;
      state.records += 1;
      this.artifactFiles.set(name, state);
    } finally {
      await file.close();
    }
  }

  async finalize(receipt: PilotSessionReceipt): Promise<{ receiptPath: string; receiptSha256: string; artifacts: readonly PilotArtifactReceipt[] }> {
    if (receipt.runId !== this.options.runId || receipt.schemaVersion !== '1') throw new Error('PILOT_RECEIPT_IDENTITY_MISMATCH');
    await this.sealArtifacts();
    const artifacts = await this.artifactReceipts();
    const body = { ...receipt, artifacts };
    const bytes = Buffer.from(`${stableStringify(body)}\n`, 'utf8');
    if (bytes.byteLength > this.options.maxFileBytes) throw new Error('PILOT_RECEIPT_LIMIT_EXCEEDED');
    if ((await this.totalRunBytes()) + bytes.byteLength > this.options.maxTotalBytes) throw new Error('PILOT_ARTIFACT_STORAGE_LIMIT_EXCEEDED');
    const target = path.join(this.runDir, 'session-receipt.json');
    const temp = path.join(this.runDir, '.session-receipt.tmp');
    assertChildPath(this.runDir, target); assertChildPath(this.runDir, temp);
    const tempInfo = await lstatIfExists(temp);
    const targetInfo = await lstatIfExists(target);
    if (tempInfo || targetInfo) throw new Error('PILOT_RECEIPT_ALREADY_EXISTS');
    const fd = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    try { await fd.writeFile(bytes); await fd.sync(); }
    finally { await fd.close(); }
    await rename(temp, target);
    return { receiptPath: target, receiptSha256: sha256(bytes), artifacts };
  }

  private currentFileIndex(base: string, additionalBytes: number): number {
    for (let index = 0; index < 10000; index += 1) {
      const name = `${base}-${String(index).padStart(4, '0')}.partial.ndjson`;
      const state = this.artifactFiles.get(name);
      if (!state || state.bytes + additionalBytes <= this.options.maxFileBytes) return index;
    }
    throw new Error('PILOT_ARTIFACT_ROTATION_LIMIT_EXCEEDED');
  }

  private async totalRunBytes(): Promise<number> {
    let total = 0;
    for (const entry of await readdir(this.runDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isFile()) throw new Error('PILOT_RUN_DIRECTORY_CONTAINS_UNEXPECTED_ENTRY');
      const info = await stat(path.join(this.runDir, entry.name));
      total += info.size;
    }
    return total;
  }

  private async artifactReceipts(): Promise<PilotArtifactReceipt[]> {
    const receipts: PilotArtifactReceipt[] = [];
    for (const [name, state] of [...this.artifactFiles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const target = path.join(this.runDir, name);
      assertChildPath(this.runDir, target);
      const info = await lstat(target);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== state.bytes) throw new Error('PILOT_ARTIFACT_CHANGED_DURING_CAPTURE');
      const bytes = await readFile(target);
      receipts.push({ relativePath: name, bytes: bytes.byteLength, sha256: sha256(bytes), records: state.records });
    }
    return receipts;
  }

  private async sealArtifacts(): Promise<void> {
    for (const [partialName, state] of [...this.artifactFiles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (!partialName.endsWith('.partial.ndjson')) continue;
      const finalName = partialName.replace('.partial.ndjson', '.ndjson');
      const source = path.join(this.runDir, partialName);
      const target = path.join(this.runDir, finalName);
      assertChildPath(this.runDir, source); assertChildPath(this.runDir, target);
      if (await lstatIfExists(target)) throw new Error('PILOT_ARTIFACT_FINAL_TARGET_EXISTS');
      const sourceInfo = await lstat(source);
      if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink() || sourceInfo.size !== state.bytes) throw new Error('PILOT_PARTIAL_ARTIFACT_CHANGED');
      await rename(source, target);
      this.artifactFiles.delete(partialName);
      this.artifactFiles.set(finalName, state);
    }
  }
}

function validateOptions(options: BinancePilotArtifactSinkOptions): void {
  validateName(options.runId, /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
  if (!path.isAbsolute(options.artifactRoot)) throw new Error('PILOT_ARTIFACT_ROOT_MUST_BE_ABSOLUTE');
  for (const [name, value] of Object.entries({ maxTotalBytes: options.maxTotalBytes, maxFileBytes: options.maxFileBytes, maxRecordBytes: options.maxRecordBytes })) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`PILOT_${name.toUpperCase()}_INVALID`);
  }
  if (options.diskWatchdogBytes !== undefined && (!Number.isSafeInteger(options.diskWatchdogBytes) || options.diskWatchdogBytes <= 0 || options.diskWatchdogBytes > options.maxTotalBytes)) throw new Error('PILOT_DISK_WATCHDOG_INVALID');
  if (options.maxRecordBytes > options.maxFileBytes || options.maxFileBytes > options.maxTotalBytes) throw new Error('PILOT_ARTIFACT_LIMIT_ORDER_INVALID');
}
function validateName(value: string, pattern: RegExp): void { if (!pattern.test(value)) throw new Error('PILOT_ARTIFACT_NAME_INVALID'); }
function assertChildPath(root: string, target: string): void {
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('PILOT_ARTIFACT_PATH_ESCAPE');
}
async function lstatIfExists(target: string) { try { return await lstat(target); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; } }
function sha256(value: Uint8Array): string { return createHash('sha256').update(value).digest('hex'); }
function stableStringify(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, normalize(item)]));
    if (typeof input === 'number' && !Number.isFinite(input)) throw new Error('PILOT_ARTIFACT_NONFINITE_NUMBER');
    return input;
  };
  return JSON.stringify(normalize(value));
}
