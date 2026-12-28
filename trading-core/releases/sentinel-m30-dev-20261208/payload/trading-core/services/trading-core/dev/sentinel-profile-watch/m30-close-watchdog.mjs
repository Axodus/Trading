const M30_MS = 30 * 60_000;

export const M30_WATCHDOG_POLICY = 'SENTINEL_DEV_INSTALL_SCOPED_V2';
export const M30_WATCHDOG_TIMING = Object.freeze({
  triggerDelayMs: 30_000,
  availabilityGraceMs: 120_000,
  pollIntervalMs: 1_000,
});

const closeAt = (ms) => new Date(ms).toISOString();

export class M30CloseWatchdog {
  #store;
  #clock;
  #runRound;
  #preflight;
  #isBusy;
  #safeError;
  #timer = null;
  #running = false;

  constructor({ store, clock = Date.now, runRound, preflight, isBusy = () => false,
    safeError = () => 'DEV_SERVICE_ANALYSIS_FAILED' } = {}) {
    if (!store || typeof store.updateWatchdog !== 'function' || typeof runRound !== 'function'
      || typeof preflight !== 'function' || typeof clock !== 'function') {
      throw new Error('WATCHDOG_DEPENDENCY_INVALID');
    }
    this.#store = store; this.#clock = clock; this.#runRound = runRound;
    this.#preflight = preflight; this.#isBusy = isBusy; this.#safeError = safeError;
  }

  setExecutor({ runRound, isBusy }) {
    if (typeof runRound !== 'function' || typeof isBusy !== 'function') {
      throw new Error('WATCHDOG_EXECUTOR_INVALID');
    }
    this.#runRound = runRound;
    this.#isBusy = isBusy;
  }

  async initialize() {
    const state = await this.#store.read();
    if (state.watchdog.status === 'RUNNING') {
      await this.#store.updateWatchdog((watchdog) => ({ ...watchdog, enabled: false,
        status: 'PAUSED_AFTER_RESTART', lastError: 'Previous scheduled run was interrupted.' }));
    }
    return this.snapshot();
  }

  async snapshot() {
    const state = await this.#store.read();
    const watchdog = state.watchdog;
    const now = this.#clock();
    const currentClose = Math.floor(now / M30_MS) * M30_MS;
    const dueAt = currentClose + M30_WATCHDOG_TIMING.triggerDelayMs;
    const expired = now > currentClose + M30_WATCHDOG_TIMING.availabilityGraceMs;
    const currentWasHandled = watchdog.lastHandledCloseAt === closeAt(currentClose);
    const useCurrentClose = watchdog.enabled && !expired && !currentWasHandled;
    const nextClose = useCurrentClose ? currentClose : currentClose + M30_MS;
    return {
      policy: M30_WATCHDOG_POLICY,
      enabled: watchdog.enabled,
      status: watchdog.status,
      phase: !watchdog.enabled ? watchdog.status
        : now < dueAt ? 'WAITING_FOR_CLOSE_GRACE'
          : expired ? 'MISSED_CLOSE_GRACE' : watchdog.status,
      lastHandledCloseAt: watchdog.lastHandledCloseAt,
      lastOutcome: watchdog.lastOutcome,
      lastError: watchdog.lastError,
      lastTrigger: watchdog.lastTrigger,
      nextScheduledCloseAt: closeAt(nextClose),
      nextAttemptAt: closeAt(nextClose + M30_WATCHDOG_TIMING.triggerDelayMs),
      graceEndsAt: closeAt(nextClose + M30_WATCHDOG_TIMING.availabilityGraceMs),
    };
  }

  async setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('WATCHDOG_ENABLE_VALUE_INVALID');
    if (enabled) await this.#preflight();
    await this.#store.updateWatchdog((watchdog) => ({ ...watchdog, enabled,
      status: enabled ? 'ARMED' : 'PAUSED', lastError: null }));
    return this.snapshot();
  }

  async noteManual(close, outcome, attempted) {
    if (!attempted || !Number.isFinite(Date.parse(close))) return this.snapshot();
    await this.#store.updateWatchdog((watchdog) => ({ ...watchdog,
      lastHandledCloseAt: close,
      status: watchdog.enabled ? 'ARMED' : watchdog.status === 'OFF' ? 'OFF' : 'PAUSED',
      lastOutcome: outcome,
      lastError: null,
      lastTrigger: 'MANUAL',
    }));
    return this.snapshot();
  }

  async tick() {
    if (this.#running || this.#isBusy()) return this.snapshot();
    const before = await this.#store.read();
    // Another tick may have passed the first check while this read was pending.
    if (this.#running || this.#isBusy()) return this.snapshot();
    if (!before.watchdog.enabled) return this.snapshot();
    const now = this.#clock();
    const closeMs = Math.floor(now / M30_MS) * M30_MS;
    const close = closeAt(closeMs);
    if (now < closeMs + M30_WATCHDOG_TIMING.triggerDelayMs) return this.snapshot();
    if (now > closeMs + M30_WATCHDOG_TIMING.availabilityGraceMs) {
      if (before.watchdog.lastHandledCloseAt !== close) {
        await this.#store.updateWatchdog((watchdog) => ({ ...watchdog,
          lastHandledCloseAt: close,
          status: 'SKIPPED_AVAILABILITY_GRACE',
          lastOutcome: 'SKIPPED_AVAILABILITY_GRACE',
          lastError: null,
          lastTrigger: 'SCHEDULE',
        }));
      }
      return this.snapshot();
    }
    if (before.watchdog.lastHandledCloseAt === close) return this.snapshot();

    this.#running = true;
    try {
      // Persist the close before starting work so a restart cannot create a catch-up loop.
      await this.#store.updateWatchdog((watchdog) => ({ ...watchdog,
        status: 'RUNNING', lastHandledCloseAt: close, lastOutcome: null,
        lastError: null, lastTrigger: 'SCHEDULE' }));
      const result = await this.#runRound();
      const exhausted = result?.status === 'POLICY_EXHAUSTED';
      await this.#store.updateWatchdog((watchdog) => ({ ...watchdog,
        enabled: exhausted ? false : watchdog.enabled,
        status: exhausted ? 'POLICY_EXHAUSTED' : watchdog.enabled ? 'ARMED'
          : watchdog.status === 'OFF' ? 'OFF' : 'PAUSED',
        lastOutcome: result?.status ?? 'UNKNOWN', lastError: null, lastTrigger: 'SCHEDULE' }));
      return this.snapshot();
    } catch (error) {
      let reason = 'DEV_SERVICE_ANALYSIS_FAILED';
      try { reason = this.#safeError(error) || reason; } catch { /* retain generic safe error */ }
      await this.#store.updateWatchdog((watchdog) => ({ ...watchdog,
        enabled: false, status: 'ERROR_PAUSED', lastOutcome: 'FAILED',
        lastError: reason, lastTrigger: 'SCHEDULE' }));
      return this.snapshot();
    } finally {
      this.#running = false;
    }
  }

  async start() {
    if (this.#timer) return;
    await this.initialize();
    this.#timer = setInterval(() => {
      this.tick().catch(async (error) => {
        const reason = this.#safeError(error) || 'DEV_SERVICE_ANALYSIS_FAILED';
        await this.#store.updateWatchdog((watchdog) => ({ ...watchdog,
          enabled: false, status: 'ERROR_PAUSED', lastOutcome: 'FAILED',
          lastError: reason, lastTrigger: 'SCHEDULE' }));
      });
    }, M30_WATCHDOG_TIMING.pollIntervalMs);
    this.#timer.unref?.();
  }

  stop() {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}
