"""Forensic wheel comparison in a disposable, networkless build container only."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile


def digest(data):
    return hashlib.sha256(data).hexdigest()


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        source = root / 'source'
        wheels = []
        for i in range(2):
            shutil.copytree('/candidate', source, ignore=shutil.ignore_patterns('.git', '__pycache__'))
            output = root / f'wheel{i}'
            output.mkdir()
            subprocess.run([sys.executable, '-m', 'pip', 'wheel', '--no-deps', '--no-build-isolation',
                            '--wheel-dir', str(output), str(source)], check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                           env={**os.environ, 'PIP_NO_INDEX': '1'})
            wheels.append(next(output.glob('hummingbot-*.whl')))
            shutil.rmtree(source)  # only our temporary source copy in the disposable container
        with zipfile.ZipFile(wheels[0]) as a, zipfile.ZipFile(wheels[1]) as b:
            names_a, names_b = set(a.namelist()), set(b.namelist())
            common = names_a & names_b
            changed = sorted(name for name in common if digest(a.read(name)) != digest(b.read(name)))
            timestamps = sum(a.getinfo(name).date_time != b.getinfo(name).date_time for name in common)
            print(json.dumps({'wheelSha256': [digest(w.read_bytes()) for w in wheels],
                              'memberCounts': [len(names_a), len(names_b)],
                              'onlyFirst': sorted(names_a - names_b), 'onlySecond': sorted(names_b - names_a),
                              'changedContent': changed, 'differentMemberTimestamps': timestamps,
                              'sourceDateEpoch': os.environ.get('SOURCE_DATE_EPOCH')}, sort_keys=True))


if __name__ == '__main__':
    main()
