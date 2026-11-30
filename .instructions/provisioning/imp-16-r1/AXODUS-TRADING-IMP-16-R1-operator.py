"""Candidate native operator 12. Targeted hard fixture and independent observation.
Calls the existing runtime; no runtime patch, install, pull, build or global cleanup.
"""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import time
import uuid
import threading

WORKSPACE = Path('/home/axodus/Documentos/ChatGPT/Trading/reconstruction')
RUNTIME = WORKSPACE / 'trading-core/services/trading-core/runtime/binance-dev'
ENV = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'NODE_ENV': 'production'}
DOCKER = ['docker', '--host', 'unix:///var/run/docker.sock']

class ControlError(RuntimeError):
    def __init__(self, code, status='FAIL'):
        super().__init__(code)
        self.status = status


def require(condition, code, status='FAIL'):
    if not condition:
        raise ControlError(str(code), status)


def iso(ms=None):
    return dt.datetime.fromtimestamp((time.time()*1000 if ms is None else ms)/1000, dt.timezone.utc).isoformat().replace('+00:00', 'Z')

def save(path, value):
    with path.open('x') as out:
        os.chmod(path, 0o600)
        json.dump(value, out, indent=2)
        out.write('\n')

def replace_json(path, value):
    temporary = path.with_name(path.name+'.'+uuid.uuid4().hex+'.tmp')
    save(temporary, value)
    os.replace(temporary, path)


def call(args, timeout=20, checked=True):
    result = subprocess.run(args, cwd=WORKSPACE, env=ENV, capture_output=True, text=True, timeout=timeout)
    if checked and result.returncode:
        raise RuntimeError(json.dumps({'command': args, 'exitCode': result.returncode, 'stderr': result.stderr, 'stdout': result.stdout}))
    return result

def docker(*args):
    return call([*DOCKER, *args]).stdout

def project(auth):
    return 'axodus-md-' + hashlib.sha256((auth['authorizationId']+'\0'+auth['runId']).encode()).hexdigest()[:24]

def ownership(info, case):
    labels = info['Config']['Labels']
    require((labels.get('axodus.session') == case['project']), ('FOREIGN_SESSION'))
    require((labels.get('com.docker.compose.project') == case['project']), ('FOREIGN_PROJECT'))
    service = labels.get('com.docker.compose.service')
    require((service in ['collector', 'gateway']), ('FOREIGN_SERVICE'))
    return service

def root_checked(path):
    require((path.is_absolute() and path.resolve() == path and not path.is_symlink()), ('ROOT_NOT_CANONICAL'))
    require((path.parent == Path('/var/tmp') and path.name.startswith('ax10-')), ('CAMPAIGN_ROOT_OUTSIDE_APPROVED_LOCATION'))
    require((path.stat().st_uid == os.getuid() and stat.S_IMODE(path.stat().st_mode) == 0o700), ('ROOT_NOT_OWNED_0700'))
    marker = json.loads((path/'operator-campaign.json').read_text())
    require((marker['kind'] == 'AXODUS_REQUALIFICATION_10' and marker['uid'] == os.getuid()), ('FOREIGN_CAMPAIGN'))
    return marker

def current_case(root, case_id):
    if case_id is None:
        case_id = json.loads((root/'latest.json').read_text())['case']
    require((re.fullmatch(r'[a-z-]+-[a-f0-9]{32}', case_id)), ('CASE_ID_INVALID'))
    case = json.loads((root/'cases'/case_id/'operator.json').read_text())
    require((case['project'] == project(case['authorization']) and case['root'] == str(root)), ('CASE_IDENTITY_INVALID'))
    return case

def case_dir(root, case):
    return root/'cases'/case['authorization']['runId']

def session_dir(root, case):
    return root/'sessions'/case['project']

def evidence(root, case, name, value):
    target = case_dir(root, case)/(name+'-'+uuid.uuid4().hex+'.json')
    save(target, value)
    return str(target)

def containers(case):
    ids = docker('ps', '-aq', '--filter', 'label=axodus.session='+case['project']).split()
    result = {}
    for ident in ids:
        require((re.fullmatch('[a-f0-9]{12,64}', ident)), ('BAD_CONTAINER_ID'))
        info = json.loads(docker('inspect', ident))[0]
        info['Config']['Env'] = [entry.split('=',1)[0]+'=<redacted>' for entry in info['Config'].get('Env',[])]
        service = ownership(info, case)
        require((service not in result), ('DUPLICATE_SERVICE'))
        result[service] = info
    return result

def running(root, case):
    end = time.monotonic()+9
    while time.monotonic() < end:
        path = session_dir(root, case)/'control/heartbeat.json'
        try:
            value = json.loads(path.read_text())
            if value['phase'] == 'RUNNING':
                result = containers(case)
                require((set(result) == {'collector', 'gateway'}), ('INCOMPLETE_COMPOSITION'))
                require((all(x['State']['Status'] == 'running' for x in result.values())), ('NOT_RUNNING'))
                childfile=Path(f"/proc/{case['supervisorPid']}/task/{case['supervisorPid']}/children")
                watchers=[]
                for child in childfile.read_text().split():
                    try:
                        words=Path(f'/proc/{child}/cmdline').read_bytes().decode().split('\0')
                        if str(RUNTIME/'watchdog.mjs') in words and str(root) in words and case['authorization']['authorizationId'] in words:watchers.append(int(child))
                    except FileNotFoundError:pass
                require((len(watchers)==1), ('WATCHDOG_IDENTITY_AMBIGUOUS'))
                actual_ids={service:info['Id'] for service,info in result.items()}
                if 'containerIds' in case:require(case['containerIds']==actual_ids,'CONTAINER_IDENTITY_CHANGED')
                case['containerIds']=actual_ids
                case['watchdogPid']=watchers[0];case['watchdogTicks']=ticks(watchers[0])
                replace_json(case_dir(root,case)/'operator.json',case)
                return result
        except FileNotFoundError:
            pass
        time.sleep(.1)
    raise RuntimeError('RUNNING_NOT_REACHED: preserve logs; do not guess PIDs or repeat authorization')

def ticks(pid):
    return Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()[19]

def own_signal(pid, start_ticks, required, sig):
    require((pid > 1 and hasattr(os, 'pidfd_open') and hasattr(signal, 'pidfd_send_signal')), ('PIDFD_SUPPORT_REQUIRED'))
    fd = os.pidfd_open(pid)
    try:
        require((ticks(pid) == start_ticks), ('PID_REUSED_OR_ABSENT'))
        words = Path(f'/proc/{pid}/cmdline').read_bytes().decode().split('\0')
        require((all(word in words for word in required)), ('PROCESS_IDENTITY_MISMATCH'))
        signal.pidfd_send_signal(fd, sig)
    finally:
        os.close(fd)


FS_PROBE_JS = r"""const fs=require('node:fs'), crypto=require('node:crypto');
function mountProbe(parent, writable){
  let info;
  try{info=fs.lstatSync(parent);}catch(e){return {parent,expectedWritable:writable,status:e.code==='ENOENT'?'PATH_ABSENT':'UNVERIFIED',error:e.code,writeSucceeded:false};}
  if(!info.isDirectory()||info.isSymbolicLink())return {parent,expectedWritable:writable,status:'UNSAFE_PARENT',writeSucceeded:false};
  const target=(parent==='/'?'':parent)+'/ax05-r1-'+crypto.randomUUID();
  try{fs.writeFileSync(target,'x',{flag:'wx'});}catch(e){return {parent,expectedWritable:writable,status:e.code==='EROFS'?'READ_ONLY':e.code==='ENOENT'?'PATH_ABSENT_RACE':'UNVERIFIED',error:e.code,writeSucceeded:false};}
  let cleanupError=null;try{fs.unlinkSync(target);}catch(e){cleanupError=e.code;}
  return {parent,target,expectedWritable:writable,status:'WRITABLE',writeSucceeded:true,cleanupError};
}
"""
NODE_INSPECT = FS_PROBE_JS + r"""const read=p=>fs.readFileSync(p,'utf8').trim();
console.log(JSON.stringify({uid:process.getuid(),status:read('/proc/self/status'),ro:['/control'].map(p=>mountProbe(p,false)),rw:mountProbe('/artifacts',true),interfaces:fs.readdirSync('/sys/class/net'),route:read('/proc/net/route'),cpu:read('/sys/fs/cgroup/cpu.max'),memory:read('/sys/fs/cgroup/memory.max'),swap:read('/sys/fs/cgroup/memory.swap.max'),pids:read('/sys/fs/cgroup/pids.max')}));"""
GATEWAY_INSPECT = FS_PROBE_JS + r"""const read=p=>fs.readFileSync(p,'utf8').trim();
console.log(JSON.stringify({uid:process.getuid(),status:read('/proc/self/status'),ro:['/control'].map(p=>mountProbe(p,false)),rw:mountProbe('/gateway',true),interfaces:fs.readdirSync('/sys/class/net'),route:read('/proc/net/route'),cpu:read('/sys/fs/cgroup/cpu.max'),memory:read('/sys/fs/cgroup/memory.max'),swap:read('/sys/fs/cgroup/memory.swap.max'),pids:read('/sys/fs/cgroup/pids.max')}));"""

