"""Stage and verify the synthetic Trading trial without building or starting anything."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess

HERE = Path(__file__).resolve().parent
SERVICE = "trading-core/services/trading-core"
REFERENCE_ID = "0" * 32
GIT_ENV = {
    "PATH": "/usr/bin:/bin",
    "GIT_OPTIONAL_LOCKS": "0",
    "GIT_NO_LAZY_FETCH": "1",
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_CONFIG_GLOBAL": "/dev/null",
}


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def file_bytes(root, relative):
    path = root / relative
    require(path.resolve() == path and path.is_file(), f"Invalid source path {relative}")
    return path.read_bytes()


def pinned(root, relative, digest):
    data = file_bytes(root, relative)
    require(sha(data) == digest, f"Source digest mismatch for {relative}")
    return data


def manifest(root, name, digest):
    entries = {}
    for line in pinned(root, name, digest).decode().splitlines():
        expected, path = line.split("  ", 1)
        path = path.removeprefix("./")
        require(path and not Path(path).is_absolute() and ".." not in Path(path).parts
                and path not in entries, f"Invalid entry in {name}")
        entries[path] = expected
    return entries


def put(root, relative, data):
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as output:
        output.write(data)


def git_blob(repo, revision, relative):
    return subprocess.check_output(
        ["git", "--no-replace-objects", "-C", str(repo), "cat-file", "blob", f"{revision}:{relative}"],
        env=GIT_ENV,
    )


def copy_cp05(out, state, pins):
    source = state / pins["path"]
    manifests = pins["manifests"]
    for name, digest in manifests.items():
        pinned(source, name, digest)
    staged = manifest(source, "STAGED.sha256", manifests["STAGED.sha256"])
    prefixes = ("cp01/", "trajectory/", "stage/product/")
    for relative, digest in staged.items():
        data = pinned(source, relative, digest)
        if relative.startswith(("stage/archive/", "stage/history/")):
            continue  # The original viewer used these archives. The trial never mounts them.
        require(relative.startswith(prefixes), f"Unexpected CP05 staging entry {relative}")
        put(out / "assets", relative.removeprefix("stage/"), data)
    pinned(out / "assets", "cp01/inputs/source-m1.json", pins["sourceSha256"])
    pinned(out / "assets", "cp01/SHA256SUMS", manifests["cp01/SHA256SUMS"])

    # This is the historical recipe context. Its tree seal records the copied
    # inputs independently of the historical image and downstream binary pins.
    context = source / "core-build"
    records = []
    modes = {}
    for path in sorted(context.rglob("*")):
        relative = path.relative_to(context)
        require(not path.is_symlink(), f"Unexpected symlink in build context {relative}")
        mode = stat.S_IMODE(path.stat().st_mode)
        modes[relative.as_posix()] = format(mode, "04o")
        if path.is_dir():
            (out / "core-build" / relative).mkdir(parents=True, exist_ok=True)
            continue
        require(not any(part == ".git" or part.startswith(".env") or part == ".npmrc"
                        for part in relative.parts), f"Unexpected build input {relative}")
        data = file_bytes(context, relative)
        records.append(f"{sha(data)}  {relative.as_posix()}\n")
        put(out / "core-build", relative, data)
    for relative, mode in sorted(modes.items(), reverse=True):
        (out / "core-build" / relative).chmod(int(mode, 8))
    put(out, "core-build.modes.json", (json.dumps(modes, indent=2) + "\n").encode())
    require(sha("".join(records).encode()) == pins["coreBuildTreeSha256"], "Core build tree drift")
    sealed = manifest(source, "SEALED.sha256", manifests["SEALED.sha256"])
    put(out / "references" / "cp05", "verify-image.py",
        pinned(source, "verify-image.py", pins["imageVerifierSha256"]))
    for name in ("verify-receipt.py", "core-check.json", "core-image.txt",
                 "evidence/core-hashes.json", "core-build/Dockerfile.directory",
                 "core-build/access-input.json", "core-build/access-check.mjs"):
        raw = pinned(source, name, sealed[name])
        if not name.startswith("core-build/"):
            put(out / "references" / "cp05", name, raw)


def copy_native_reference(out, state, source, pins):
    evidence = pinned(state, pins["simulationEvidencePath"], pins["simulationEvidenceSha256"])
    known = json.loads(evidence)
    require(known["core"] == pins["engineRevision"] and known["authority"] == "NONE"
            and known["executionAllowed"] is False, "Unexpected native reference authority")
    pinned(state, pins["inertApiManifestPath"], pins["inertApiManifestSha256"])
    put(out / "references" / "native", "simulation-evidence.json", evidence)
    contract = pinned(state, pins["lifecycleContractPath"], pins["lifecycleContractSha256"])
    put(out / "references" / "native", "archived-lifecycle.json", contract)
    for path, digest in known["sourcesSha256"].items():
        api = path == "services/executor_service.py"
        require(api or path.startswith("hummingbot/"), f"Unexpected native module {path}")
        repo, revision = (
            ("hummingbot-api", pins["apiRevision"]) if api else ("tradingbot", pins["engineRevision"])
        )
        data = git_blob(source / repo, revision, path)
        require(sha(data) == digest, f"Native source digest mismatch for {path}")
        put(out / "references" / "native" / repo, path, data)
    for name in ("pinned.py", "simulation.py", "verify.py"):
        data = git_blob(source, pins["simulationTradingRevision"], f"{SERVICE}/test/native_microtrend/{name}")
        put(out / "references" / "native" / "standalone-ne-test", name, data)


def copy_positions_reference(out, state, pins):
    source = state / pins["path"]
    known = manifest(source, "SHA256SUMS", pins["manifestSha256"])
    require({"core/position-return.mjs", "core/decimal.js", "dashboard/app.js",
             "dashboard/routes.mjs", "HANDOFF.md"}.issubset(known), "Incomplete Positions reference")
    for name in sorted(known):
        if name.startswith(("core/", "dashboard/")) or name == "HANDOFF.md":
            put(out / "references" / "positions", name, pinned(source, name, known[name]))


def render_reference(out, pins):
    result = subprocess.check_output(
        ["docker", "--host", "unix:///nonexistent-trading-static.sock", "compose",
         "--env-file", "/dev/null", "--profile", "reference-only", "-f", str(out / "compose.yaml"),
         "config", "--format", "json"],
        env={"PATH": "/usr/bin:/bin", "TRADING_REFERENCE_RUN_ID": REFERENCE_ID},
        cwd=out,
    )
    model = json.loads(result)
    services = model["services"]
    require(set(services) == {"producer", "core"} and not model.get("networks"), "Unexpected Compose topology")
    for role, service in services.items():
        require(service["image"] == pins["historicalImages"][role]
                and service["profiles"] == ["reference-only"]
                and service["pull_policy"] == "never" and service["network_mode"] == "none"
                and service["user"] == "1001:1001" and service["read_only"]
                and service["cap_drop"] == ["ALL"] and service["security_opt"] == ["no-new-privileges:true"]
                and service["restart"] == "no" and service["platform"] == pins["platform"]
                and not ({"privileged", "cap_add", "ports", "env_file", "build", "devices",
                          "container_name", "extends", "pid", "ipc", "extra_hosts"} & service.keys()),
                f"Unexpected Compose settings for {role}")
        for volume in service["volumes"]:
            writable = role == "producer" and volume["target"] == "/cp01"
            require(volume["type"] == "bind" and not volume["bind"].get("create_host_path", False)
                    and (out in Path(volume["source"]).parents)
                    and volume.get("read_only", False) == (not writable),
                    f"Unexpected mount for {role} at {volume['target']}")
    require(all(part in services["core"]["command"] for part in
                ("--permission", "--qualification-readonly", "--synthetic-causal")),
            "Core reference permission or entrypoint drift")
    put(out, "compose.reference.rendered.json", result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--state", required=True, type=Path)
    parser.add_argument("--native-source", required=True, type=Path)
    args = parser.parse_args()

    # Output is private and must be newly created. No runtime path is mounted.
    os.umask(0o077)
    out = args.output.resolve()
    state = args.state.resolve(strict=True)
    source = args.native_source.resolve(strict=True)
    require(out.parent == state, "Choose a new direct child of the dedicated state directory")
    out.mkdir(mode=0o700)
    pins = json.loads((HERE / "pins.json").read_bytes())
    require(pins["status"] == "HOLD" and all(value is None for value in pins["positiveRunPins"].values()),
            "This package only stages a held trial")
    for name in ("compose.yaml", "pins.json", "README.md", "prepare.py"):
        shutil.copyfile(HERE / name, out / name)

    copy_cp05(out, state, pins["cp05"])
    copy_native_reference(out, state, source, pins["hummingbot"])
    copy_positions_reference(out, state, pins["positions"])
    (out / "run" / "cp01").mkdir(parents=True, mode=0o700)
    render_reference(out, pins)
    rows = [
        f"{sha(path.read_bytes())}  {path.relative_to(out).as_posix()}\n"
        for path in sorted(out.rglob("*")) if path.is_file()
    ]
    data = "".join(rows).encode()
    put(out, "SHA256SUMS", data)
    print(f"STAGED_REFERENCE_ONLY HOLD {len(rows)} files")
    print(f"{sha(data)}  {out / 'SHA256SUMS'}")


if __name__ == "__main__":
    main()
