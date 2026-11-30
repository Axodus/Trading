"""Offline evidence fixtures and native entrypoint orchestration. No Docker or signals."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import types
import unittest
from unittest import mock

WORKSPACE = Path(__file__).resolve().parents[3]
PATH = WORKSPACE/'.instructions/runbooks/AXODUS-TRADING-HARD-QUALIFICATION-12-operator.py'
spec = importlib.util.spec_from_file_location('candidate10', PATH)
api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api)

def fixture():
    auth = {'authorizationId':'unit','runId':'hard-'+'a'*32,'durationMs':30000,
            'expiresAt':'1970-01-01T00:01:32.100Z'}
    case = {'project':api.project(auth),'mode':'hard','authorization':auth,
            'containerIds':{'collector':'1'*64,'gateway':'2'*64},'physicalIdentityComplete':True}
    session = {'project':case['project'],'mode':'OFFLINE_FIXTURE','authorization':auth,
               'consumedAt':'1970-01-01T00:00:00Z','plannedDeadline':30000,'hardDeadline':92100}
    expected = [{'pid':101+i,'startTicks':str(700+i),'service':service,'containerId':ident}
                for i,(service,ident) in enumerate(case['containerIds'].items())]
    case['physicalPids'] = expected
    events = []
    for service,ident in case['containerIds'].items():
        for action,ns in [('create',1000000000),('start',1100000000),('die',31500000000),('destroy',31600000000)]:
            events.append({'Type':'container','Action':action,'timeNano':ns,'Actor':{'ID':ident,
              'Attributes':{'axodus.session':case['project'],'com.docker.compose.project':case['project'],
                            'com.docker.compose.service':service}}})
    events.sort(key=lambda item:item['timeNano'])
    log='\n'.join(json.dumps(item) for item in events)+'\n'
    coverage={'schemaVersion':1,'project':case['project'],'startedAtNs':0,
              'closedAtNs':94100000000,'closedCleanly':True,'logSha256':hashlib.sha256(log.encode()).hexdigest()}
    physical={'schemaVersion':1,'project':case['project'],'expected':expected,'identityComplete':True,
              'complete':True,'startedAtNs':2000000000,'closedAtNs':94100000000,
              'injection':{'startedNs':3000000000,'confirmedAtNs':3100000000,'confirmed':True,'identity':expected[0]},
              'samples':[]}
    for ns in range(2000000000,94100000001,50000000):
        for identity in expected:
            physical['samples'].append({**identity,'status':'gone' if ns>=31500000000 else 'alive',
                                        'startedNs':ns,'finishedNs':ns})
    return case,session,log,coverage,physical

class TimelineTests(unittest.TestCase):
    def setUp(self):self.data=fixture()
    def verdict(self):return api.evaluate_hard_timeline(*self.data)
    def test_extinction_before_deadline(self):self.assertEqual(self.verdict()['status'],'PASS')
    def test_alive_one_nanosecond_after_deadline_fails(self):
        physical=self.data[-1];identity=physical['expected'][0]
        physical['samples'].append({**identity,'status':'alive','startedNs':92100000001,'finishedNs':92100000001})
        verdict=self.verdict();self.assertEqual(verdict['status'],'FAIL');self.assertEqual(verdict['toleranceNs'],0)
    def test_gap_is_inconclusive(self):
        p=self.data[-1];p['samples']=[s for s in p['samples'] if not 5000000000<s['startedNs']<6000000000]
        self.assertEqual(self.verdict()['reason'],'PHYSICAL_SAMPLING_GAP')
    def test_unknown_is_inconclusive(self):
        self.data[-1]['samples'][100]['status']='unknown'
        self.assertEqual(self.verdict()['status'],'INCONCLUSIVE')
    def test_identity_mismatch_is_inconclusive(self):
        self.data[-1]['expected'][0]['containerId']='f'*64
        self.assertEqual(self.verdict()['status'],'INCONCLUSIVE')
    def test_late_observation_is_inconclusive(self):
        self.data[-1]['startedAtNs']=4000000000
        self.assertEqual(self.verdict()['status'],'INCONCLUSIVE')
    def test_late_injection_is_inconclusive(self):
        self.data[-1]['injection']['confirmedAtNs']=33000000000
        self.assertEqual(self.verdict()['status'],'INCONCLUSIVE')
    def test_early_close_is_inconclusive(self):
        self.data[-1]['closedAtNs']=91000000000
        self.assertEqual(self.verdict()['status'],'INCONCLUSIVE')
    def test_unconfirmed_injection_is_inconclusive(self):
        self.data[-1]['injection']['confirmed']=False
        self.assertEqual(self.verdict()['status'],'INCONCLUSIVE')
    def test_legacy_evaluator_preserved(self):
        original=WORKSPACE/'.instructions/runbooks/AXODUS-TRADING-NATIVE-HOST-VALIDATION-05-R2-operator.py'
        s=importlib.util.spec_from_file_location('historical',original);module=importlib.util.module_from_spec(s);s.loader.exec_module(module)
        import inspect
        self.assertEqual(inspect.getsource(api._evaluate_hard_timeline),inspect.getsource(module._evaluate_hard_timeline))

class NativeFlowTests(unittest.TestCase):
    def test_cleanup_failed_recovery_is_separate_and_preserves_terminal(self):
        import datetime as dt
        auth={'authorizationId':'unit','runId':'hard-'+'a'*32,'durationMs':30000,
              'expiresAt':'1970-01-01T00:01:32.100Z','environment':'DEV','profile':'DEV_PUBLIC_DATA',
              'authorityMode':'DEV_LOCAL','qualificationScope':'DEVELOPMENT_ONLY'}
        case={'project':api.project(auth),'mode':'hard','authorization':auth}
        consumed={**auth,'consumedAt':'1970-01-01T00:00:00Z'}
        session={'schemaVersion':'1','mode':'OFFLINE_FIXTURE','authorization':auth,'project':case['project'],
                 'token':'token','consumedAt':consumed['consumedAt'],'plannedDeadline':30000,'hardDeadline':92100}
        stopped='1970-01-01T00:00:40Z'
        outcome={'schemaVersion':'1','project':case['project'],'token':'token','mode':'OFFLINE_FIXTURE',
                 'reason':'HARD_STOP','result':'CLEANUP_FAILED','integrity':{'integrity':'PARTIAL'},
                 'cleanup':False,'cleanupError':'removal in progress','stoppedAt':stopped,
                 'enforcement':{'status':'FAILED'}}
        terminal={'authorizationId':auth['authorizationId'],'runId':auth['runId'],'result':'CLEANUP_FAILED',
                  'profile':auth['profile'],'authorityMode':auth['authorityMode'],
                  'qualificationScope':auth['qualificationScope'],'stoppedAt':stopped}
        run={'authorizationId':auth['authorizationId'],'runId':auth['runId']}
        records={'session':session,'consumed':consumed,'run':run,'terminal':terminal,'outcome':outcome}
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);case['_root']=root
            control=root/'sessions'/case['project']/'control';control.mkdir(parents=True)
            ledger=root/'ledger';ledger.mkdir()
            files={control/'outcome.json':outcome,
                   ledger/('authorization-'+auth['authorizationId']+'.json'):consumed,
                   ledger/('run-'+auth['runId']+'.json'):run,
                   ledger/('terminal-'+auth['authorizationId']+'.json'):terminal}
            hashes={}
            for path,value in files.items():
                raw=json.dumps(value).encode();path.write_bytes(raw);hashes[str(path)]=hashlib.sha256(raw).hexdigest()
            (control/'session.json').write_text(json.dumps(session))
            receipt={'project':case['project'],'token':'token','recoveryResult':'PASS_RECOVERY',
                     'resourcesAbsent':True,'terminalPreserved':True,'originalSessionResult':'CLEANUP_FAILED',
                     'protectedSha256':hashes}
            (control/'recovery-one.json').write_text(json.dumps(receipt))
            verdict=api.recovery_verdict(case,records,1,json.dumps(outcome),True,True)
            self.assertEqual(verdict['status'],'PASS_RECOVERY')
            self.assertFalse(verdict['sessionSuccess']);self.assertEqual(verdict['originalQualification'],'REJECTED')
            with self.assertRaisesRegex(api.ControlError,'SESSION_NOT_QUALIFIED'):
                api.require_qualified_outcome(case,records)
            (control/'outcome.json').write_text(json.dumps({**outcome,'reason':'changed'}))
            with self.assertRaisesRegex(api.ControlError,'RECOVERY_TERMINAL_OR_LEDGER_CHANGED'):
                api.recovery_verdict(case,records,1,json.dumps(outcome),True,True)

    def test_first_sample_precedes_thread_start(self):
        case,*_=fixture();events=[]
        thread=mock.Mock()
        thread.start.side_effect=lambda:events.append('thread-start')
        with mock.patch.object(api,'process_sample',side_effect=lambda item:events.append('sample') or item),mock.patch.object(api.threading,'Thread',return_value=thread):
            api.start_physical_observer(case)
        self.assertEqual(events,['sample','sample','thread-start'])
    def test_injection_requires_kernel_stop_of_exact_identity(self):
        case,session,*_,physical=fixture();identity=physical['expected'][0]
        clock=iter([4000000000,4100000000,4200000000])
        with mock.patch.object(api.time,'time_ns',side_effect=lambda:next(clock)), mock.patch.object(Path,'read_bytes',return_value=b'node\0/app/trading-core/services/trading-core/runtime/binance-dev/worker.mjs\0collector\0'),mock.patch.object(api,'docker') as docker,mock.patch.object(api,'process_sample',return_value={**identity,'status':'alive','state':'T'}),mock.patch.object(api,'evidence'):
            api.inject_observed_hard(Path('/unused'),case,session,physical)
        docker.assert_called_once();self.assertTrue(physical['injection']['confirmed'])
    def run_flow(self, terminal='HARD_STOP'):
        case,session,*_=fixture();events=[];clock=[4000000000];stopped=[False]
        thread=types.SimpleNamespace(is_alive=lambda:not stopped[0],join=lambda timeout:None)
        stop=types.SimpleNamespace(set=lambda:stopped.__setitem__(0,True))
        data={'complete':True}
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);case['root']=str(root)
            (root/'preflight-ready').touch()
            folder=root/'sessions'/case['project']/'control';folder.mkdir(parents=True)
            (folder/'session.json').write_text(json.dumps(session));(folder/'outcome.json').touch()
            def inject(*args):events.append('inject');data['injection']={'confirmed':True}
            def sample(*args):events.append('observe');return stop,thread,data
            def sleep(seconds):clock[0]+=int(seconds*1000000000)
            def stop_events(*args):events.append(('close',clock[0]))
            def timeline(*args):events.append(('evaluated',clock[0]));return {'status':'PASS'}
            records={'session':session,'outcome':{'result':terminal},'terminal':{}}
            with mock.patch.multiple(api,root_checked=mock.Mock(return_value={}),current_case=mock.Mock(return_value=case),running=mock.Mock(return_value={}),capture_physical_pids=mock.Mock(),start_physical_observer=sample,inject_observed_hard=inject,containers=mock.Mock(return_value={}),load_terminal_records=mock.Mock(return_value=records),call=mock.Mock(return_value=types.SimpleNamespace(stdout='{}')),stop_event_observer=stop_events,replace_json=mock.Mock(),timeline_from_files=timeline,evidence=mock.Mock(return_value='fixture')),mock.patch.object(api.time,'time_ns',side_effect=lambda:clock[0]),mock.patch.object(api.time,'sleep',side_effect=sleep),mock.patch.object(api.time,'monotonic',side_effect=lambda:clock[0]/1000000000):
                if terminal == 'HARD_STOP':
                    api.main(types.SimpleNamespace(action='hard-observed',root=str(root),case=None))
                else:
                    with self.assertRaisesRegex(api.ControlError, 'WRONG_TERMINAL'):
                        api.main(types.SimpleNamespace(action='hard-observed',root=str(root),case=None))
            self.assertEqual(events[:2],['observe','inject'])
            self.assertGreaterEqual(events[-1][1],94100000000)
            self.assertEqual(session['hardDeadline'],92100)
            self.assertEqual(records['outcome']['result'],terminal)
            self.assertTrue(any(isinstance(event,tuple) and event[0]=='evaluated' for event in events))

    def test_combined_entrypoint_keeps_observer_through_bound(self):
        self.run_flow()
    def test_unexpected_early_terminal_still_retains_full_coverage(self):
        self.run_flow('FAILED')
    def test_physical_evaluation_does_not_require_terminal(self):
        case,session,log,coverage,physical=fixture()
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);case['root']=str(root)
            folder=root/'cases'/case['authorization']['runId'];folder.mkdir(parents=True)
            control=root/'sessions'/case['project']/'control';control.mkdir(parents=True)
            (control/'session.json').write_text(json.dumps(session))
            (root/'ledger').mkdir()
            (root/'ledger'/('authorization-'+case['authorization']['authorizationId']+'.json')).write_text(json.dumps({**case['authorization'],'consumedAt':session['consumedAt']}))
            (folder/'docker-events.ndjson').write_text(log)
            (folder/'events-coverage.json').write_text(json.dumps(coverage))
            (folder/'physical-observations.json').write_text(json.dumps(physical))
            with mock.patch.object(api,'load_terminal_records',side_effect=AssertionError('terminal dependency')),mock.patch.object(api,'evidence'):
                result=api.timeline_from_files(root,case)
            self.assertEqual(result['status'],'PASS')

if __name__=='__main__':unittest.main()
