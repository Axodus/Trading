import { pathToFileURL } from 'node:url';
import { loadSession, watchSession } from './session.mjs';
import { DockerSessionAdapter } from './docker-adapter.mjs';
export async function runWatchdog(root, authorizationId, runId, image) {
  const session = await loadSession(root, authorizationId, runId);
  return watchSession(session, new DockerSessionAdapter(image));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 6) throw new Error('WATCHDOG_ARGUMENTS_DENIED');
  try { const result = await runWatchdog(...process.argv.slice(2)); process.stdout.write(JSON.stringify(result) + '\n'); process.exitCode = result.result === 'COMPLETED' ? 0 : 1; }
  catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}
