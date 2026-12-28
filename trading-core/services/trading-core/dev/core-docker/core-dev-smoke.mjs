const response = await fetch('http://127.0.0.1:4319/smoke', { method: 'POST', signal: AbortSignal.timeout(10000) });
const result = await response.json();
process.stdout.write(`${JSON.stringify(result)}\n`);
if (!response.ok || result.ok !== true || result.provider !== 'simulation'
  || result.syntheticFillCount !== 1 || result.syntheticCancel !== true
  || result.durableReplayCount !== 1 || result.realOrderGate !== 'CLOSED') process.exitCode = 1;
