"""Versioned offline reassessment of byte-verified copies. No Docker or native tools."""
import hashlib
import json
from pathlib import Path
import sys
import evaluator
import validator_baseline

FOLDER=Path(__file__).resolve().parent

def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()

def evaluate_snapshot(label,metadata):
    root=FOLDER/metadata['root'];folder=root/'cases'/metadata['caseId']
    case=json.loads((folder/'operator.json').read_bytes())
    session=json.loads((root/'sessions'/case['project']/'control/session.json').read_bytes())
    raw=(folder/'docker-events.ndjson').read_bytes();log=raw.decode('utf-8')
    coverage=json.loads((folder/'events-coverage.json').read_bytes())
    physical=json.loads((folder/'physical-observations.json').read_bytes())
    inputs=(case,session,log,coverage,physical)
    baseline=validator_baseline.evaluate_hard_timeline(*inputs)
    candidate=evaluator.evaluate_hard_timeline(*inputs)
    inversions=[];previous=None
    for number,line in enumerate(log.splitlines(),1):
        event=json.loads(line)
        if event.get('Action') not in ['create','start','die','destroy','restart','kill','pause','unpause']:continue
        value={'line':number,'timestampNs':event['timeNano'],'identity':event['Actor']['ID'],'action':event['Action']}
        if previous and value['timestampNs']<previous['timestampNs']:
            inversions.append({'previous':previous,'current':value,'deltaNs':value['timestampNs']-previous['timestampNs'],'distinctIdentities':value['identity']!=previous['identity']})
        previous=value
    return {'label':label,'evaluatorVersion':evaluator.EVALUATOR_VERSION,'baseline':baseline,'candidate':candidate,
            'rawLogSha256':hashlib.sha256(raw).hexdigest(),'coverageHashMatchesRaw':hashlib.sha256(raw).hexdigest()==coverage['logSha256'],
            'deliveryInversions':inversions,'sampleCount':len(physical['samples']),'identities':len(physical['expected']),
            'hardDeadline':session['hardDeadline'],'coverageBeyondDeadlineMs':{'events':(coverage['closedAtNs']-session['hardDeadline']*1000000)/1000000,'physical':(physical['closedAtNs']-session['hardDeadline']*1000000)/1000000}}

if __name__=='__main__':
    assert sys.flags.optimize==0
    manifest=json.loads((FOLDER/'SOURCE-MANIFEST.json').read_text())
    files=[item for label,value in manifest.items() if label!='recoverySupplemental' for item in value['files']]+manifest['recoverySupplemental']
    for item in files:assert digest(FOLDER/item['path'])==item['sha256']
    results={label:evaluate_snapshot(label,manifest[label]) for label in ['AUTH08','AUTH11R1','AUTH13']}
    root=FOLDER/manifest['AUTH13']['root'];case=json.loads((root/'cases'/manifest['AUTH13']['caseId']/'operator.json').read_bytes())
    control=root/'sessions'/case['project']/'control'
    outcome=json.loads((control/'outcome.json').read_bytes())
    terminal=json.loads((root/'ledger'/('terminal-'+case['authorization']['authorizationId']+'.json')).read_bytes())
    recoveries=[json.loads((FOLDER/item['path']).read_bytes()) for item in manifest['recoverySupplemental']]
    for recovery in recoveries:
        assert recovery['verdict']['status']=='PASS_RECOVERY'
        assert recovery['outcome']==outcome and recovery['ledger']==terminal
    for item in files:assert digest(FOLDER/item['path'])==item['sha256']
    artifact={'version':'FIX-14-R1','canonicalArchiveSha256':manifest['AUTH13']['archiveSha256'],
              'evaluatorSha256':digest(FOLDER/'evaluator.py'),'results':results,'originalCopyHashesUnchanged':True,
              'AUTH13Terminal':outcome,'AUTH13Ledger':terminal,'recoverySupplementalVerified':len(recoveries),
              'newNativeRunPerformed':False}
    with (FOLDER/'REASSESSMENT-FIX14-R1.json').open('x') as output:output.write(json.dumps(artifact,indent=2)+'\n')
    print(json.dumps({label:{'baseline':value['baseline'],'candidate':value['candidate']} for label,value in results.items()},indent=2))
