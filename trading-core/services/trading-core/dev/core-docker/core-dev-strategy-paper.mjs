let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const response = await fetch('http://127.0.0.1:4319/strategy-paper', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: raw,
  signal: AbortSignal.timeout(30_000),
});
const body = await response.json();
process.stdout.write(`${JSON.stringify(body)}\n`);
if (!response.ok || body.ok !== true || body.realOrderGate !== 'CLOSED' || body.provider !== 'simulation') process.exitCode = 1;
