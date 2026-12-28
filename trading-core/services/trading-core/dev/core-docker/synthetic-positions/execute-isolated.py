"""Owner entry point for a separately released synthetic trial. Never loads images."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import stat
import subprocess
import time

HERE = Path(__file__).resolve().parent


def require(value, reason):
    if not value:
        raise RuntimeError(reason)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def write(path, raw):
    with path.open("xb") as stream:
        stream.write(raw)


def read_private(path, maximum):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and
                stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size <= maximum, "TRIAL_MAILBOX_METADATA")
        data = stream.read(maximum + 1)
        require(len(data) == info.st_size, "TRIAL_MAILBOX_SIZE")
        return data


def run(bundle, authorization):
    require(os.getuid() == os.getgid() == 1001, "TRIAL_USER_1001_REQUIRED")
    manifest = (bundle / "SHA256SUMS").read_bytes()
    require(sha(manifest) == authorization, "TRIAL_SEAL_MISMATCH")
    subprocess.run(["sha256sum", "--strict", "--quiet", "-c", "SHA256SUMS"], cwd=bundle, check=True)
    subprocess.run(["sha256sum", "--strict", "--quiet", "-c", "SCENARIO.sha256"],
                   cwd=bundle / "staging", check=True)
    oci = json.loads((bundle / "oci/images.json").read_bytes())
    run_id = secrets.token_hex(16)
    model = runpy.run_path(str(HERE / "trial-compose.py"))["model"](oci, run_id)
    require(not (bundle / "run").exists(), "TRIAL_DIRECTORY_ALREADY_EXISTS")
    env = {"PATH": "/usr/bin:/bin", "HOME": str(Path.home()), "DOCKER_CONFIG": "/nonexistent"}
    docker = ["docker", "--host", "unix:///var/run/docker.sock"]
    for image in sorted({item["image"] for item in model["services"].values()}):
        actual = subprocess.check_output([*docker, "image", "inspect", "--format", "{{.Id}}", image],
                                         env=env, timeout=10).decode().strip()
        require(actual == image, "TRIAL_IMAGE_ID_MISMATCH")
    for entropy in ("publication", "out", "replies", "pcm", "logs"):
        (bundle / "run" / entropy).mkdir(parents=True, mode=0o700)
    control = bundle / "run/compose.json"
    write(control, json.dumps(model).encode())
    compose = [*docker, "compose", "--env-file", "/dev/null", "-f", str(control),
               "--project-directory", str(bundle)]
    out, replies, logs = (bundle / "run" / p for p in ("out", "replies", "logs"))

    def command(service, variables=()):
        return [*compose, "run", "--rm", "--no-deps", "--pull", "never", "-T",
                *(flag for pair in variables for flag in ("-e", pair)), service]

    def stage(service, variables=(), request=None):
        with (logs / f"{service}.stderr").open("xb") as err:
            result = subprocess.run(command(service, variables), input=request,
                                    stdout=subprocess.PIPE, stderr=err, env=env, timeout=90)
        write(logs / f"{service}.stdout", result.stdout)
        require(result.returncode == 0, f"TRIAL_STAGE_FAILED_{service.upper()}")
        return result.stdout

    def exchange(core, name):
        marker = out / f"{name}.ready.json"
        deadline = time.monotonic() + 25
        while True:
            if core.poll() is not None:
                return False
            try:
                spec = json.loads(read_private(marker, 4096))
                break
            except FileNotFoundError:
                require(time.monotonic() < deadline, "CORE_MAILBOX_TIMEOUT")
            except json.JSONDecodeError:
                require(time.monotonic() < deadline, "CORE_MAILBOX_TIMEOUT")
            time.sleep(0.025)
        packet = read_private(out / f"{name}.request.json", 65536)
        require(spec["runId"] == run_id and spec["requestSha256"] == sha(packet), "CORE_MAILBOX_BINDING")
        request_flag = "CORE_REQUEST_SHA256" if name == "pcm" else "CORE_LIFECYCLE_REQUEST_SHA256"
        variables = [f"{request_flag}={sha(packet)}"]
        if name == "lifecycle":
            tape = read_private(out / "lifecycle-tape.json", 65536)
            require(spec["tapeSha256"] == sha(tape), "CORE_TAPE_BINDING")
            variables.append(f"LIFECYCLE_TAPE_SHA256={sha(tape)}")
        response = stage(name, variables, packet)
        require(0 < len(response) <= (16384 if name == "pcm" else 65536), "SIMULATOR_RESPONSE_SIZE")
        pending = replies / f".{name}.pending"
        write(pending, response)
        pending.rename(replies / f"{name}.json")
        return True

    # A fresh project and fresh private state. No active service is addressed.
    try:
        stage("producer")
        with (logs / "core.stdout").open("xb") as stdout, (logs / "core.stderr").open("xb") as stderr:
            core = subprocess.Popen(command("core"), stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr, env=env)
            try:
                exercised = exchange(core, "pcm") and exchange(core, "lifecycle")
                require(core.wait(timeout=35) == 0, "TRIAL_CORE_EXIT")
            finally:
                if core.poll() is None:
                    core.terminate()
                    core.wait(timeout=20)
        receipt_raw = read_private(out / "receipt.json", 262144)
        receipt = json.loads(receipt_raw)
        require(receipt["runId"] == run_id and receipt["authority"] == "NONE"
                and receipt["entryAllowed"] is receipt["executionAllowed"] is False, "CORE_RECEIPT_BINDING")
        if not exercised:
            require(receipt["native"] == "NOT_EXERCISED" and receipt["positions"] is None,
                    "CORE_INCOMPLETE_HANDOFF")
            print("TRIAL_NO_POSITION", receipt["status"])
            return 1
        stage("positions", [f"CORE_RECEIPT_SHA256={sha(receipt_raw)}"])
        print("TRIAL_CURRENT_POSITIONS_ROUTE_PASS", run_id)
        return 0
    finally:
        subprocess.run([*compose, "down", "--timeout", "5"], env=env, timeout=30, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--authorized-seal-sha256", required=True)
    args = parser.parse_args()
    os.umask(0o077)
    return run(args.bundle.resolve(strict=True), args.authorized_seal_sha256)


if __name__ == "__main__":
    raise SystemExit(main())
