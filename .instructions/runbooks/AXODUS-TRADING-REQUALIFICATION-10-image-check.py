"""IMAGE-07 revision of R2 image-check only. Never pulls, builds or starts a session."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import uuid

sys.dont_write_bytecode = True
ORIGINAL = Path(__file__).with_name('AXODUS-TRADING-REQUALIFICATION-10-operator.py')
ORIGINAL_SHA256 = 'a8ada18519787c0a9c01dd85e70b13bd3effe59c3d1489a8c652cd38b76279cd'
if hashlib.sha256(ORIGINAL.read_bytes()).hexdigest() != ORIGINAL_SHA256:
    raise RuntimeError('ORIGINAL_R2_IDENTITY_DRIFT')
spec = importlib.util.spec_from_file_location('preserved_r2', ORIGINAL)
r2 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r2)


def command(argv):
    """Retain the original command result, including partial timeout output."""
    try:
        p = r2.call([*r2.DOCKER, *argv], checked=False)
        return {'argv': argv, 'exitCode': p.returncode, 'stdout': p.stdout, 'stderr': p.stderr, 'error': None}
    except Exception as e:
        def text(v):
            return v.decode(errors='replace') if isinstance(v, bytes) else v or ''
        return {'argv': argv, 'exitCode': None, 'stdout': text(getattr(e, 'stdout', '')),
                'stderr': text(getattr(e, 'stderr', '')), 'error': type(e).__name__ + ':' + str(e)}


def successful(result):
    return result['exitCode'] == 0 and result['error'] is None


def presence(name, commands):
    # A successful structured daemon response is mandatory to certify absence.
    result = command(['container', 'ls', '--all', '--no-trunc', '--filter', 'name=^/'+name+'$', '--format', '{{json .}}'])
    commands.append(result)
    r2.require(successful(result), 'CONTAINER_INVENTORY_UNAVAILABLE', 'INCONCLUSIVE')
    rows = [json.loads(line) for line in result['stdout'].splitlines() if line.strip()]
    r2.require(all(isinstance(row, dict) and row.get('Names') == name and
                   re.fullmatch('[a-f0-9]{64}', row.get('ID', '')) for row in rows),
               'CONTAINER_INVENTORY_MALFORMED', 'INCONCLUSIVE')
    r2.require(len(rows) <= 1, 'CONTAINER_INVENTORY_AMBIGUOUS', 'INCONCLUSIVE')
    return rows[0]['ID'] if rows else None


def cleanup(name, label, image):
    value = {'status': 'INCONCLUSIVE', 'commands': [], 'finalAbsence': 'UNVERIFIED'}
    try:
        ident = presence(name, value['commands'])
        if ident:
            inspected = command(['container', 'inspect', ident]); value['commands'].append(inspected)
            r2.require(successful(inspected), 'CONTAINER_INSPECT_UNAVAILABLE', 'INCONCLUSIVE')
            rows = json.loads(inspected['stdout'])
            r2.require(isinstance(rows, list) and len(rows) == 1, 'CONTAINER_INSPECT_MALFORMED', 'INCONCLUSIVE')
            candidate = rows[0]
            r2.require(candidate.get('Id') == ident and candidate.get('Name') == '/'+name and
                       candidate.get('Config', {}).get('Labels', {}).get('axodus.validation') == label and
                       candidate.get('Image') == image, 'IMAGE_PROBE_OWNERSHIP_MISMATCH')
            removed = command(['container', 'rm', '-f', ident]); value['commands'].append(removed)
            # Removal may race --rm; final structured absence is authoritative.
        value['status'] = 'PASS'
    except Exception as e:
        value['status'] = getattr(e, 'status', 'INCONCLUSIVE')
        value['error'] = str(e)
    try:
        remaining = presence(name, value['commands'])
        value['finalAbsence'] = 'CONFIRMED' if remaining is None else 'PRESENT'
        if remaining is not None and value['status'] == 'PASS':
            value['status'] = 'FAIL'; value['error'] = 'IMAGE_PROBE_REMAINS'
    except Exception as e:
        value['finalAbsenceError'] = str(e)
        if value['status'] == 'PASS': value['status'] = 'INCONCLUSIVE'
    return value


def execute_probe(argv, name, label, image, record, persist):
    record['status'] = 'STARTED'; persist()
    result = command(argv)
    record['diagnostic'] = result
    record['diagnosticStatus'] = 'INCONCLUSIVE' if result['error'] else 'PASS' if result['exitCode'] == 0 else 'FAIL'
    if record['diagnosticStatus'] == 'PASS':
        try:
            proof = json.loads(result['stdout'])
            r2.require(proof.get('identity') == 'PASS' and proof.get('node') == 'v26.13.1', 'IMAGE_PROOF_INVALID')
            record['proof'] = proof
        except Exception as e:
            record['diagnosticStatus'] = 'FAIL'; record['diagnosticValidationError'] = str(e)
    persist()  # Preserve primary evidence before attempting cleanup.
    record['cleanup'] = cleanup(name, label, image)
    record['finalAbsence'] = record['cleanup']['finalAbsence']
    statuses = [record['diagnosticStatus'], record['cleanup']['status']]
    record['status'] = 'FAIL' if 'FAIL' in statuses else 'INCONCLUSIVE' if 'INCONCLUSIVE' in statuses else 'PASS'
    persist()
    return record


def image_check(root, image):
    r2.require(os.getuid() != 0, 'NON_ROOT_OPERATOR_REQUIRED')
    marker = r2.root_checked(root)
    r2.require((root/'preflight-ready').is_file(), 'PREFLIGHT_REQUIRED')
    r2.require(bool(re.fullmatch('sha256:[a-f0-9]{64}', image)), 'LOCAL_IMAGE_ID_REQUIRED')
    name = 'ax10-image-'+uuid.uuid4().hex
    target = root/('image-check-10-'+uuid.uuid4().hex+'.json')
    record = {'revision': 'IMAGE-10', 'originalR2Sha256': ORIGINAL_SHA256, 'image': image,
              'name': name, 'label': marker['id'], 'status': 'NOT_EXECUTED',
              'diagnostic': None, 'cleanup': {'status': 'NOT_EXECUTED'}, 'finalAbsence': 'NOT_CHECKED', 'checks': []}
    r2.save(target, record)
    def persist(): r2.replace_json(target, record)
    try:
        inspected = command(['image', 'inspect', image]); record['checks'].append(inspected); persist()
        r2.require(successful(inspected), 'IMAGE_INSPECT_UNAVAILABLE', 'INCONCLUSIVE')
        info = json.loads(inspected['stdout'])[0]
        r2.require(info['Id'] == image, 'IMAGE_ID_MISMATCH')
        config = info['Config']
        r2.require(config.get('Entrypoint') in [None, []], 'UNQUALIFIED_IMAGE_ENTRYPOINT')
        r2.require(config.get('WorkingDir') == '/app', 'UNQUALIFIED_IMAGE_WORKDIR')
        prohibited = r'(?:BINANCE|EXCHANGE|TRADING).*(?:KEY|SECRET|TOKEN)|(?:API|SECRET|TOKEN).*(?:KEY|BINANCE)'
        r2.require(not any(re.search(prohibited, item.split('=', 1)[0], re.I) for item in config.get('Env', [])), 'PROHIBITED_IMAGE_CREDENTIAL_VARIABLE_NAME')
        files = []
        for directory in [r2.WORKSPACE/'dist/services/trading-core', r2.RUNTIME]:
            for path in sorted(directory.rglob('*')):
                if path.is_file(): files.append({'path': str(path.relative_to(r2.WORKSPACE)), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest()})
        r2.require(bool(files), 'EMPTY_IMAGE_MANIFEST')
        manifest = root/('expected-image-07-'+uuid.uuid4().hex+'.json'); r2.save(manifest, files)
        argv = ['run', '--rm', '--pull', 'never', '--name', name, '--label', 'axodus.validation='+marker['id'],
                '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
                '--user', f'{os.getuid()}:{os.getgid()}', '--cpus', '0.5', '--memory', '128m', '--memory-swap', '128m',
                '--pids-limit', '32', '--mount', f'type=bind,src={manifest},dst=/expected.json,readonly', image, 'node', '-e', r2.IMAGE_CHECK]
        execute_probe(argv, name, marker['id'], image, record, persist)
        if record['status'] == 'PASS':
            # R2-compatible approval marker. Never overwrite an earlier record.
            approval = root/('image-'+image.split(':')[1]+'.json')
            if not approval.exists(): r2.save(approval, {'image': image, 'result': record['proof'], 'name': name, 'label': marker['id'], 'revision': 'IMAGE-10', 'evidence': str(target)})
    except Exception as e:
        record['error'] = str(e)
        record['status'] = getattr(e, 'status', 'INCONCLUSIVE'); persist()
    print(json.dumps({'status': record['status'], 'evidence': str(target), 'diagnosticStatus': record.get('diagnosticStatus', 'NOT_EXECUTED'), 'cleanup': record['cleanup'], 'finalAbsence': record['finalAbsence']}))
    return 0 if record['status'] == 'PASS' else 2 if record['status'] == 'FAIL' else 3


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True)
    parser.add_argument('action', choices=['image-check'])
    parser.add_argument('--image', required=True)
    args = parser.parse_args()
    try: sys.exit(image_check(Path(args.root), args.image))
    except Exception as e:
        print(json.dumps({'status': getattr(e, 'status', 'INCONCLUSIVE'), 'error': str(e)}), file=sys.stderr)
        sys.exit(2 if getattr(e, 'status', '') == 'FAIL' else 3)
