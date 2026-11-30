import importlib.util, json, os, tempfile, stat, unittest, hashlib
from pathlib import Path
from unittest import mock
ROOT=Path(__file__).resolve().parents[3]
HERE=Path(__file__).resolve().parent

def load(name,path):
 s=importlib.util.spec_from_file_location(name,path); m=importlib.util.module_from_spec(s);s.loader.exec_module(m);return m
op=load('candidate16r1',HERE/'AXODUS-TRADING-IMP-16-R1-operator.py')
fixture=load('fixture12',ROOT/'.instructions/provisioning/fix-12/test_operator.py')
verify=load('context16r1',HERE/'verify_context.py')

class Integration(unittest.TestCase):
 def test_historical_evidence_on_integrated_operator(self):
  manifest=json.loads((ROOT/'.instructions/provisioning/fix-14/SOURCE-MANIFEST.json').read_text())
  for label,status in [('AUTH08','FAIL'),('AUTH11R1','INCONCLUSIVE'),('AUTH13','PASS')]:
   with self.subTest(label=label):
    root=ROOT/'.instructions/provisioning/fix-14'/manifest[label]['root']; folder=root/'cases'/manifest[label]['caseId']
    case=json.loads((folder/'operator.json').read_bytes());session=json.loads((root/'sessions'/case['project']/'control/session.json').read_bytes())
    log=(folder/'docker-events.ndjson').read_bytes().decode('utf8'); coverage=json.loads((folder/'events-coverage.json').read_bytes()); physical=json.loads((folder/'physical-observations.json').read_bytes())
    value=op.evaluate_hard_timeline(case,session,log,coverage,physical)
    self.assertEqual(value['status'],status);self.assertEqual(value['toleranceNs'],0)
 def test_context_modes_under_umask(self):
  for mask in (0o022,0o077):
   with self.subTest(mask=oct(mask)),tempfile.TemporaryDirectory() as tmp:
    target=Path(tmp)/'build';previous=os.umask(mask)
    try:verify.extract(target)
    finally:os.umask(previous)
    self.assertEqual(stat.S_IMODE(target.stat().st_mode),0o700)
    self.assertNotEqual(os.getuid(),0)
    for path in target.rglob('*'):
     mode=stat.S_IMODE(path.stat().st_mode)
     if path.is_dir():
      self.assertEqual(mode,0o755);list(path.iterdir())
     else:
      self.assertTrue(mode&0o004, path);path.read_bytes()
    # The private root is intentionally accessible only to its owner; all COPY
    # descendants grant traversal/read to an unprivileged image user.
 def test_identity_detects_modification(self):
  with tempfile.TemporaryDirectory() as tmp:
   root=Path(tmp);d=root/'.instructions/provisioning/imp-16-r1';d.mkdir(parents=True)
   f=root/'sample';f.write_text('good')
   (d/'IDENTITY.json').write_text(json.dumps({'version':'IMP-16-R1','files':[{'path':'sample','sha256':hashlib.sha256(b'good').hexdigest()}]}))
   op.verify_candidate_identity(root);f.write_text('bad')
   with self.assertRaisesRegex(op.ControlError,'CANDIDATE_IDENTITY_DRIFT'):op.verify_candidate_identity(root)
 def test_entrypoints_call_shared_timeline(self):
  # Audit, explicit timeline, and hard-observed all call the same function;
  # the function calls the integrated evaluator directly.
  import inspect
  main=inspect.getsource(op.main); timeline=inspect.getsource(op.timeline_from_files)
  self.assertIn("if args.action == 'timeline':",main)
  self.assertIn("if args.action == 'audit':",main)
  self.assertIn("if args.action in ['wait', 'hard-observed']:",main)
  self.assertGreaterEqual(main.count('timeline_from_files(root,'),4)
  self.assertIn('verdict=evaluate_hard_timeline(case,session,log,coverage,physical)',timeline)
  self.assertIn('last_by_id',inspect.getsource(op._evaluate_hard_timeline))
 def test_timeline_entrypoint_invokes_integrated_evaluator(self):
  import types
  case,session,log,coverage,physical=fixture.fixture()
  with tempfile.TemporaryDirectory() as temp:
   root=Path(temp);case['root']=str(root);folder=root/'cases'/case['authorization']['runId'];folder.mkdir(parents=True)
   control=root/'sessions'/case['project']/'control';control.mkdir(parents=True);(root/'ledger').mkdir()
   (control/'session.json').write_text(json.dumps(session))
   (root/'ledger'/('authorization-'+case['authorization']['authorizationId']+'.json')).write_text(json.dumps({**case['authorization'],'consumedAt':session['consumedAt']}))
   (folder/'docker-events.ndjson').write_text(log);(folder/'events-coverage.json').write_text(json.dumps(coverage));(folder/'physical-observations.json').write_text(json.dumps(physical));(root/'preflight-ready').touch()
   with mock.patch.multiple(op,verify_candidate_identity=mock.Mock(),root_checked=mock.Mock(return_value={}),current_case=mock.Mock(return_value=case),evidence=mock.Mock()),mock.patch.object(op,'evaluate_hard_timeline',wraps=op.evaluate_hard_timeline) as evaluator:
    op.main(types.SimpleNamespace(action='timeline',root=str(root),case=None))
    self.assertEqual(evaluator.call_count,1)
 def test_audit_entrypoint_invokes_integrated_evaluator(self):
  import types
  case,session,log,coverage,physical=fixture.fixture()
  with tempfile.TemporaryDirectory() as temp:
   root=Path(temp);case['root']=str(root);folder=root/'cases'/case['authorization']['runId'];folder.mkdir(parents=True)
   control=root/'sessions'/case['project']/'control';control.mkdir(parents=True);(root/'ledger').mkdir()
   (control/'session.json').write_text(json.dumps(session));(folder/'operator.json').write_text(json.dumps(case))
   (root/'ledger'/('authorization-'+case['authorization']['authorizationId']+'.json')).write_text(json.dumps({**case['authorization'],'consumedAt':session['consumedAt']}))
   (folder/'docker-events.ndjson').write_text(log);(folder/'events-coverage.json').write_text(json.dumps(coverage));(folder/'physical-observations.json').write_text(json.dumps(physical));(root/'preflight-ready').touch()
   (root/'preflight-1.json').write_text(json.dumps({'networkInventory':{},'volumeInventory':{},'stateBefore':{}}))
   with mock.patch.multiple(op,verify_candidate_identity=mock.Mock(),root_checked=mock.Mock(return_value={'id':'fixture'}),inventory_snapshot=mock.Mock(return_value={}),inventory_verdict=mock.Mock(return_value={'status':'PASS'}),containers=mock.Mock(return_value={}),docker=mock.Mock(return_value=''),load_terminal_records=mock.Mock(return_value={'outcome':{'result':'HARD_STOP'}}),evidence=mock.Mock()),mock.patch.object(op,'evaluate_hard_timeline',wraps=op.evaluate_hard_timeline) as evaluator:
    op.main(types.SimpleNamespace(action='audit',root=str(root),case=None))
    self.assertEqual(evaluator.call_count,1)
 def test_hard_observed_uses_integrated_timeline(self):
  import types
  case,session,log,coverage,physical=fixture.fixture();case['physicalIdentityComplete']=True
  clock=[4000000000]; stopped=[False]
  thread=types.SimpleNamespace(is_alive=lambda:not stopped[0],join=lambda timeout:None)
  stop=types.SimpleNamespace(set=lambda:stopped.__setitem__(0,True))
  with tempfile.TemporaryDirectory() as temp:
   root=Path(temp);case['root']=str(root);folder=root/'cases'/case['authorization']['runId'];folder.mkdir(parents=True)
   control=root/'sessions'/case['project']/'control';control.mkdir(parents=True);(root/'ledger').mkdir()
   (control/'session.json').write_text(json.dumps(session));(control/'outcome.json').write_text('{}');(root/'preflight-ready').touch()
   (root/'ledger'/('authorization-'+case['authorization']['authorizationId']+'.json')).write_text(json.dumps({**case['authorization'],'consumedAt':session['consumedAt']}))
   (folder/'docker-events.ndjson').write_text(log);(folder/'events-coverage.json').write_text(json.dumps(coverage));(folder/'physical-observations.json').write_text(json.dumps(physical))
   def sleep(seconds):clock[0]+=int(seconds*1000000000)
   records={'session':session,'outcome':{'result':'HARD_STOP'},'terminal':{}}
   with mock.patch.multiple(op,verify_candidate_identity=mock.Mock(),root_checked=mock.Mock(return_value={}),current_case=mock.Mock(return_value=case),running=mock.Mock(return_value={}),capture_physical_pids=mock.Mock(),start_physical_observer=mock.Mock(return_value=(stop,thread,physical)),inject_observed_hard=mock.Mock(),containers=mock.Mock(return_value={}),load_terminal_records=mock.Mock(return_value=records),call=mock.Mock(return_value=types.SimpleNamespace(stdout='{}')),stop_event_observer=mock.Mock(),replace_json=mock.Mock(),evidence=mock.Mock(return_value='fixture')),mock.patch.object(op.time,'time_ns',side_effect=lambda:clock[0]),mock.patch.object(op.time,'sleep',side_effect=sleep),mock.patch.object(op.time,'monotonic',side_effect=lambda:clock[0]/1000000000),mock.patch.object(op,'evaluate_hard_timeline',wraps=op.evaluate_hard_timeline) as evaluator:
    op.main(types.SimpleNamespace(action='hard-observed',root=str(root),case=None))
    self.assertGreaterEqual(evaluator.call_count,1)

if __name__=='__main__':unittest.main(verbosity=2)
