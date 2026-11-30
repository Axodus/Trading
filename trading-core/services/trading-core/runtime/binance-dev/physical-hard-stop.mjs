// FIX-09: bounded command budget is reserved BEFORE the immutable hard deadline.
// Four sequential daemon phases, each using the existing 15s CLI timeout;
// one existing monitor period is reserved for scheduling. These are operating
// bounds, not a hard-real-time guarantee of the host or daemon.
export const DOCKER_COMMAND_TIMEOUT_MS = 15000;
export const DEADLINE_MONITOR_PERIOD_MS = 100;
export const PHYSICAL_STOP_BUDGET_MS = 4 * DOCKER_COMMAND_TIMEOUT_MS + DEADLINE_MONITOR_PERIOD_MS;
export function physicalStopPlan(session) {
  if (!Number.isFinite(session.hardDeadline)) throw new Error('HARD_DEADLINE_INVALID');
  const forceAt = session.hardDeadline - PHYSICAL_STOP_BUDGET_MS;
  return { hardDeadline: session.hardDeadline, forceAt,
    launchBefore: forceAt - DOCKER_COMMAND_TIMEOUT_MS, budgetMs: PHYSICAL_STOP_BUDGET_MS };
}
export function requirePhysicalLaunchWindow(session, now) {
  const plan = physicalStopPlan(session);
  if (!Number.isFinite(now) || now >= plan.launchBefore) throw new Error('PHYSICAL_STOP_BUDGET_UNAVAILABLE');
  if (Number.isFinite(session.plannedDeadline) && plan.forceAt <= session.plannedDeadline) {
    throw new Error('PHYSICAL_STOP_PLANNED_DURATION_UNAVAILABLE');
  }
  return plan;
}
export function armPhysicalHardStop(session, adapter, { now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, role = 'watchdog', finalize } = {}) {
  const plan = physicalStopPlan(session);
  let timer, fired = false, resolveDone, rejectDone;
  const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
  // The backup supervisor may not race on done until start finishes.
  done.catch(() => {});
  const trigger = () => {
    if (fired) return done;
    fired = true;
    const trace = { ...plan, role, triggerAt: now(), commands: [], status: 'STARTED' };
    session.hardStopEnforcement = trace;
    // No disk write, artifact verification or ledger operation precedes forceStop.
    const physical = (async () => {
      try {
        await adapter.forceStop(session, trace);
        trace.status = 'STOP_COMMANDS_COMPLETED';
      } catch (error) { trace.status = 'FAILED'; trace.error = error.message; }
      trace.commandsFinishedAt = now();
      if (trace.commandsFinishedAt > session.hardDeadline) {
        trace.status = 'FAILED'; trace.error ??= 'ENFORCEMENT_COMMANDS_AFTER_DEADLINE';
      }
    })();
    session.physicalStopCompletion = physical;
    physical.then(() => finalize(trace)).then(resolveDone, rejectDone);
    return done;
  };
  timer = setTimer(trigger, Math.max(0, plan.forceAt - now()));
  return { plan, done, trigger, get fired() { return fired; }, cancel() { clearTimer(timer); } };
}
