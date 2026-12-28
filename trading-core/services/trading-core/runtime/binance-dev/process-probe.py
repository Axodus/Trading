"""Independent Node watchdog versus a killed heartbeat producer. Mock Docker only."""
import json
import os
from pathlib import Path
import select
import subprocess
import tempfile
import shutil

module = Path(__file__).with_name('session.mjs').resolve().as_uri()
root = tempfile.mkdtemp(prefix='axodus-wd03-')
os.chmod(root, 0o700)
children = []

def run(code):
    return subprocess.run(['node', '--input-type=module', '-e', code, root, module], capture_output=True, text=True, timeout=8)

def ready(child):
    if not select.select([child.stdout], [], [], 5)[0]:
        raise RuntimeError('CHILD_READY_TIMEOUT')
    if child.stdout.readline().strip() != 'READY':
        raise RuntimeError('CHILD_START_FAILED:' + child.stderr.read())

try:
    setup = run("""const {prepareSession}=await import(process.argv[2]); const now=Date.now();
const authorization={schemaVersion:'1',authorizationId:'process-fixture',runId:'process-fixture',environment:'DEV',profile:'DEV_PUBLIC_DATA',authorityMode:'DEV_LOCAL',qualificationScope:'DEVELOPMENT_ONLY',issuedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+60000).toISOString(),durationMs:15000};
await prepareSession({root:process.argv[1],authorization,now}); console.log('PREPARED');""")
    if setup.returncode: raise RuntimeError(setup.stderr)
    producer_code = """const {loadSession,heartbeat}=await import(process.argv[2]);
const session=await loadSession(process.argv[1],'process-fixture','process-fixture'); await heartbeat(session,'RUNNING'); console.log('READY');
setInterval(()=>{void heartbeat(session,'RUNNING');},100);"""
    watcher_code = """const {loadSession,watchSession}=await import(process.argv[2]); const {writeFile}=await import('node:fs/promises');
const session=await loadSession(process.argv[1],'process-fixture','process-fixture');
const adapter={async inspect(){return {collector:'running',gateway:'running',exitCode:0};},async cleanup(){await writeFile(process.argv[1]+'/cleanup-proof.json',JSON.stringify({project:session.project,scoped:true}));}};
console.log('READY'); const outcome=await watchSession(session,adapter); console.log(JSON.stringify(outcome));"""
    for code in [producer_code, watcher_code]:
        child = subprocess.Popen(['node','--input-type=module','-e',code,root,module],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        children.append(child)
        ready(child)
    children[0].kill()
    children[0].wait(timeout=3)
    stdout, stderr = children[1].communicate(timeout=8)
    if children[1].returncode: raise RuntimeError(stderr)
    outcome = json.loads(stdout.strip())
    assert outcome['reason'] == 'SUPERVISOR_HEARTBEAT_LOST' and outcome['result'] == 'FAILED' and outcome['cleanup']
    assert (Path(root)/'cleanup-proof.json').exists()
    terminal=json.loads((Path(root)/'ledger/terminal-process-fixture.json').read_text())
    assert terminal['result']=='FAILED'
    retry = run("""const {prepareSession,loadSession}=await import(process.argv[2]); const session=await loadSession(process.argv[1],'process-fixture','process-fixture');
try {await prepareSession({root:process.argv[1],authorization:session.authorization});process.exitCode=1;}catch(error){if(error.code!=='EEXIST')throw error;console.log('REUSE_REJECTED');}""")
    assert retry.returncode==0, retry.stderr
    print(json.dumps({'status':'PASS','scope':'OFFLINE_FIXTURE','proof':'Separate Node watchdog survives killed heartbeat producer; cleanup callback invoked; ledger FAILED; reuse rejected','containerAdapter':'MOCK_ONLY','outcome':outcome}))
finally:
    for child in children:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=3)
    shutil.rmtree(root)
