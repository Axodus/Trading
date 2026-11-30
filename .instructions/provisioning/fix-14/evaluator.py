"""FIX-14-R1 independent offline evaluator. No Docker, signals or runtime imports."""
import datetime as dt
import hashlib
import json
import re

class ControlError(RuntimeError):
    def __init__(self, code, status='FAIL'):
        super().__init__(code)
        self.status = status


def require(condition, code, status='FAIL'):
    if not condition:
        raise ControlError(str(code), status)


def instant_ns(value):
    require(isinstance(value,str),'TERMINAL_TIME_MISSING','INCONCLUSIVE')
    try:
        parsed=dt.datetime.fromisoformat(value.replace('Z','+00:00'))
        require(parsed.utcoffset() is not None,'TERMINAL_TIME_WITHOUT_ZONE','INCONCLUSIVE')
        delta=parsed-dt.datetime(1970,1,1,tzinfo=dt.timezone.utc)
        return (delta.days*86400+delta.seconds)*1000000000+delta.microseconds*1000
    except (ValueError,TypeError,OverflowError):raise ControlError('TERMINAL_TIME_INVALID','INCONCLUSIVE')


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

EVALUATOR_VERSION = "FIX-14-R1"
