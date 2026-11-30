import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, link, unlink } from 'node:fs/promises';
import path from 'node:path';
import { assertBinanceDevSessionAuthorization, type BinanceDevSessionAuthorization } from './BinanceDevRuntimeContract.js';

export type BinanceDevTerminalResult = 'COMPLETED' | 'FAILED' | 'HARD_STOP' | 'CLEANUP_FAILED';

/** Local filesystem accounting, not institutional authority or capture authorization.
 * Interrupted/incomplete reservations remain consumed; no rollback or reuse exists.
 */
export class BinanceDevSessionLedger {
  constructor(private readonly root: string) {}

  async consume(input: unknown, targetEnvironment: string, nowMs: number, environmentVariableNames: readonly string[] = []): Promise<void> {
    assertBinanceDevSessionAuthorization(input, targetEnvironment, nowMs, environmentVariableNames);
    const authorization = { ...input };
    assertBinanceDevSessionAuthorization(authorization, targetEnvironment, nowMs, environmentVariableNames);
    await this.assertRoot();
    // The first durable record consumes authority before any worker can start.
    await this.writeOnce(`authorization-${authorization.authorizationId}.json`, { ...authorization, consumedAt: new Date(nowMs).toISOString() });
    // A collision also leaves authorization consumed: fail closed, never rollback.
    await this.writeOnce(`run-${authorization.runId}.json`, { authorizationId: authorization.authorizationId, runId: authorization.runId });
  }

  async recordTerminal(authorization: BinanceDevSessionAuthorization, result: BinanceDevTerminalResult, nowMs: number): Promise<void> {
    // Expiry is permitted during terminal recording; identities and consumption must match.
    if (!['COMPLETED', 'FAILED', 'HARD_STOP', 'CLEANUP_FAILED'].includes(result) || !Number.isFinite(nowMs)) throw new Error('DEV_TERMINAL_INVALID');
    for (const id of [authorization.authorizationId, authorization.runId]) {
      if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) throw new Error('DEV_AUTHORIZATION_ID_INVALID');
    }
    await this.assertRoot();
    const consumed = await this.readRegular(`authorization-${authorization.authorizationId}.json`);
    const run = await this.readRegular(`run-${authorization.runId}.json`);
    if (consumed.authorizationId !== authorization.authorizationId || consumed.runId !== authorization.runId
      || run.authorizationId !== authorization.authorizationId || run.runId !== authorization.runId) throw new Error('DEV_TERMINAL_IDENTITY_MISMATCH');
    if (typeof consumed.consumedAt !== 'string' || !Number.isFinite(Date.parse(consumed.consumedAt)) || nowMs < Date.parse(consumed.consumedAt)) throw new Error('DEV_TERMINAL_TIME_INVALID');
    await this.writeAtomicOnce(`terminal-${authorization.authorizationId}.json`, {
      authorizationId: authorization.authorizationId, runId: authorization.runId,
      profile: 'DEV_PUBLIC_DATA', authorityMode: 'DEV_LOCAL', qualificationScope: 'DEVELOPMENT_ONLY',
      result, stoppedAt: new Date(nowMs).toISOString(),
    });
  }

  private async assertRoot(): Promise<void> {
    if (!path.isAbsolute(this.root) || path.resolve(this.root) !== this.root) throw new Error('DEV_LEDGER_ROOT_NOT_CANONICAL');
    const info = await lstat(this.root);
    if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o700 || await realpath(this.root) !== this.root) throw new Error('DEV_LEDGER_ROOT_UNSAFE');
  }

  private async readRegular(name: string): Promise<Record<string, unknown>> {
    const target = path.join(this.root, name);
    const fd = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const info = await fd.stat();
      if (!info.isFile() || (info.mode & 0o777) !== 0o600 || info.size > 8192) throw new Error('DEV_LEDGER_RECORD_UNSAFE');
      return JSON.parse(new TextDecoder().decode(await fd.readFile())) as Record<string, unknown>;
    } finally { await fd.close(); }
  }

  private async writeAtomicOnce(name: string, value: unknown): Promise<void> {
    const target = path.join(this.root, name), temporary = `${target}.${randomUUID()}.tmp`;
    const fd = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    try { await fd.writeFile(`${JSON.stringify(value)}\n`); await fd.sync(); }
    finally { await fd.close(); }
    try { await link(temporary, target); } finally { await unlink(temporary); }
    const directory = await open(this.root, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
    try { await directory.sync(); } finally { await directory.close(); }
  }

  private async writeOnce(name: string, value: unknown): Promise<void> {
    const target = path.join(this.root, name);
    const fd = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    try { await fd.writeFile(`${JSON.stringify(value)}\n`); await fd.sync(); }
    finally { await fd.close(); }
    const directory = await open(this.root, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
    try { await directory.sync(); } finally { await directory.close(); }
  }
}
