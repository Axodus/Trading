const response = await fetch('http://127.0.0.1:4319/ready', { signal: AbortSignal.timeout(3000) });
const state = await response.json();
if (!response.ok || state.ready !== true || state.provider !== 'simulation' || state.realOrderGate !== 'CLOSED') process.exitCode = 1;
else process.stdout.write('CORE_DEV_READY\n');