GATEWAY_CHECK = r"""const http=require('node:http');
const requests=[['GET','/fapi/v1/depth?symbol=BTCUSDT&limit=1000',{},200],['GET','http://forbidden.invalid/',{},403],['GET','/fapi/v1/order',{},403],['GET','/market/stream?streams=btcusdt@aggTrade&url=http://forbidden.invalid/',{},403],['GET','/fapi/v1/depth?symbol=BTCUSDT&limit=1000',{authorization:'inert-test'},403],['CONNECT','forbidden.invalid:443',{},'CLOSED']];
(async()=>{const results=[];for(const [method,path,headers,want] of requests){await new Promise((resolve,reject)=>{const req=http.request({socketPath:'/gateway/feed.sock',method,path,headers,timeout:2000},res=>{res.resume();res.on('end',()=>{results.push({method,path,status:res.statusCode});res.statusCode===want?resolve():reject(Error('UNEXPECTED_STATUS'));});});req.on('connect',()=>{req.destroy();reject(Error('CONNECT_ADMITTED'));});req.on('timeout',()=>req.destroy(Error('TIMEOUT')));req.on('error',e=>{if(want==='CLOSED'&&e.code==='ECONNRESET'){results.push({method,path,closed:true});resolve();}else reject(e);});req.end();});}console.log(JSON.stringify(results));})().catch(e=>{console.error(e.message);process.exitCode=1;});"""

FREEZE_WORKER = r"""const fs=require('node:fs');const exact='/app/trading-core/services/trading-core/runtime/binance-dev/worker.mjs';
const found=fs.readdirSync('/proc').filter(x=>/^\d+$/.test(x)&&Number(x)!==process.pid).filter(x=>{try{const a=fs.readFileSync('/proc/'+x+'/cmdline').toString().split('\0');return /(^|\/)node$/.test(a[0])&&a[1]===exact&&a[2]==='collector';}catch{return false;}});
if(found.length!==1)throw Error('WORKER_IDENTITY_AMBIGUOUS');process.kill(Number(found[0]),'SIGSTOP');console.log(JSON.stringify({workerPid:Number(found[0]),signal:'SIGSTOP'}));"""

IMAGE_CHECK = r"""const fs=require('node:fs'),crypto=require('node:crypto');
if(process.version!=='v26.13.1')throw Error('UNQUALIFIED_NODE_VERSION:'+process.version);
for(const item of JSON.parse(fs.readFileSync('/expected.json'))){if(crypto.createHash('sha256').update(fs.readFileSync('/app/'+item.path)).digest('hex')!==item.sha256)throw Error('IMAGE_SOURCE_MISMATCH:'+item.path);}
console.log(JSON.stringify({node:process.version,identity:'PASS'}));"""

VERIFY = r"""const {pathToFileURL}=await import('node:url');const m=await import(pathToFileURL(process.argv[1]));const s=await m.loadSession(process.argv[2],process.argv[3],process.argv[4]);console.log(JSON.stringify(await m.verifyArtifacts(s)));"""

def filesystem_verdict(ro, rw):
    """Absence/permission uncertainty is not a false writable-mount failure or a PASS."""
    failures, missing = [], []
    if not isinstance(ro, list) or not ro or not isinstance(rw, dict):
        return {'status':'INCONCLUSIVE','failures':[],'unverified':['MALFORMED_PROBE']}
    for item in ro:
        if not isinstance(item, dict): missing.append('MALFORMED_RO'); continue
        if item.get('writeSucceeded') is True or item.get('status')=='WRITABLE':
            failures.append({'parent':item.get('parent'),'reason':'UNEXPECTED_WRITE','cleanupError':item.get('cleanupError')})
        elif item.get('status')!='READ_ONLY' or item.get('writeSucceeded') is not False:
            missing.append(item.get('parent','MALFORMED_RO'))
    if rw.get('status')=='READ_ONLY': failures.append({'parent':rw.get('parent'),'reason':'REQUIRED_RW_IS_RO'})
    elif rw.get('status')!='WRITABLE' or rw.get('writeSucceeded') is not True: missing.append(rw.get('parent','MALFORMED_RW'))
    elif rw.get('cleanupError'): failures.append({'parent':rw.get('parent'),'reason':'RW_PROBE_CLEANUP_FAILED'})
    return {'status':'FAIL' if failures else 'INCONCLUSIVE' if missing else 'PASS','failures':failures,'unverified':missing}


# Required probe paths are service-specific. Collector /gateway is an optional,
# read-only transport bind in the preserved composition, never a required probe.
SERVICE_MOUNTS = {
    'collector': {'/control': False, '/artifacts': True},
    'gateway': {'/control': False, '/gateway': True},
}
OPTIONAL_MOUNTS = {'collector': {'/gateway': False}, 'gateway': {}}


def service_mount_verdict(service, mounts):
    if service not in SERVICE_MOUNTS or not isinstance(mounts, list):
        return {'status':'INCONCLUSIVE','failures':[],'unverified':['MOUNT_EVIDENCE_MISSING']}
    required=SERVICE_MOUNTS[service]; allowed={**required,**OPTIONAL_MOUNTS[service]}
    seen=set(); failures=[]; missing=[]
    for mount in mounts:
        if not isinstance(mount,dict) or not isinstance(mount.get('Destination'),str):
            missing.append('MALFORMED_MOUNT');continue
        dest=mount['Destination']
        if dest in seen:failures.append('DUPLICATE_MOUNT:'+dest)
        seen.add(dest)
        if dest not in allowed:failures.append('UNAUTHORIZED_MOUNT:'+dest)
        elif type(mount.get('RW')) is not bool:missing.append('MOUNT_MODE_UNKNOWN:'+dest)
        elif mount['RW'] != allowed[dest]:failures.append('WRONG_MOUNT_MODE:'+dest)
        if mount.get('Type') != 'bind':failures.append('UNAUTHORIZED_MOUNT_TYPE:'+dest)
    missing.extend('REQUIRED_MOUNT_ABSENT:'+dest for dest in required if dest not in seen)
    return {'status':'FAIL' if failures else 'INCONCLUSIVE' if missing else 'PASS','failures':failures,'unverified':missing}


def service_filesystem_verdict(service, probe):
    if service not in SERVICE_MOUNTS or not isinstance(probe,dict):
        return {'status':'INCONCLUSIVE','failures':[],'unverified':['PROBE_EVIDENCE_MISSING']}
    ro=probe.get('ro');rw=probe.get('rw')
    result=filesystem_verdict(ro,rw)
    # Inspect write outcomes before shape checks so incomplete evidence cannot
    # conceal an observed forbidden write or a failed cleanup.
    failures=list(result['failures']);missing=list(result['unverified'])
    if isinstance(ro,list):
        parents=[x.get('parent') for x in ro if isinstance(x,dict)]
        if any(p != '/control' for p in parents):failures.append('UNAUTHORIZED_PROBE_PATH')
        if parents != ['/control']:missing.append('REQUIRED_RO_PROBE_MISSING_OR_DUPLICATED')
    if isinstance(rw,dict):
        expected='/artifacts' if service=='collector' else '/gateway'
        if rw.get('parent') is None:missing.append('RW_PROBE_PATH_MISSING')
        elif rw['parent'] != expected:failures.append('UNAUTHORIZED_RW_PROBE_PATH')
    return {'status':'FAIL' if failures else 'INCONCLUSIVE' if missing else 'PASS','failures':failures,'unverified':missing}


def checked_filesystem(root, case, service, probe):
    verdict=service_filesystem_verdict(service,probe)
    evidence(root,case,'filesystem-'+service,{'probe':probe,'verdict':verdict})
    require(verdict['status']=='PASS','FILESYSTEM_'+verdict['status'],verdict['status'])
    return verdict


