"""Synthetic evidence only. Original snapshots are never mutated."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import unittest
import evaluator
import validator_baseline

WORKSPACE=Path(__file__).resolve().parents[3]
spec=importlib.util.spec_from_file_location('fixture12',WORKSPACE/'.instructions/provisioning/fix-12/test_operator.py')
fixture12=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture12)

class EvaluatorTests(unittest.TestCase):
    def setUp(self):self.data=list(fixture12.fixture())
    def run_candidate(self):return evaluator.evaluate_hard_timeline(*self.data)
    def events(self):return [json.loads(line) for line in self.data[2].splitlines()]
    def replace_events(self,events,separator='\n'):
        self.data[2]=separator.join(json.dumps(event) for event in events)+separator
        self.data[3]['logSha256']=hashlib.sha256(self.data[2].encode()).hexdigest()
    def concurrent_kills(self,delta=9950):
        events=self.events();kills=[]
        for index,service in enumerate(self.data[0]['containerIds']):
            event=copy.deepcopy(next(x for x in events if x['Action']=='start' and x['Actor']['Attributes']['com.docker.compose.service']==service))
            event['Action']='kill';event['timeNano']=31400000000+(delta if index==0 else 0);kills.append(event)
        self.replace_events(events[:4]+kills+events[4:])
    def test_concurrent_cross_identity_inversion(self):
        self.concurrent_kills()
        self.assertEqual(validator_baseline.evaluate_hard_timeline(*self.data)['reason'],'EVENT_TIME_OR_ATTRIBUTES_INVALID')
        self.assertEqual(self.run_candidate()['status'],'PASS')
    def test_equal_timestamps(self):
        self.concurrent_kills(0);self.assertEqual(self.run_candidate()['status'],'PASS')
    def test_cross_identity_order_does_not_change_result(self):
        self.concurrent_kills();a=self.run_candidate();events=self.events();events[4],events[5]=events[5],events[4];self.replace_events(events)
        self.assertEqual(self.run_candidate(),a)
    def test_same_identity_time_reversal(self):
        events=self.events();events[2]['timeNano']=999999999;self.replace_events(events)
        self.assertEqual(self.run_candidate()['reason'],'EVENT_IDENTITY_TIME_ORDER_INVALID')
    def test_kill_after_death_is_causally_invalid(self):
        events=self.events();event=copy.deepcopy(events[4]);event['Action']='kill';event['timeNano']+=1
        events.insert(6,event);self.replace_events(events)
        self.assertEqual(self.run_candidate()['status'],'INCONCLUSIVE')
    def test_invalid_timestamp(self):
        for invalid in [-1,True,3.5,None]:
            with self.subTest(invalid=invalid):
                events=self.events();events[0]['timeNano']=invalid;self.replace_events(events)
                self.assertEqual(self.run_candidate()['reason'],'EVENT_TIME_OR_ATTRIBUTES_INVALID')
    def test_invalid_attributes(self):
        events=self.events();events[0]['Actor']['Attributes']=[];self.replace_events(events)
        self.assertEqual(self.run_candidate()['reason'],'EVENT_TIME_OR_ATTRIBUTES_INVALID')
    def test_missing_ownership(self):
        events=self.events();events[0]['Actor']['Attributes']={};self.replace_events(events)
        self.assertEqual(self.run_candidate()['reason'],'EVENT_OWNERSHIP_UNVERIFIED')
    def test_wrong_identity_fails(self):
        events=self.events();events[0]['Actor']['ID']='f'*64;self.replace_events(events)
        self.assertEqual(self.run_candidate()['status'],'FAIL')
    def test_incomplete_coverage(self):
        self.data[3]['closedAtNs']=self.data[1]['hardDeadline']*1000000-1
        self.assertEqual(self.run_candidate()['status'],'INCONCLUSIVE')
    def test_raw_hash_mismatch(self):
        self.data[2]=self.data[2].replace('{"Type"','{ "Type"',1);self.assertEqual(self.run_candidate()['reason'],'EVENT_COVERAGE_INCOMPLETE')
    def test_raw_crlf_hash_preserved(self):
        self.replace_events(self.events(),'\r\n');original=self.data[2]
        self.assertEqual(self.run_candidate()['status'],'PASS');self.assertEqual(self.data[2],original)
    def test_alive_one_nanosecond_after_deadline_fails(self):
        identity=self.data[4]['expected'][0];bound=self.data[1]['hardDeadline']*1000000
        self.data[4]['samples'].append({**identity,'status':'alive','startedNs':bound+1,'finishedNs':bound+1})
        result=self.run_candidate();self.assertEqual(result['status'],'FAIL');self.assertEqual(result['toleranceNs'],0)
    def test_death_before_bound_passes(self):self.assertEqual(self.run_candidate()['status'],'PASS')
    def test_adverse_restart_is_preserved(self):
        events=self.events();event=copy.deepcopy(events[2]);event['Action']='restart';events.insert(3,event);self.replace_events(events)
        self.assertEqual(self.run_candidate()['status'],'FAIL')
    def test_no_input_mutations(self):
        self.concurrent_kills();before=copy.deepcopy(self.data);self.run_candidate();self.assertEqual(self.data,before)
    def test_physical_gap_stays_inconclusive(self):
        physical=self.data[-1];physical['samples']=[x for x in physical['samples'] if not 5000000000<x['startedNs']<6000000000]
        self.assertEqual(self.run_candidate()['reason'],'PHYSICAL_SAMPLING_GAP')


class HistoricalRegressionTests(unittest.TestCase):
    def evaluate(self,label):
        import reevaluate
        folder=Path(__file__).resolve().parent
        manifest=json.loads((folder/'SOURCE-MANIFEST.json').read_text())
        return reevaluate.evaluate_snapshot(label,manifest[label])
    def test_auth08_remains_fail(self):
        result=self.evaluate('AUTH08')
        self.assertEqual(result['baseline'],result['candidate'])
        self.assertEqual(result['candidate']['reason'],'PROCESS_ALIVE_AFTER_DEADLINE')
    def test_auth11r1_remains_inconclusive(self):
        result=self.evaluate('AUTH11R1')
        self.assertEqual(result['baseline'],result['candidate'])
        self.assertEqual(result['candidate']['reason'],'EVENT_COVERAGE_INCOMPLETE')
    def test_auth13_verified_copy_reassessment(self):
        result=self.evaluate('AUTH13')
        self.assertEqual(result['baseline']['reason'],'EVENT_TIME_OR_ATTRIBUTES_INVALID')
        self.assertEqual(result['candidate']['status'],'PASS')
        self.assertTrue(result['coverageHashMatchesRaw'])
        self.assertEqual(result['deliveryInversions'][0]['deltaNs'],-9950)
        self.assertTrue(all(value>=2000 for value in result['coverageBeyondDeadlineMs'].values()))

if __name__=='__main__':unittest.main()
