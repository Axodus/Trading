"""Build the pinned Core image offline after acquiring lockfile packages from npm."""
import base64
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

root = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
with tempfile.TemporaryDirectory(prefix="trading-dashboard-build-") as tmp:
    d = Path(tmp)
    ctx, cache, manifests = d / "context", d / "npmcache", d / "manifests"
    for directory in (ctx, cache, manifests):
        directory.mkdir()
    archive = subprocess.Popen(["git", "-C", str(root), "archive", "HEAD", "trading-core"], stdout=subprocess.PIPE)
    subprocess.run(["tar", "-x", "-C", str(ctx)], stdin=archive.stdout, check=True)
    archive.stdout.close()
    if archive.wait():
        raise RuntimeError("git archive failed")
    source = ctx / "trading-core"
    service = source / "services/trading-core"
    lock = json.loads((service / "package-lock.json").read_text())
    for package in lock["packages"].values():
        if "resolved" in package and not package["resolved"].startswith("https://registry.npmjs.org/"):
            raise RuntimeError("Non-registry dependency")
        if "resolved" in package and not package.get("integrity", "").startswith("sha512-"):
            raise RuntimeError("Missing SHA512 integrity")
    for name in ("package.json", "package-lock.json"):
        shutil.copyfile(service / name, manifests / name)
    npm_cache = d / "npm"
    subprocess.run(["npm", "ci", "--ignore-scripts", "--registry=https://registry.npmjs.org",
                    "--cache", str(npm_cache), "--no-audit", "--no-fund"], cwd=manifests, check=True)
    for package in lock["packages"].values():
        if "integrity" not in package:
            continue
        h = base64.b64decode(package["integrity"].split("-", 1)[1]).hex()
        relative = Path("_cacache/content-v2/sha512") / h[:2] / h[2:4] / h[4:]
        target = cache / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(npm_cache / relative, target)
    dockerfile = service / "dev/core-docker/Dockerfile"
    original = dockerfile.read_text()
    old = "RUN npm ci --no-audit --no-fund"
    if original.count(old) != 1:
        raise RuntimeError("Unexpected Dockerfile")
    dockerfile.write_text(original.replace(old, "RUN --mount=type=bind,from=npmcache,target=/cache,ro "
        "--mount=type=tmpfs,target=/tmp/npm-cache cp -a /cache/. /tmp/npm-cache/ && "
        "npm ci --offline --cache /tmp/npm-cache --no-audit --no-fund"))
    subprocess.run(["docker", "build", "--network", "none", "--pull=false", "--build-context",
                    f"npmcache={cache}", "-f", str(dockerfile), "-t",
                    "axodus-trading-dashboard:" + subprocess.check_output(
                        ["git", "-C", str(root), "rev-parse", "--short", "HEAD"], text=True).strip(),
                    str(source)], check=True)