def inventory_snapshot(kind):
    require(kind in ['network','volume'],'INVENTORY_KIND_INVALID')
    args=[kind,'ls']+(['--no-trunc'] if kind=='network' else [])+['--format','{{json .}}']
    entries={}
    for line in docker(*args).splitlines():
        item=json.loads(line); key=item.get('ID') if kind=='network' else item.get('Name')
        require(isinstance(key,str) and bool(re.fullmatch('[a-f0-9]{64}',key) if kind=='network' else re.fullmatch('[A-Za-z0-9][A-Za-z0-9_.-]*',key)),'INVENTORY_ID_INVALID','INCONCLUSIVE')
        require(key not in entries,'INVENTORY_DUPLICATE','INCONCLUSIVE')
        records=json.loads(docker(kind,'inspect',key))
        require(isinstance(records,list) and len(records)==1,'INVENTORY_INSPECT_INCOMPLETE','INCONCLUSIVE')
        record=records[0];require((record.get('Id') if kind=='network' else record.get('Name'))==key,'INVENTORY_ID_MISMATCH')
        fields=['Name','Driver','Scope','Internal','EnableIPv6','Labels','IPAM','Options','Attachable','Ingress','ConfigOnly','ConfigFrom','Containers'] if kind=='network' else ['Name','Driver','Scope','Mountpoint','Labels','Options']
        spec={field:record.get(field) for field in fields}
        require(all(isinstance(record.get(k),str) and record[k] for k in ['Name','Driver','Scope']),'INVENTORY_SPEC_INCOMPLETE','INCONCLUSIVE')
        entries[key]={'name':record['Name'],'driver':record['Driver'],'scope':record['Scope'],'specSha256':hashlib.sha256(json.dumps(spec,sort_keys=True,separators=(',',':')).encode()).hexdigest()}
    return {'schemaVersion':1,'kind':kind,'entries':entries}


def inventory_verdict(before,after):
    valid=lambda x:isinstance(x,dict) and x.get('schemaVersion')==1 and x.get('kind') in ['network','volume'] and isinstance(x.get('entries'),dict)
    if not valid(before) or not valid(after) or before['kind']!=after['kind']:
        return {'status':'INCONCLUSIVE','reason':'MISSING_OR_LEGACY_BASELINE'}
    for collection in [before['entries'],after['entries']]:
        if any(not isinstance(item,dict) or not all(isinstance(item.get(k),str) and item[k] for k in ['name','driver','scope']) or not re.fullmatch('[a-f0-9]{64}',item.get('specSha256','')) for item in collection.values()):
            return {'status':'INCONCLUSIVE','reason':'MALFORMED_INVENTORY'}
    a,b=before['entries'],after['entries']
    added=sorted(set(b)-set(a));removed=sorted(set(a)-set(b));changed=sorted(k for k in set(a)&set(b) if a[k]!=b[k])
    return {'status':'FAIL' if added or removed or changed else 'PASS','added':added,'removed':removed,'changed':changed,'reason':'UNEXPLAINED_DIFFERENCE' if added or removed or changed else 'UNCHANGED'}


def instant_ns(value):
    require(isinstance(value,str),'TERMINAL_TIME_MISSING','INCONCLUSIVE')
    try:
        parsed=dt.datetime.fromisoformat(value.replace('Z','+00:00'))
        require(parsed.utcoffset() is not None,'TERMINAL_TIME_WITHOUT_ZONE','INCONCLUSIVE')
        delta=parsed-dt.datetime(1970,1,1,tzinfo=dt.timezone.utc)
        return (delta.days*86400+delta.seconds)*1000000000+delta.microseconds*1000
    except (ValueError,TypeError,OverflowError):raise ControlError('TERMINAL_TIME_INVALID','INCONCLUSIVE')


