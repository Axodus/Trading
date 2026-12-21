"""Build an isolated, gated release. Requires local pinned WP-00 and Postgres images."""
import hashlib
import json
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

def run(*args, **kw):
    return subprocess.check_output(args, text=True, **kw).strip()

def archive(repo, revision, dest):
    proc = subprocess.Popen(["git", "-C", str(repo), "archive", revision], stdout=subprocess.PIPE)
    with tarfile.open(fileobj=proc.stdout, mode="r|") as tar:
        tar.extractall(dest, filter="data")
    proc.stdout.close()
    if proc.wait():
        raise RuntimeError("git archive failed")

def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()

root = Path(run("git", "rev-parse", "--show-toplevel"))
out = Path(sys.argv[1]).resolve()
if out.exists():
    raise SystemExit("Output directory must not exist")
api_rev = "becdcd5e2baa88a4d77275161664c06d6defa161"
core_rev = "8695d730b89f0ca16d62923b3765f2f90dac6326"
api = "wp00-canonical-market@sha256:1b128be7da9b60866b06d4819ec6298578e435f8a1ee0ee431a18d7f6295864c"
builder = "wp00-canonical-build@sha256:197e70a7983d0452f91b7f07dc9d3458f2ce119e3ab6667f2792d1ce66117170"
for name, rev in [("hummingbot-api", api_rev), ("tradingbot", core_rev)]:
    if run("git", "-C", str(root/name), "rev-parse", "HEAD") != rev:
        raise SystemExit("Incorrect submodule: " + name)
    if run("git", "-C", str(root/name), "status", "--porcelain"):
        raise SystemExit("Dirty submodule: " + name)
for image in (api, builder, "postgres:16-alpine"):
    run("docker", "image", "inspect", image)
if run("docker", "image", "inspect", "--format", "{{.Id}}", "wp00-canonical-market:locked") != \
        run("docker", "image", "inspect", "--format", "{{.Id}}", api):
    raise SystemExit("Local WP-00 tag does not match pinned image")
subprocess.run([sys.executable, str(root/"trading-core/services/trading-core/dev/core-docker/build-dashboard-offline.py")],
               cwd=root, check=True)
short = run("git", "rev-parse", "--short", "HEAD")
core_image = "axodus-trading-dashboard:" + short
with tempfile.TemporaryDirectory(prefix="wr-m1-release-") as tmp:
    d = Path(tmp)
    src, wheels, context = d/"source", d/"wheels", d/"api-context"
    for p in (src, wheels, context, context/"api"):
        p.mkdir()
    archive(root/"tradingbot", core_rev, src)
    subprocess.run(["docker", "run", "--rm", "--network", "none", "--read-only",
        "--tmpfs", "/tmp:size=5g,exec", "--tmpfs", "/root", "-v", f"{src}:/source:ro",
        "-v", f"{wheels}:/output", "--entrypoint", "/bin/bash", builder, "-c",
        'set -eu; cp -a /source /tmp/core; /opt/conda/envs/wp00/bin/python -m pip wheel --no-index --no-deps --no-build-isolation --wheel-dir /output /tmp/core'],
        check=True, stdout=subprocess.DEVNULL)
    wheel, = wheels.glob("hummingbot-*.whl")
    shutil.copyfile(wheel, context/"hummingbot.whl")
    archive(root/"hummingbot-api", api_rev, context/"api")
    kit = root/"trading-core/services/trading-core/dev/core-docker/federated"
    shutil.copyfile(kit/"Dockerfile", context/"Dockerfile")
    shutil.copyfile(kit/"market_data_app.py", context/"api/market_data_app.py")
    api_image = "axodus-wr-market-data:" + short
    subprocess.run(["docker", "build", "--network", "none", "--pull=false", "-t", api_image, str(context)], check=True)
    image_id = lambda name: run("docker", "image", "inspect", "--format", "{{.Id}}", name)
    out.mkdir(parents=True)
    manifest = {"tradingRevision": run("git", "rev-parse", "HEAD"), "apiRevision": api_rev,
        "coreRevision": core_rev,
        "coreBaseRevision": "3a28e762b8a39cb5d57432e5eed9f50ec30b7425",
        "apiBaseRevision": "d171a714a709da44f5d0780f72bb323bf1b00617",
        "corePatchSha256": hashlib.sha256(subprocess.check_output(
            ["git", "-C", str(root/"tradingbot"), "diff", "3a28e762b8a39cb5d57432e5eed9f50ec30b7425", core_rev])).hexdigest(),
        "wheelSha256": sha(wheel), "coreImage": image_id(core_image),
        "apiImage": image_id(api_image), "postgresImage": image_id("postgres:16-alpine"),
        "m1Gate": "CLOSED", "policy": "NOT_PROVISIONED"}
    subprocess.run(["docker", "save", "-o", str(out/"images.tar"), core_image, api_image, "postgres:16-alpine"], check=True)
    manifest["imagesTarSha256"] = sha(out/"images.tar")
    (out/"manifest.json").write_text(json.dumps(manifest, indent=2)+"\n")
    shutil.copyfile(kit/"compose.yml", out/"compose.yml")
    shutil.copyfile(kit/"README.md", out/"README.md")
    print(json.dumps(manifest, indent=2))