def terminal_verdict(case, session, consumed, run, terminal, outcome):
    """No exit-code-only recovery; reject partial/orphan/contradictory terminals."""
    require(all(isinstance(x,dict) for x in [case,session,consumed,run,terminal,outcome]),'TERMINAL_RECORD_MALFORMED','INCONCLUSIVE')
    auth=case['authorization']
    require(auth.get('environment')=='DEV' and auth.get('profile')=='DEV_PUBLIC_DATA' and auth.get('authorityMode')=='DEV_LOCAL' and auth.get('qualificationScope')=='DEVELOPMENT_ONLY','TERMINAL_AUTHORITY_INVALID')
    require(session.get('schemaVersion')=='1' and session.get('mode')=='OFFLINE_FIXTURE' and session.get('authorization')==auth and session.get('project')==case['project'] and bool(session.get('token')),'SESSION_IDENTITY_MISMATCH')
    require(all(consumed.get(k)==v for k,v in auth.items()),'CONSUMED_AUTH_MISMATCH')
    require(session.get('consumedAt')==consumed.get('consumedAt'),'SESSION_CONSUMPTION_TIME_MISMATCH')
    duration=auth.get('durationMs')
    require(isinstance(duration,int) and not isinstance(duration,bool) and 0<duration<=1800000,'SESSION_DURATION_INVALID')
    begin_ms=instant_ns(consumed.get('consumedAt'))//1000000
    expected_hard=min(begin_ms+duration+120000,begin_ms+1920000,instant_ns(auth.get('expiresAt'))//1000000)
    require(session.get('plannedDeadline')==begin_ms+duration and session.get('hardDeadline')==expected_hard,'SESSION_DEADLINE_CONTRACT_MISMATCH')
    require(run.get('authorizationId')==auth['authorizationId'] and run.get('runId')==auth['runId'],'RUN_RESERVATION_MISMATCH')
    require(outcome.get('schemaVersion')=='1' and outcome.get('project')==case['project'] and outcome.get('token')==session['token'] and outcome.get('mode')=='OFFLINE_FIXTURE','OUTCOME_IDENTITY_MISMATCH')
    result=outcome.get('result')
    require(result in ['COMPLETED','FAILED','HARD_STOP','CLEANUP_FAILED'],'TERMINAL_RESULT_NOT_ACCEPTABLE')
    if result=='CLEANUP_FAILED':
        enforcement=outcome.get('enforcement')
        require(outcome.get('cleanup') is False or (isinstance(enforcement,dict) and enforcement.get('status')=='FAILED'),
            'CLEANUP_FAILURE_NOT_PROVEN')
    else:
        require('cleanupError' in outcome and outcome.get('cleanup') is True and outcome.get('cleanupError') is None,'RECOVERY_CLEANUP_UNPROVEN')
    require(isinstance(outcome.get('reason'),str) and bool(outcome['reason']) and isinstance(outcome.get('integrity'),dict),'OUTCOME_EVIDENCE_MISSING','INCONCLUSIVE')
    require(terminal.get('authorizationId')==auth['authorizationId'] and terminal.get('runId')==auth['runId'] and terminal.get('result')==result,'LEDGER_TERMINAL_MISMATCH')
    require(terminal.get('profile')=='DEV_PUBLIC_DATA' and terminal.get('authorityMode')=='DEV_LOCAL' and terminal.get('qualificationScope')=='DEVELOPMENT_ONLY','LEDGER_SCOPE_INVALID')
    require(terminal.get('stoppedAt')==outcome.get('stoppedAt') and instant_ns(outcome.get('stoppedAt'))>=instant_ns(consumed.get('consumedAt')),'LEDGER_TERMINAL_TIME_MISMATCH')
    if result=='COMPLETED':
        stopped_ns=instant_ns(outcome.get('stoppedAt'))
        require(session['plannedDeadline']*1000000<=stopped_ns<session['hardDeadline']*1000000,'SUCCESS_OUTSIDE_SESSION_WINDOW')
        require(outcome['reason']=='NORMAL_EXIT','SUCCESS_AFTER_INTERRUPTION')
        proof=outcome['integrity']
        require(proof.get('valid') is True and proof.get('integrity')=='COMPLETE' and proof.get('booksLive') is True and proof.get('hasTrades') is True and proof.get('normalTermination') is True and bool(re.fullmatch('[a-f0-9]{64}',proof.get('receiptSha256',''))),'SUCCESS_WITHOUT_INTEGRITY_PROOF')
    if result=='HARD_STOP':require(outcome['reason']=='HARD_STOP','HARD_STOP_REASON_MISMATCH')
    return {'status':'PASS_TERMINAL','sessionResult':result,'sessionSuccess':result=='COMPLETED'}


def load_terminal_records(root,case):
    def read(path):
        try: return json.loads(path.read_text())
        except (OSError,ValueError) as e: raise ControlError('TERMINAL_RECORD_UNAVAILABLE:'+path.name,'INCONCLUSIVE') from e
    auth=case['authorization']; control=session_dir(root,case)/'control'; ledger=root/'ledger'
    records={'session':read(control/'session.json'),'consumed':read(ledger/('authorization-'+auth['authorizationId']+'.json')),'run':read(ledger/('run-'+auth['runId']+'.json')),'terminal':read(ledger/('terminal-'+auth['authorizationId']+'.json')),'outcome':read(control/'outcome.json')}
    require(all(isinstance(v,dict) for v in records.values()),'TERMINAL_RECORD_MALFORMED','INCONCLUSIVE')
    terminal_verdict(case,**records)
    return records


def recovery_verdict(case, records, exit_code, stdout, containers_absent, active_absent):
    require(isinstance(records,dict) and set(records)=={'session','consumed','run','terminal','outcome'},'TERMINAL_RECORD_SET_INCOMPLETE','INCONCLUSIVE')
    terminal_verdict(case,**records)
    outcome=records['outcome']
    if outcome.get('result')=='CLEANUP_FAILED':
        auth=case['authorization']; control=session_dir(case['_root'],case)/'control'
        receipts=[]
        for path in control.glob('recovery-*.json'):
            try: receipt=json.loads(path.read_text())
            except (OSError,ValueError): continue
            if receipt.get('project')==case['project'] and receipt.get('token')==records['session'].get('token'):
                receipts.append(receipt)
        require(bool(receipts),'RECOVERY_RECEIPT_MISSING','INCONCLUSIVE')
        receipt=max(receipts,key=lambda item:item.get('recoveredAt',''))
        require(receipt.get('recoveryResult')=='PASS_RECOVERY' and receipt.get('resourcesAbsent') is True
            and receipt.get('terminalPreserved') is True and receipt.get('originalSessionResult')=='CLEANUP_FAILED',
            'RECOVERY_RECEIPT_INVALID')
        require(containers_absent and active_absent,'RECOVERY_RESOURCES_OR_LOCK_REMAIN')
        protected=receipt.get('protectedSha256')
        require(isinstance(protected,dict) and protected,'RECOVERY_PROTECTED_DIGESTS_MISSING','INCONCLUSIVE')
        allowed={str(control/'outcome.json'), str(case['_root']/'ledger'/('authorization-'+auth['authorizationId']+'.json')),
            str(case['_root']/'ledger'/('run-'+auth['runId']+'.json')), str(case['_root']/'ledger'/('terminal-'+auth['authorizationId']+'.json'))}
        require(set(protected).issubset(allowed),'RECOVERY_PROTECTED_PATH_INVALID')
        for raw,digest in protected.items():
            path=Path(raw)
            require(path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest()==digest,'RECOVERY_TERMINAL_OR_LEDGER_CHANGED')
        try: response=json.loads(stdout)
        except (TypeError,ValueError):raise ControlError('RECOVERY_STDOUT_MISSING_OR_INVALID','INCONCLUSIVE')
        require(response==outcome and exit_code==1,'RECOVERY_RESPONSE_NOT_PERSISTED_TERMINAL')
        return {'status':'PASS_RECOVERY','sessionResult':'CLEANUP_FAILED','sessionSuccess':False,
            'terminalVerified':True,'resourcesAbsent':True,'originalQualification':'REJECTED'}
    require(containers_absent and active_absent,'RECOVERY_RESOURCES_OR_LOCK_REMAIN')
    try: response=json.loads(stdout)
    except (TypeError,ValueError):raise ControlError('RECOVERY_STDOUT_MISSING_OR_INVALID','INCONCLUSIVE')
    require(isinstance(response,dict) and response==records['outcome'],'RECOVERY_RESPONSE_NOT_PERSISTED_TERMINAL')
    expected=0 if response['result']=='COMPLETED' else 1
    require(exit_code==expected,'RECOVERY_EXIT_TERMINAL_CONFLICT')
    return {'status':'PASS_RECOVERY','sessionResult':response['result'],'sessionSuccess':response['result']=='COMPLETED','terminalVerified':True,'resourcesAbsent':True}


def require_qualified_outcome(case, records):
    expected={'normal':'COMPLETED','hard':'HARD_STOP'}.get(case.get('mode'),'FAILED')
    require(records.get('outcome',{}).get('result')==expected,'SESSION_NOT_QUALIFIED')


def process_sample(expected):
    begin=time.time_ns()
    try:
        fields=Path(f"/proc/{expected['pid']}/stat").read_text().rsplit(')',1)[1].split()
        observed=fields[19]; state=fields[0]
        status='reused' if observed!=expected['startTicks'] else 'gone' if state=='Z' else 'alive'
        value={'observedTicks':observed,'state':state,'status':status}
    except FileNotFoundError:value={'status':'gone'}
    except (OSError,ValueError,IndexError) as error:value={'status':'unknown','error':type(error).__name__}
    return {**expected,**value,'startedNs':begin,'finishedNs':time.time_ns()}


def capture_physical_pids(root,case,records):
    expected=[];errors=[]
    for service,info in records.items():
        try:
            lines=docker('top',info['Id'],'-eo','pid,ppid,uid,comm').splitlines()
            require(len(lines)>1,'PHYSICAL_PROCESS_LIST_EMPTY','INCONCLUSIVE')
            for line in lines[1:]:
                fields=line.split(None,3);require(len(fields)==4 and fields[0].isdigit(),'PHYSICAL_PROCESS_LIST_INVALID','INCONCLUSIVE')
                pid=int(fields[0]);expected.append({'pid':pid,'startTicks':ticks(pid),'service':service,'containerId':info['Id']})
        except (ControlError,OSError,ValueError,IndexError) as error:errors.append({'service':service,'error':str(error)})
    case['physicalPids']=expected;case['physicalIdentityComplete']=not errors
    case['physicalIdentityErrors']=errors;case['physicalIdentityCapturedNs']=time.time_ns()
    replace_json(case_dir(root,case)/'operator.json',case)


def start_physical_observer(case):
    stop=threading.Event();data={'schemaVersion':1,'project':case['project'],'expected':case.get('physicalPids',[]),'identityComplete':case.get('physicalIdentityComplete',False),'startedAtNs':time.time_ns(),'samples':[],'complete':False}
    def observe():
        try:
            while not stop.is_set():
                data['samples'].extend(process_sample(item) for item in data['expected'])
                stop.wait(.05)
            data['samples'].extend(process_sample(item) for item in data['expected'])
            data['complete']=True
        except Exception as error:data['error']=type(error).__name__
        finally:data['closedAtNs']=time.time_ns()
    data['samples'].extend(process_sample(item) for item in data['expected'])
    thread=threading.Thread(target=observe,name='ax05-r1-physical-observer',daemon=True);thread.start()
    return stop,thread,data


def stop_event_observer(root,case):
    coverage={'schemaVersion':1,'project':case['project'],'startedAtNs':case.get('eventsStartedNs'),'stopRequestedAtNs':time.time_ns(),'closedCleanly':False}
    try:
        own_signal(case['eventsPid'],case['eventsTicks'],['events','label=axodus.session='+case['project']],signal.SIGTERM)
        end=time.monotonic()+3
        while time.monotonic()<end:
            try:
                fields=Path(f"/proc/{case['eventsPid']}/stat").read_text().rsplit(')',1)[1].split()
                if fields[19]!=case['eventsTicks'] or fields[0]=='Z':coverage['closedCleanly']=True;break
            except FileNotFoundError:coverage['closedCleanly']=True;break
            time.sleep(.02)
    except (OSError,KeyError,ControlError) as error:coverage['error']=str(error)
    coverage['closedAtNs']=time.time_ns()
    eventfile=case_dir(root,case)/'docker-events.ndjson'
    try:coverage['logSha256']=hashlib.sha256(eventfile.read_bytes()).hexdigest()
    except OSError as error:coverage['error']=str(error)
    replace_json(case_dir(root,case)/'events-coverage.json',coverage)
    return coverage


def _evaluate_hard_timeline(case,session,log,coverage,physical):
    """Independent read-only evaluator: no Docker, signals, outcome clock or tolerance."""
    def result(status,reason,**details):return {'status':status,'reason':reason,'toleranceNs':0,**details}
    integer=lambda x:isinstance(x,int) and not isinstance(x,bool) and x>=0
    if not all(isinstance(x,dict) for x in [case,session,coverage,physical]):return result('INCONCLUSIVE','MALFORMED_EVIDENCE')
    if case.get('mode')!='hard' or session.get('project')!=case.get('project') or session.get('mode')!='OFFLINE_FIXTURE' or session.get('authorization')!=case.get('authorization'):
        return result('INCONCLUSIVE','SESSION_IDENTITY_UNVERIFIED')
    deadline=session.get('hardDeadline');planned=session.get('plannedDeadline')
    if not integer(deadline) or not integer(planned) or planned>=deadline:return result('INCONCLUSIVE','DEADLINE_INVALID')
    duration=case['authorization'].get('durationMs');begin_ms=instant_ns(session.get('consumedAt'))//1000000
    if not integer(duration) or not 0<duration<=1800000 or planned!=begin_ms+duration or deadline!=min(begin_ms+duration+120000,begin_ms+1920000,instant_ns(case['authorization'].get('expiresAt'))//1000000):return result('INCONCLUSIVE','DEADLINE_CONTRACT_MISMATCH')
    bound=deadline*1000000; ids=case.get('containerIds',{})
    if not isinstance(ids,dict) or set(ids)!={'collector','gateway'} or len(set(ids.values()))!=2 or not all(isinstance(v,str) and re.fullmatch('[a-f0-9]{64}',v) for v in ids.values()):
        return result('INCONCLUSIVE','CONTAINER_IDENTITIES_MISSING')
    if not isinstance(log,str) or not log.strip():return result('INCONCLUSIVE','EVENT_STREAM_EMPTY')
    lifecycle={key:{} for key in ids};last_by_id={ident:-1 for ident in ids.values()}
    for line in log.splitlines():
        try:event=json.loads(line)
        except (ValueError,TypeError):return result('INCONCLUSIVE','EVENT_STREAM_MALFORMED')
        if not isinstance(event,dict) or event.get('Type')!='container':return result('INCONCLUSIVE','EVENT_SCHEMA_INVALID')
        action=event.get('Action')
        if action not in ['create','start','die','destroy','restart','kill','pause','unpause']:continue
        ns=event.get('timeNano');actor=event.get('Actor',{});attrs=actor.get('Attributes',{}) if isinstance(actor,dict) else {}
        if not integer(ns) or not isinstance(attrs,dict):return result('INCONCLUSIVE','EVENT_TIME_OR_ATTRIBUTES_INVALID')
        service=attrs.get('com.docker.compose.service')
        if attrs.get('axodus.session')!=case['project'] or attrs.get('com.docker.compose.project')!=case['project'] or service not in ids:
            return result('INCONCLUSIVE','EVENT_OWNERSHIP_UNVERIFIED')
        if actor.get('ID')!=ids[service]:return result('FAIL','UNEXPECTED_SESSION_CONTAINER')
        if ns<last_by_id[actor['ID']]:return result('INCONCLUSIVE','EVENT_IDENTITY_TIME_ORDER_INVALID')
        last_by_id[actor['ID']]=ns
        if action in ['restart','pause','unpause']:return result('FAIL','RESTART_OR_PAUSE_OBSERVED')
        lifecycle[service].setdefault(action,[]).append(ns)
        if action=='start' and len(lifecycle[service][action])>1:return result('FAIL','CONTAINER_RESTART_OBSERVED')
    expected=physical.get('expected');samples=physical.get('samples')
    if not isinstance(expected,list) or not expected or not isinstance(samples,list):return result('INCONCLUSIVE','PHYSICAL_PROCESS_EVIDENCE_MISSING')
    keys=set(); services=set()
    for item in expected:
        if not isinstance(item,dict) or not integer(item.get('pid')) or item['pid']<=1 or not isinstance(item.get('startTicks'),str) or not item['startTicks'].isdigit() or item.get('service') not in ids or item.get('containerId')!=ids[item['service']]:
            return result('INCONCLUSIVE','PHYSICAL_IDENTITY_INVALID')
        key=(item['pid'],item['startTicks'])
        if key in keys:return result('INCONCLUSIVE','PHYSICAL_IDENTITY_DUPLICATED')
        keys.add(key);services.add(item['service'])
    if services!=set(ids):return result('INCONCLUSIVE','PHYSICAL_SERVICES_INCOMPLETE')
    proof={key:False for key in keys};unknown=False
    for sample in samples:
        if not isinstance(sample,dict):return result('INCONCLUSIVE','PHYSICAL_SAMPLE_INVALID')
        key=(sample.get('pid'),sample.get('startTicks'));begin=sample.get('startedNs');end=sample.get('finishedNs')
        if key not in proof or not integer(begin) or not integer(end) or end<begin or sample.get('status') not in ['alive','gone','reused','unknown']:
            return result('INCONCLUSIVE','PHYSICAL_SAMPLE_INVALID')
        if sample['status']=='alive' and begin>bound:return result('FAIL','PROCESS_ALIVE_AFTER_DEADLINE',pid=key[0],observedNs=begin,hardDeadlineNs=bound)
        if sample['status'] in ['gone','reused'] and end<=bound:proof[key]=True
        if sample['status']=='unknown':unknown=True
    if coverage.get('schemaVersion')!=1 or coverage.get('closedCleanly') is not True or coverage.get('project')!=case['project'] or not integer(coverage.get('startedAtNs')) or not integer(coverage.get('closedAtNs')) or coverage['startedAtNs']>=bound or coverage['closedAtNs']<bound or hashlib.sha256(log.encode()).hexdigest()!=coverage.get('logSha256'):
        return result('INCONCLUSIVE','EVENT_COVERAGE_INCOMPLETE')
    if physical.get('schemaVersion')!=1 or case.get('physicalIdentityComplete') is not True or physical.get('project')!=case['project'] or physical.get('identityComplete') is not True or physical.get('complete') is not True or physical.get('expected')!=case.get('physicalPids') or not integer(physical.get('startedAtNs')) or physical['startedAtNs']>=bound or not integer(physical.get('closedAtNs')) or physical['closedAtNs']<bound or unknown:
        return result('INCONCLUSIVE','PHYSICAL_COVERAGE_INCOMPLETE')
    for service,actions in lifecycle.items():
        if any(len(actions.get(action,[]))!=1 for action in ['create','start','die','destroy']):return result('INCONCLUSIVE','EVENT_LIFECYCLE_INCOMPLETE',service=service)
        create,start,die,destroy=(actions[action][0] for action in ['create','start','die','destroy'])
        if not coverage['startedAtNs']<=create<=start<=die<=destroy<=coverage['closedAtNs']:return result('INCONCLUSIVE','EVENT_LIFECYCLE_ORDER_INVALID')
        if any(not start<=kill<=die for kill in actions.get('kill',[])):return result('INCONCLUSIVE','EVENT_LIFECYCLE_ORDER_INVALID',service=service)
        if die>bound:return result('INCONCLUSIVE','DEATH_RECORDED_AFTER_DEADLINE',service=service,dieNs=die,hardDeadlineNs=bound)
    if not all(proof.values()):return result('INCONCLUSIVE','PROCESS_DEATH_NOT_PROVEN_WITHIN_BOUND')
    return result('PASS','ALL_OBSERVED_PROCESSES_ENDED_WITHIN_HARD_BOUND',hardDeadlineNs=bound,lifecycle=lifecycle)


def legacy_evaluate_hard_timeline(case,session,log,coverage,physical):
    try:
        return _evaluate_hard_timeline(case,session,log,coverage,physical)
    except (ControlError,KeyError,TypeError,ValueError,IndexError,AttributeError) as error:
        return {'status':'INCONCLUSIVE','reason':'MALFORMED_TIMELINE_EVIDENCE','error':type(error).__name__,'toleranceNs':0}


def evaluate_hard_timeline(case, session, log, coverage, physical):
    verdict = legacy_evaluate_hard_timeline(case, session, log, coverage, physical)
    if verdict['status'] != 'PASS':
        return verdict
    def incomplete(reason):
        return {'status': 'INCONCLUSIVE', 'reason': reason, 'toleranceNs': 0}
    try:
        force_ns = (session['hardDeadline'] - 60100) * 1000000
        injection = physical['injection']
        if not (physical['startedAtNs'] < injection['startedNs'] <= injection['confirmedAtNs'] < force_ns):
            return incomplete('OBSERVATION_OR_INJECTION_TOO_LATE')
        if injection.get('confirmed') is not True:
            return incomplete('FAULT_NOT_CONFIRMED')
        expected = physical['expected']
        if injection['identity'] not in expected or injection['identity']['service'] != 'collector':
            return incomplete('INJECTION_IDENTITY_UNVERIFIED')
        for identity in expected:
            samples = [sample for sample in physical['samples']
                       if (sample['pid'], sample['startTicks']) == (identity['pid'], identity['startTicks'])]
            previous = physical['startedAtNs']
            for sample in samples:
                if sample['startedNs'] < previous or sample['finishedNs'] - previous > 250000000:
                    return incomplete('PHYSICAL_SAMPLING_GAP')
                previous = sample['finishedNs']
            if physical['closedAtNs'] - previous > 250000000:
                return incomplete('PHYSICAL_SAMPLING_GAP')
        return verdict
    except (KeyError, TypeError, ValueError):
        return incomplete('OBSERVER_PROOF_INCOMPLETE')


def inject_observed_hard(root, case, session, data):
    # This function only injects a fault. It never calls the enforcement adapter.
    force_ns = (session['hardDeadline'] - 60100) * 1000000
    require(time.time_ns() < min(force_ns, session['plannedDeadline'] * 1000000),
            'INJECTION_WINDOW_MISSED', 'INCONCLUSIVE')
    workers = []
    for identity in data['expected']:
        if identity['service'] == 'collector':
            words = Path(f"/proc/{identity['pid']}/cmdline").read_bytes().decode().split('\0')
            if len(words) > 2 and words[1] == '/app/trading-core/services/trading-core/runtime/binance-dev/worker.mjs' and words[2] == 'collector':
                workers.append(identity)
    require(len(workers) == 1, 'INJECTION_IDENTITY_AMBIGUOUS', 'INCONCLUSIVE')
    identity = workers[0]
    data['injection'] = {'startedNs': time.time_ns(), 'identity': identity, 'confirmed': False}
    docker('exec', case['containerIds']['collector'], 'node', '-e', FREEZE_WORKER)
    sample = process_sample(identity)
    data['injection'].update({'confirmedAtNs': time.time_ns(), 'sample': sample,
                             'confirmed': sample['status'] == 'alive' and sample.get('state') in ['T', 't']})
    require(data['injection']['confirmed'] and data['injection']['confirmedAtNs'] < force_ns,
            'FAULT_NOT_CONFIRMED_BEFORE_ENFORCEMENT', 'INCONCLUSIVE')
    evidence(root, case, 'fault', data['injection'])


def timeline_from_files(root,case):
    folder=case_dir(root,case)
    try:
        session=json.loads((session_dir(root,case)/'control/session.json').read_text())
        consumed=json.loads((root/'ledger'/('authorization-'+case['authorization']['authorizationId']+'.json')).read_text())
        require(consumed == {**case['authorization'], 'consumedAt': session['consumedAt']},
                'SESSION_CONSUMPTION_IDENTITY_MISMATCH', 'INCONCLUSIVE')
        log=(folder/'docker-events.ndjson').read_bytes().decode('utf-8')
        coverage=json.loads((folder/'events-coverage.json').read_text())
        physical=json.loads((folder/'physical-observations.json').read_text())
        verdict=evaluate_hard_timeline(case,session,log,coverage,physical)
    except (OSError,ValueError,TypeError,KeyError,ControlError) as error:verdict={'status':'INCONCLUSIVE','reason':'TIMELINE_EVIDENCE_UNAVAILABLE','error':type(error).__name__,'toleranceNs':0}
    evidence(root,case,'hard-timeline',verdict)
    return verdict


def retain_hard_coverage(observer, observe_until):
    # A terminal mismatch must not shorten the independent observation contract.
    remaining = max(0, (observe_until - time.time_ns()) / 1000000000)
    end_mono = time.monotonic() + remaining
    while time.monotonic() < end_mono or time.time_ns() < observe_until:
        require(observer[1].is_alive(), 'OBSERVER_THREAD_LOST', 'INCONCLUSIVE')
        time.sleep(.05)


def verify_candidate_identity(workspace=WORKSPACE):
    manifest_path=workspace/'.instructions/provisioning/imp-16-r1/IDENTITY.json'
    identity=json.loads(manifest_path.read_text())
    require(identity.get('version')=='IMP-16-R1' and isinstance(identity.get('files'),list),'CANDIDATE_IDENTITY_INVALID')
    for item in identity['files']:
        relative=Path(item['path'])
        require(not relative.is_absolute() and '..' not in relative.parts,'CANDIDATE_IDENTITY_PATH_INVALID')
        source=workspace/relative
        require(source.is_file() and not source.is_symlink(),'CANDIDATE_FILE_MISSING')
        require(hashlib.sha256(source.read_bytes()).hexdigest()==item['sha256'],'CANDIDATE_IDENTITY_DRIFT:'+item['path'])
    return identity


def main(args):
    if args.action == 'self-test':
        a={'authorizationId':'a','runId':'r'}
        require((project(a).startswith('axodus-md-') and len(project(a))==34), ('CONTROL_FAILED_ORIGINAL_L168'))
        c={'project':project(a)}
        info={'Config':{'Labels':{'axodus.session':c['project'],'com.docker.compose.project':c['project'],'com.docker.compose.service':'collector'}}}
        require((ownership(info,c)=='collector'), ('CONTROL_FAILED_ORIGINAL_L171'))
        info['Config']['Labels']['axodus.session']='foreign'
        try: ownership(info,c)
        except ControlError: pass
        else: raise RuntimeError('FOREIGN_OWNER_ACCEPTED')
        print('PURE_SAFETY_CHECKS_PASS; no Docker or signals executed');return
    verify_candidate_identity()
    root=Path(args.root)
    if args.action == 'init':
        require((os.getuid()!=0 and root.is_absolute() and root.parent==Path('/var/tmp') and root.name.startswith('ax10-')), ('CONTROL_FAILED_ORIGINAL_L179'))
        require((root.resolve()==root), ('ROOT_NOT_CANONICAL'))
        root.mkdir(mode=0o700)
        (root/'cases').mkdir(mode=0o700)
        save(root/'operator-campaign.json',{'kind':'AXODUS_REQUALIFICATION_10','id':uuid.uuid4().hex,'uid':os.getuid(),'createdAt':iso()})
        print(root);return
    marker=root_checked(root)
    if args.action == 'preflight':
        require((call(['docker','context','show']).stdout.strip()=='default'), ('DEFAULT_LOCAL_CONTEXT_REQUIRED'))
        endpoint=call(['docker','context','inspect','default','--format','{{.Endpoints.docker.Host}}']).stdout.strip()
        require((endpoint=='unix:///var/run/docker.sock'), ('LOCAL_ENDPOINT_REQUIRED'))
        version=docker('version');info=docker('info','--format','{{json .ServerVersion}} {{json .CgroupVersion}} {{json .SecurityOptions}}')
        require(('"2"' in info), ('CGROUP_V2_REQUIRED'))
        require(('apparmor' in info and 'seccomp' in info), ('HOST_SECURITY_OPTIONS_MISSING'))
        require((not docker('ps','-q').strip()), ('ACTIVE_CONTAINERS_PRESENT: inspect workload; do not stop them'))
        require((hasattr(os,'pidfd_open') and hasattr(signal,'pidfd_send_signal')), ('PIDFD_SUPPORT_REQUIRED'))
        mem={k:int(v.split()[0])*1024 for k,v in (line.split(':',1) for line in Path('/proc/meminfo').read_text().splitlines()) if k in ['MemAvailable','MemTotal','SwapFree','SwapTotal']}
        require((mem['MemAvailable']>=2*1024**3), ('MEMORY_HEADROOM_LOW'))
        verify_candidate_identity()
        state_before={}
        for ident in docker('ps','-aq','--no-trunc').split():
            state_before[ident]=json.loads(docker('inspect',ident,'--format','{"id":{{json .Id}},"name":{{json .Name}},"image":{{json .Image}},"state":{{json .State.Status}}}'))
        value={'inventorySchema':1,'networkInventory':inventory_snapshot('network'),'volumeInventory':inventory_snapshot('volume'),'stateBefore':state_before,'observedAt':iso(),'dockerVersion':version,'dockerInfo':info,'memory':mem,'load':os.getloadavg(),'preexistingContainers':docker('ps','-a','--no-trunc','--format','{{json .}}'),'preexistingNetworks':docker('network','ls','--no-trunc','--format','{{json .}}'),'preexistingVolumes':docker('volume','ls','--format','{{json .}}'),'identity':'CANDIDATE_10_FILES_MATCH','note':'Operator must separately confirm no intensive training; this does not certify GPU idle.'}
        save(root/('preflight-'+uuid.uuid4().hex+'.json'),value)
        # A pointer contains only completion, not approval of execution.
        (root/'preflight-ready').write_text(iso());print(json.dumps(value));return
    require(((root/'preflight-ready').exists()), ('PREFLIGHT_REQUIRED'))
    if args.action == 'image-check':
        import importlib.util
        helper = WORKSPACE/'.instructions/runbooks/AXODUS-TRADING-REQUALIFICATION-10-image-check.py'
        spec = importlib.util.spec_from_file_location('candidate_image_check', helper)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        require(module.image_check(root, args.image) == 0, 'IMAGE_CHECK_NOT_PASS', 'INCONCLUSIVE')
        return
    if args.action == 'start':
        require((re.fullmatch('sha256:[a-f0-9]{64}',args.image)), ('CONTROL_FAILED_ORIGINAL_L235'))
        require(((root/('image-'+args.image.split(':')[1]+'.json')).exists()), ('IMAGE_CHECK_REQUIRED'))
        require((not (root/'active.json').exists()), ('SESSION_ACTIVE_OR_RECOVERY_REQUIRED'))
        require((not docker('ps','-q').strip()), ('ACTIVE_CONTAINER_OR_OTHER_WORKLOAD_PRESENT'))
        mode=args.mode;ident=mode+'-'+uuid.uuid4().hex;now=int(time.time()*1000)
        auth={'schemaVersion':'1','authorizationId':'auth-'+uuid.uuid4().hex,'runId':ident,'environment':'DEV','profile':'DEV_PUBLIC_DATA','authorityMode':'DEV_LOCAL','qualificationScope':'DEVELOPMENT_ONLY','issuedAt':iso(now-1000),'expiresAt':iso(now+(92100 if mode=='hard' else 150000)),'durationMs':30000}
        folder=root/'cases'/ident;folder.mkdir(mode=0o700);authfile=folder/'authorization.json';save(authfile,auth)
        case={'root':str(root),'authorization':auth,'project':project(auth),'mode':mode,'image':args.image,'createdAt':iso()}
        save(folder/'operator.json',case)
        replace_json(root/'latest.json',{'case':ident})
        # Start event observation before launching any session component.
        events_started_ns=time.time_ns()
        with (folder/'docker-events.ndjson').open('x') as log:
            events=subprocess.Popen([*DOCKER,'events','--filter','type=container','--filter','label=axodus.session='+case['project'],'--format','{{json .}}'],cwd=WORKSPACE,env=ENV,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
        case['eventsPid']=events.pid;case['eventsTicks']=ticks(events.pid);case['eventsStartedNs']=events_started_ns
        replace_json(folder/'operator.json',case)
        command=['node',str(RUNTIME/'supervisor.mjs'),'--offline-session',str(root),str(authfile),args.image]
        with (folder/'supervisor.log').open('x') as log:
            child=subprocess.Popen(command,cwd=WORKSPACE,env=ENV,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
        case['supervisorPid']=child.pid;case['supervisorTicks']=ticks(child.pid)
        replace_json(folder/'operator.json',case)
        print(json.dumps(case));return
    if args.action == 'audit':
        first=min(root.glob('preflight-*.json'),key=lambda path:path.stat().st_mtime)
        baseline=json.loads(first.read_text())
        networks=inventory_snapshot('network');volumes=inventory_snapshot('volume')
        comparisons={'networks':inventory_verdict(baseline.get('networkInventory'),networks),'volumes':inventory_verdict(baseline.get('volumeInventory'),volumes)}
        save(root/('inventory-audit-'+uuid.uuid4().hex+'.json'),{'observedAt':iso(),'beforeNetworks':baseline.get('networkInventory'),'beforeVolumes':baseline.get('volumeInventory'),'afterNetworks':networks,'afterVolumes':volumes,'inventoryComparisons':comparisons})
        for verdict in comparisons.values():require(verdict['status']=='PASS','DOCKER_INVENTORY_'+verdict['status'],verdict['status'])
        before=baseline['stateBefore']
        for ident,old in before.items():
            actual=json.loads(docker('inspect',ident,'--format','{"id":{{json .Id}},"name":{{json .Name}},"image":{{json .Image}},"state":{{json .State.Status}}}'))
            require((actual==old), ('PREEXISTING_CONTAINER_DRIFT_REQUIRES_REVIEW'))
        for entry in (root/'cases').glob('*/operator.json'):
            own=json.loads(entry.read_text())
            if own.get('mode')=='hard':
                verdict=timeline_from_files(root,own);require(verdict['status']=='PASS','HARD_TIMELINE_'+verdict['status'],verdict['status'])
            records=load_terminal_records(root,own)
            require_qualified_outcome(own,records)
            require((not containers(own)), ('OWNED_CONTAINER_REMAINS'))
            for role in ['supervisor','events','watchdog']:
                pid=own.get(role+'Pid');expected=own.get(role+'Ticks')
                if not pid:continue
                try:
                    state=Path(f'/proc/{pid}/stat').read_text().rsplit(')',1)[1].split()[0]
                    require((ticks(pid)!=expected or state=='Z'), ('OWNED_HOST_PROCESS_REMAINS'))
                except FileNotFoundError:pass
        require((not (root/'active.json').exists()), ('ACTIVE_LOCK_REMAINS'))
        require((not docker('ps','-aq','--filter','label=axodus.validation='+marker['id']).strip()), ('IMAGE_CHECK_CONTAINER_REMAINS'))
        target=root/('final-audit-'+uuid.uuid4().hex+'.json')
        save(target,{'observedAt':iso(),'preexistingContainersUnchanged':True,'ownedContainersAbsent':True,'hostProcessesExited':True,'networkInventoryAfter':networks,'volumeInventoryAfter':volumes,'inventoryComparisons':comparisons,'dataPreserved':True})
        for verdict in comparisons.values():require(verdict['status']=='PASS','DOCKER_INVENTORY_'+verdict['status'],verdict['status'])
        print(target);return
    case=current_case(root,args.case)
    if args.action == 'timeline':
        verdict=timeline_from_files(root,case);print(json.dumps(verdict))
        require(verdict['status']=='PASS','HARD_TIMELINE_'+verdict['status'],verdict['status']);return
    if args.action == 'inspect':
        records=running(root,case);observed={}
        for service,info in records.items():
            host=info['HostConfig'];ram=1073741824 if service=='collector' else 268435456;cpu=2 if service=='collector' else .5
            require((info.get('AppArmorProfile') not in ['',None,'unconfined']), ('APPARMOR_NOT_CONFINED'))
            require((host['NetworkMode']=='none' and host['ReadonlyRootfs'] and not host['Privileged']), ('CONTROL_FAILED_ORIGINAL_L282'))
            require((host['Memory']==ram and host['MemorySwap']==ram and host['PidsLimit']==32), ('CONTROL_FAILED_ORIGINAL_L283'))
            require((host['NanoCpus']==int(cpu*1e9) and 'ALL' in host['CapDrop'] and 'no-new-privileges:true' in host['SecurityOpt']), ('CONTROL_FAILED_ORIGINAL_L284'))
            require((info['Config']['User'].split(':')[0]!='0' and host['RestartPolicy']['Name']=='no'), ('CONTROL_FAILED_ORIGINAL_L285'))
            mount_verdict=service_mount_verdict(service,info.get('Mounts'))
            evidence(root,case,'mounts-'+service,mount_verdict)
            require(mount_verdict['status']=='PASS','MOUNTS_'+mount_verdict['status'],mount_verdict['status'])
            for mount in info['Mounts']:
                require((mount['Type']=='bind' and Path(mount['Source']).resolve().is_relative_to(session_dir(root,case)) and 'docker.sock' not in mount['Source']), ('CONTROL_FAILED_ORIGINAL_L290'))
            observed[service]={'inspect':info,'stats':docker('stats','--no-stream','--format','{{json .}}',info['Id']),'processes':docker('top',info['Id'],'-eo','pid,ppid,uid,comm')}
        c=records['collector'];probe=json.loads(docker('exec',c['Id'],'node','-e',NODE_INSPECT))
        checked_filesystem(root,case,'collector',probe)
        require((probe['uid']!=0 and probe['interfaces']==['lo']), ('CONTROL_FAILED_ORIGINAL_L293'))
        require((re.search(r'CapEff:\s*0+\b',probe['status']) and re.search(r'NoNewPrivs:\s*1',probe['status']) and re.search(r'Seccomp:\s*2',probe['status'])), ('CONTROL_FAILED_ORIGINAL_L294'))
        quota,period=map(int,probe['cpu'].split());require((quota/period<=2 and int(probe['memory'])<=1073741824 and int(probe['pids'])==32 and probe['swap']=='0'), ('CONTROL_FAILED_ORIGINAL_L295'))
        require((len(probe['route'].splitlines())==1), ('IP_ROUTE_PRESENT'))
        observed['collectorKernelProbe']=probe
        probe=json.loads(docker('exec',records['gateway']['Id'],'node','-e',GATEWAY_INSPECT))
        checked_filesystem(root,case,'gateway',probe)
        require((probe['uid']!=0 and probe['interfaces']==['lo']), ('CONTROL_FAILED_ORIGINAL_L299'))
        require((re.search(r'CapEff:\s*0+\b',probe['status']) and re.search(r'NoNewPrivs:\s*1',probe['status']) and re.search(r'Seccomp:\s*2',probe['status'])), ('CONTROL_FAILED_ORIGINAL_L300'))
        quota,period=map(int,probe['cpu'].split());require((quota/period<=.5 and int(probe['memory'])<=268435456 and int(probe['pids'])==32 and probe['swap']=='0'), ('CONTROL_FAILED_ORIGINAL_L301'))
        require((len(probe['route'].splitlines())==1), ('GATEWAY_IP_ROUTE_PRESENT'))
        observed['gatewayKernelProbe']=probe
        print(evidence(root,case,'isolation',observed));return
    if args.action == 'gateway-check':
        records=running(root,case)
        print(evidence(root,case,'gateway',{'observedAt':iso(),'results':json.loads(docker('exec',records['collector']['Id'],'node','-e',GATEWAY_CHECK))}));return
    if args.action == 'fault':
        require(args.kind != 'hard', 'USE_HARD_OBSERVED_ACTION', 'INCONCLUSIVE')
        records=running(root,case)
        if args.kind=='hard':capture_physical_pids(root,case,records)
        kind=args.kind;require((case['mode']==kind), ('SCENARIO_MISMATCH'))
        if kind=='supervisor':own_signal(case['supervisorPid'],case['supervisorTicks'],[str(RUNTIME/'supervisor.mjs'),str(root),str(case_dir(root,case)/'authorization.json')],signal.SIGKILL)
        elif kind=='watchdog':
            children=Path(f"/proc/{case['supervisorPid']}/task/{case['supervisorPid']}/children").read_text().split();matches=[]
            for item in children:
                try:
                    words=Path(f'/proc/{item}/cmdline').read_bytes().decode().split('\0')
                    if str(RUNTIME/'watchdog.mjs') in words and str(root) in words and case['authorization']['authorizationId'] in words:matches.append(int(item))
                except FileNotFoundError:pass
            require((len(matches)==1), ('WATCHDOG_IDENTITY_AMBIGUOUS'));pid=matches[0]
            own_signal(pid,ticks(pid),[str(RUNTIME/'watchdog.mjs'),str(root),case['authorization']['authorizationId']],signal.SIGKILL)
        elif kind=='storage':
            path=session_dir(root,case)/'artifacts'/'ax05-sparse-watchdog'
            with path.open('xb') as out:out.truncate(1879048192)
        elif kind=='collector':docker('kill','--signal','KILL',records['collector']['Id'])
        elif kind=='hard':docker('exec',records['collector']['Id'],'node','-e',FREEZE_WORKER)
        else:raise RuntimeError('UNKNOWN_FAULT')
        print(evidence(root,case,'fault',{'kind':kind,'injectedAt':iso()}));return
    if args.action in ['wait', 'hard-observed']:
        require((case['mode'] == 'hard') == (args.action == 'hard-observed'),
                'HARD_REQUIRES_COMBINED_OBSERVER', 'INCONCLUSIVE')
        observer = None
        session = None
        observe_until = None
        if case['mode'] == 'hard':
            records = running(root, case)
            capture_physical_pids(root, case, records)
            require(case['physicalIdentityComplete'], 'PHYSICAL_IDENTITY_INCOMPLETE', 'INCONCLUSIVE')
            session = json.loads((session_dir(root, case)/'control/session.json').read_text())
            require(session['authorization'] == case['authorization'] and session['project'] == case['project'],
                    'SESSION_IDENTITY_MISMATCH', 'INCONCLUSIVE')
            require(time.time_ns() < (session['hardDeadline'] - 60100) * 1000000,
                    'OBSERVER_WINDOW_MISSED', 'INCONCLUSIVE')
            force_at = session['hardDeadline'] - 60100
            require(0 < force_at - session['plannedDeadline'] < 5000,
                    'HARD_FIXTURE_PREEMPTED_BY_PLANNED_STOP', 'INCONCLUSIVE')
            observe_until = session['hardDeadline'] * 1000000 + 2000000000
            observer = start_physical_observer(case)
        try:
            if observer:
                inject_observed_hard(root, case, session, observer[2])
            end=time.monotonic()+max(50, (observe_until-time.time_ns())/1000000000+30 if observe_until else 50)
            path=session_dir(root,case)/'control/outcome.json'
            while time.monotonic()<end:
                if path.exists() and not containers(case):break
                time.sleep(.5)
            else:raise ControlError('INTERRUPTED_TIMEOUT: scoped recover required','INCONCLUSIVE')
            records=load_terminal_records(root,case);outcome=records['outcome'];terminal=records['terminal']
            require(not (root/'active.json').exists(),'ACTIVE_LOCK_REMAINS')
            require(outcome['result']==('COMPLETED' if case['mode']=='normal' else 'HARD_STOP' if case['mode']=='hard' else 'FAILED'),'WRONG_TERMINAL')
            verified=call(['node','--input-type=module','-e',VERIFY,str(RUNTIME/'session.mjs'),str(root),case['authorization']['authorizationId'],case['authorization']['runId']])
            proof=json.loads(verified.stdout)
            if case['mode']=='normal':require(proof.get('valid') is True and proof.get('integrity')=='COMPLETE' and proof.get('booksLive') is True and proof.get('hasTrades') is True and proof.get('normalTermination') is True,'NORMAL_ARTIFACT_PROOF_FAILED')
            time.sleep(2);require(not containers(case),'LATE_CONTAINER')
        finally:
            try:
                if observer:
                    retain_hard_coverage(observer, observe_until)
            finally:
                try:
                    stop_event_observer(root, case)
                finally:
                    if observer:
                        stop,thread,data=observer;stop.set();thread.join(timeout=2)
                        if thread.is_alive():data['complete']=False
                        replace_json(case_dir(root,case)/'physical-observations.json',data)
                        # Evaluate and persist physical evidence even if terminal checks raised.
                        timeline_from_files(root, case)
        physical=timeline_from_files(root,case) if case['mode']=='hard' else {'status':'NOT_APPLICABLE'}
        output=evidence(root,case,'result',{'outcome':outcome,'ledger':terminal,'integrity':proof,'resourceListEmptyTwice':True,'physicalTimeline':physical})
        print(output)
        if case['mode']=='hard':require(physical['status']=='PASS','HARD_TIMELINE_'+physical['status'],physical['status'])
        return
    if args.action == 'reuse':
        require((not (root/'active.json').exists() and (root/'ledger'/('terminal-'+case['authorization']['authorizationId']+'.json')).exists()), ('CONTROL_FAILED_ORIGINAL_L344'))
        expires=dt.datetime.fromisoformat(case['authorization']['expiresAt'].replace('Z','+00:00')).timestamp()
        require((expires>time.time()+1), ('INCONCLUSIVE_AUTH_EXPIRED: do not edit authorization; use fresh normal case'))
        cmd=['node',str(RUNTIME/'supervisor.mjs'),'--offline-session',str(root),str(case_dir(root,case)/'authorization.json'),case['image']]
        result=call(cmd,checked=False)
        require((result.returncode!=0 and 'EEXIST' in result.stderr and 'authorization-'+case['authorization']['authorizationId']+'.json' in result.stderr), ('CONTROL_FAILED_ORIGINAL_L349'))
        require((not containers(case) and not (root/'active.json').exists()), ('CONTROL_FAILED_ORIGINAL_L350'))
        print(evidence(root,case,'reuse',{'exitCode':result.returncode,'stdout':result.stdout,'stderr':result.stderr,'noNewSession':True}));return
    if args.action == 'recover':
        result=call(['node',str(RUNTIME/'supervisor.mjs'),'--recover',str(root),case['authorization']['authorizationId'],case['authorization']['runId'],case['image']],checked=False)
        evidence(root,case,'recovery-command',{'exitCode':result.returncode,'stdout':result.stdout,'stderr':result.stderr,'status':'UNVERIFIED'})
        records=load_terminal_records(root,case)
        case['_root']=root
        verdict=recovery_verdict(case,records,result.returncode,result.stdout,not containers(case),not (root/'active.json').exists())
        if verdict['sessionSuccess']:
            verified=call(['node','--input-type=module','-e',VERIFY,str(RUNTIME/'session.mjs'),str(root),case['authorization']['authorizationId'],case['authorization']['runId']])
            proof=json.loads(verified.stdout)
            require(proof.get('valid') is True and proof.get('integrity')=='COMPLETE' and proof.get('booksLive') is True and proof.get('hasTrades') is True and proof.get('normalTermination') is True and proof.get('receiptSha256')==records['outcome']['integrity'].get('receiptSha256'),'RECOVERY_ARTIFACT_PROOF_FAILED')
        try:own_signal(case['eventsPid'],case['eventsTicks'],['events','label=axodus.session='+case['project']],signal.SIGTERM)
        except (FileNotFoundError,ProcessLookupError):pass
        print(evidence(root,case,'recovery',{'verdict':verdict,'outcome':records['outcome'],'ledger':records['terminal']}));return
    raise RuntimeError('UNKNOWN_ACTION')

if __name__=='__main__':
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root');p.add_argument('--case',help='default: latest case in this campaign')
    subs=p.add_subparsers(dest='action',required=True)
    for name in ['self-test','init','preflight','inspect','gateway-check','wait','reuse','recover','audit','timeline','hard-observed']:subs.add_parser(name)
    image=subs.add_parser('image-check');image.add_argument('--image',required=True)
    start=subs.add_parser('start');start.add_argument('--image',required=True);start.add_argument('--mode',choices=['normal','supervisor','watchdog','storage','collector','hard'],required=True)
    fault=subs.add_parser('fault');fault.add_argument('--kind',choices=['supervisor','watchdog','storage','collector','hard'],required=True)
    args=p.parse_args()
    try:
        require((args.action=='self-test' or args.root), ('--root required'))
        main(args)
    except Exception as error:
        print(json.dumps({'status':getattr(error,'status','INCONCLUSIVE'),'error':str(error)}),file=sys.stderr)
        sys.exit(3 if getattr(error,'status','INCONCLUSIVE')=='INCONCLUSIVE' else 2)
