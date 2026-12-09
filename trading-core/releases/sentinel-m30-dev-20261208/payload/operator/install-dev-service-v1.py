#!/usr/bin/python3
"""Install or remove the separately scoped Sentinel DEV successor."""
import argparse
import errno
import http.client
import hashlib
import json
import os
import pwd
import grp
import re
import shutil
import socket
import stat
import subprocess
import sys
import time
import uuid
from pathlib import Path

SERVICE = "sentinel-profile-watch-dev-v1"
STAGE = Path("/opt/axodus") / SERVICE
UNIT = Path("/etc/systemd/system") / f"{SERVICE}.service"
LEGACY_POLICY = Path("/etc/axodus/sentinel") / f"{SERVICE}.json"
POLICY = Path("/etc/axodus/sentinel") / "sentinel-profile-watch-dev-v2.json"
STATE = Path("/var/lib/axodus/sentinel") / SERVICE
PUBLIC = Path("/var/lib/axodus-public") / SERVICE
HOST = "fapi.binance.com"
ENDPOINTS = ["/fapi/v1/exchangeInfo", "/fapi/v1/ticker/24hr", "/fapi/v1/ticker/bookTicker",
             "/fapi/v1/depth", "/fapi/v1/klines", "/fapi/v1/premiumIndex"]
LIMITS = {"requests": 30, "durationMs": 600000, "shortlist": 5,
          "closedM30Candles": 50, "retries": 0}
WATCHDOG_POLICY_VERSION = "SENTINEL_DEV_INSTALL_SCOPED_V2"
V2_BASE_PACKAGE_SHA256 = "fe90253b4991d681046739e08ddf0d137ee56d567914d4cc27d3a3598ef78b38"
V2_BASE_MANIFEST_SHA256 = "8bdc2431021639e73b779656f1ee9901c39c9ce17c919f55cb6e639e791a5cf5"
FILES = [
    "trading-core/services/trading-core/dev/sentinel-profile-watch/server.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/index.html",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/profile-watch.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/manual-public-r1m3.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/manual-binding-r1m.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/manual-protected-r1m3.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/receipt-read-model.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/dev-session-r1-ui-successor.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/dev-service-successor-v1.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/m30-close-watchdog.mjs",
    "operator/install-dev-service-v1.py",
    "trading-core/services/trading-core/dev/sentinel-five-pair-budget/five-pair-budget.mjs",
    "trading-core/services/trading-core/scripts/asset-selection-offline.mjs",
    "trading-core/services/trading-core/scripts/asset-selection-public-adapter-r1m3.mjs",
    "trading-core/services/trading-core/scripts/asset-selection-public-adapter.mjs",
    "trading-core/services/trading-core/scripts/asset-selection-administrative-grant.mjs",
    "trading-core/services/trading-core/scripts/asset-selection-authorization-ledger.mjs",
    "trading-core/services/trading-core/scripts/asset-selection-operational-offline.mjs",
    "dist-test/package.json",
    "dist-test/trading-core/services/trading-core/src/market-data/binance/BinanceUniverseScanner.js",
    "dist-test/trading-core/services/trading-core/src/market-data/binance/BinanceUsdMFuturesPublicClient.js",
    "dist-test/trading-core/services/trading-core/src/market-data/binance/AssetSelectionM30.js",
]
LEGACY_FILES = [
    "dist-test/package.json",
    "dist-test/trading-core/services/trading-core/src/market-data/binance/AssetSelectionM30.js",
    "dist-test/trading-core/services/trading-core/src/market-data/binance/BinanceUniverseScanner.js",
    "dist-test/trading-core/services/trading-core/src/market-data/binance/BinanceUsdMFuturesPublicClient.js",
    "operator/install-dev-service-v1.py",
    "trading-core/services/trading-core/dev/sentinel-five-pair-budget/five-pair-budget.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/dev-service-successor-v1.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/dev-session-r1-ui-successor.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/index.html",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/manual-binding-r1m.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/manual-protected-r1m3.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/manual-public-r1m3.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/profile-watch.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/receipt-read-model.mjs",
    "trading-core/services/trading-core/dev/sentinel-profile-watch/server.mjs",
    "trading-core/services/trading-core/scripts/asset-selection-administrative-grant.mjs",
    "trading-core/services/trading-core/scripts/asset-selection-authorization-ledger.mjs",
    "trading-core/services/trading-core/scripts/asset-selection-offline.mjs",
    "trading-core/services/trading-core/scripts/asset-selection-operational-offline.mjs",
    "trading-core/services/trading-core/scripts/asset-selection-public-adapter-r1m3.mjs",
    "trading-core/services/trading-core/scripts/asset-selection-public-adapter.mjs",
]


FILES = tuple(FILES) + ("trading-core/services/trading-core/dev/sentinel-profile-watch/sentinel-inconclusive-publication.mjs",)


FILES = FILES + tuple("trading-core/services/trading-core/dev/sentinel-profile-watch/" + name for name in
    ("m30-wide-round.mjs", "m30-closed-candle-collector.mjs", "m30-volume-selection.mjs"))
BASE_FILES = FILES
WIDE_LIMITS = dict(LIMITS, requests=2002, shortlist=1000)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_payload(bundle, expected_sha256, owner=0):
    if not isinstance(expected_sha256, str) or not re.fullmatch(r"[a-f0-9]{64}", expected_sha256):
        raise ValueError("PACKAGE_DIGEST_INVALID")
    root = Path(bundle).resolve(strict=True)
    root_info = root.lstat()
    if not root.is_dir() or root.is_symlink() or root_info.st_uid != owner or stat.S_IMODE(root_info.st_mode) != 0o700:
        raise ValueError("BUNDLE_NOT_DIRECTORY")
    manifest_path = root / "MANIFEST.json"
    manifest_info = manifest_path.lstat()
    if not stat.S_ISREG(manifest_info.st_mode) or manifest_info.st_uid != owner \
            or stat.S_IMODE(manifest_info.st_mode) != 0o444 or manifest_info.st_nlink != 1:
        raise ValueError("MANIFEST_UNTRUSTED")
    manifest_bytes = manifest_path.read_bytes()
    manifest = json.loads(manifest_bytes)
    if list(manifest) != ["schemaVersion", "files"] or manifest["schemaVersion"] != 1:
        raise ValueError("MANIFEST_INVALID")
    entries = manifest["files"]
    if len(entries) != len(FILES) or {item["path"] for item in entries} != set(FILES):
        raise ValueError("MANIFEST_FILE_SET_MISMATCH")
    payload = {}
    for item in entries:
        rel = Path(item["path"])
        if rel.is_absolute() or ".." in rel.parts or item.get("mode") != 0o444:
            raise ValueError("MANIFEST_ENTRY_INVALID")
        path = root / rel
        info = path.lstat()
        if path.is_symlink() or not stat.S_ISREG(info.st_mode) or info.st_uid != owner \
                or stat.S_IMODE(info.st_mode) != 0o444 or info.st_nlink != 1:
            raise ValueError("PAYLOAD_FILE_UNTRUSTED")
        data = path.read_bytes()
        if len(data) != item.get("size") or sha(data) != item.get("sha256"):
            raise ValueError("PAYLOAD_HASH_MISMATCH")
        payload[item["path"]] = data
    return manifest_bytes, payload


def route_addresses(resolver=socket.getaddrinfo, resolver_config=Path("/etc/resolv.conf")):
    records = resolver(HOST, 443, type=socket.SOCK_STREAM)
    addresses = sorted({record[4][0].split("%", 1)[0] for record in records})
    if not addresses or any(not _public_ip(item) for item in addresses):
        raise ValueError("BINANCE_DNS_ANSWER_UNSAFE_OR_EMPTY")
    resolvers = []
    try:
        for line in Path(resolver_config).read_text().splitlines():
            fields = line.split()
            if len(fields) >= 2 and fields[0] == "nameserver":
                candidate = fields[1].split("%", 1)[0]
                socket.inet_pton(socket.AF_INET6 if ":" in candidate else socket.AF_INET, candidate)
                resolvers.append(candidate)
    except OSError as exc:
        raise ValueError("DNS_RESOLVER_CONFIG_UNAVAILABLE") from exc
    if not resolvers:
        raise ValueError("DNS_RESOLVER_CONFIG_UNAVAILABLE")
    return addresses, sorted(set(resolvers))


def _public_ip(value):
    import ipaddress
    ip = ipaddress.ip_address(value)
    return ip.is_global and not ip.is_multicast and not ip.is_unspecified


def make_policy(package_sha, hostname, addresses, resolvers, now_ms):
    return {
        "schemaVersion": 2, "policyVersion": WATCHDOG_POLICY_VERSION,
        "issuer": "AXODUS_SYSTEM_INSTALLER", "policyId": "policy-" + uuid.uuid4().hex,
        "serviceId": SERVICE, "packageSha256": package_sha, "environment": "SENTINEL_DEV",
        "source": "BINANCE_USDM_PUBLIC_REST", "purpose": "SENTINEL_PROFILE_WATCH_CONTINUOUS_PUBLIC_READONLY",
        "host": hostname, "route": "SYSTEMD_IP_ALLOWLIST_BINANCE_FAPI_HTTPS",
        "routeAddresses": addresses, "resolverAddresses": resolvers, "endpoints": ENDPOINTS,
        "limits": LIMITS, "roundBudget": "UNBOUNDED_WITHIN_WINDOW", "notBefore": now_ms,
        "expiresAt": now_ms + 43_200_000,
        "enabled": True, "watchdogAllowed": True,
    }


def make_watchdog_policy(package_sha, previous, now_ms):
    legacy_keys = ["schemaVersion", "issuer", "policyId", "serviceId", "packageSha256", "environment",
        "source", "purpose", "host", "route", "routeAddresses", "resolverAddresses", "endpoints", "limits",
        "maxRounds", "notBefore", "expiresAt", "enabled"]
    if not isinstance(previous, dict) or set(previous) != set(legacy_keys) \
            or previous.get("schemaVersion") != 1 or previous.get("issuer") != "AXODUS_SYSTEM_INSTALLER" \
            or not isinstance(previous.get("policyId"), str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", previous["policyId"]) \
            or previous.get("serviceId") != SERVICE or not re.fullmatch(r"[a-f0-9]{64}", str(previous.get("packageSha256", ""))) \
            or previous.get("environment") != "SENTINEL_DEV" \
            or previous.get("source") != "BINANCE_USDM_PUBLIC_REST" \
            or previous.get("purpose") != "SENTINEL_PROFILE_WATCH_MANUAL_PUBLIC_ANALYSIS" \
            or not isinstance(previous.get("host"), str) or not previous["host"] \
            or previous.get("route") != "SYSTEMD_IP_ALLOWLIST_BINANCE_FAPI_HTTPS" \
            or not isinstance(previous.get("endpoints"), list) or len(previous["endpoints"]) != len(ENDPOINTS) \
            or set(previous["endpoints"]) != set(ENDPOINTS) or previous.get("limits") != LIMITS \
            or previous.get("maxRounds") != 4 or not isinstance(previous.get("notBefore"), int) \
            or not isinstance(previous.get("expiresAt"), int) or previous["expiresAt"] <= previous["notBefore"] \
            or previous.get("enabled") is not True or not isinstance(previous.get("routeAddresses"), list) \
            or not previous["routeAddresses"] or not isinstance(previous.get("resolverAddresses"), list) \
            or len(previous["resolverAddresses"]) > 8:
        raise ValueError("SUCCESSOR_REPAIR_POLICY_MISMATCH")
    import ipaddress
    try:
        for address in previous["routeAddresses"]:
            parsed = ipaddress.ip_address(address)
            if not _public_ip(str(parsed)):
                raise ValueError("SUCCESSOR_REPAIR_POLICY_MISMATCH")
        for address in previous["resolverAddresses"]:
            ipaddress.ip_address(address)
    except (TypeError, ValueError) as error:
        raise ValueError("SUCCESSOR_REPAIR_POLICY_MISMATCH") from error
    if len(set(previous["routeAddresses"])) != len(previous["routeAddresses"]) \
            or len(set(previous["resolverAddresses"])) != len(previous["resolverAddresses"]):
        raise ValueError("SUCCESSOR_REPAIR_POLICY_MISMATCH")
    policy = make_policy(package_sha, previous["host"], previous["routeAddresses"],
        previous["resolverAddresses"], now_ms)
    policy["expiresAt"] = now_ms + min(43_200_000, previous["expiresAt"] - previous["notBefore"])
    return policy


def make_unit(addresses, resolvers):
    import ipaddress
    allowed = sorted({"127.0.0.0/8", "::1/128", *[
        f"{ipaddress.ip_address(a)}/{128 if ipaddress.ip_address(a).version == 6 else 32}"
        for a in addresses + resolvers]})
    allow_lines = "\n".join(f"IPAddressAllow={item}" for item in allowed)
    return f"""[Unit]
Description=Sentinel Profile Watch DEV successor (bounded public reads)
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=60
StartLimitBurst=3

[Service]
Type=simple
User=ax-sentinel
Group=ax-sentinel
SupplementaryGroups=axodus
WorkingDirectory={STAGE}/trading-core/services/trading-core
ExecStart=/usr/bin/node {STAGE}/trading-core/services/trading-core/dev/sentinel-profile-watch/server.mjs --systemd-dev-service
Restart=on-failure
RestartSec=2
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
LockPersonality=yes
RestrictSUIDSGID=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
PrivateNetwork=no
IPAddressDeny=any
{allow_lines}
CPUQuota=50%
MemoryMax=512M
TasksMax=32
ReadOnlyPaths={STAGE}
ReadWritePaths={STATE} {PUBLIC}
TimeoutStopSec=5
KillMode=control-group

"""


def _mkdir(path, mode, uid, gid, made, chown=os.chown):
    path = Path(path)
    missing = []
    cursor = path
    while not cursor.exists():
        missing.append(cursor)
        cursor = cursor.parent
    for item in reversed(missing):
        item.mkdir(mode=mode)
        chown(item, uid, gid)
        os.chmod(item, mode)
        made.append(item)


def _write_new(path, data, mode, uid, gid, made, chown=os.fchown):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), mode)
    try:
        with os.fdopen(fd, "wb", closefd=False) as output:
            output.write(data)
            output.flush()
            os.fsync(fd)
        chown(fd, uid, gid)
        os.fchmod(fd, mode)
    finally:
        os.close(fd)
    made.append(Path(path))


def _ensure_parent(path, root_base, root_uid, made, chown):
    path = Path(path)
    missing = []
    cursor = path
    while not cursor.exists():
        if cursor.is_symlink(): raise ValueError("SUCCESSOR_PARENT_UNTRUSTED:" + str(cursor))
        missing.append(cursor)
        cursor = cursor.parent
    for item in reversed(missing):
        item.mkdir(mode=0o755)
        chown(item, root_uid, root_uid)
        item.chmod(0o755)
        made.append(item)
    base_info = root_base.lstat()
    if not stat.S_ISDIR(base_info.st_mode) or stat.S_ISLNK(base_info.st_mode) or base_info.st_uid != root_uid:
        raise ValueError("SUCCESSOR_ROOT_UNTRUSTED")
    current = root_base
    for part in path.relative_to(root_base).parts:
        current /= part
        info = current.lstat()
        if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_uid != root_uid \
                or stat.S_IMODE(info.st_mode) & 0o022:
            raise ValueError("SUCCESSOR_PARENT_UNTRUSTED:" + str(current))


def _runner(command):
    result = subprocess.run(command, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    return result.stdout


def verify_toolchain(runner):
    node = runner(["/usr/bin/node", "--version"])
    systemd = runner(["/usr/bin/systemctl", "--version"])
    try:
        node_match = __import__("re").match(r"v(\d+)\.(\d+)", node.strip())
        systemd_match = __import__("re").match(r"systemd (\d+)", systemd.strip())
        node_version = tuple(map(int, node_match.groups())) if node_match else (0, 0)
        systemd_version = int(systemd_match.group(1)) if systemd_match else 0
    except (ValueError, AttributeError):
        node_version, systemd_version = (0, 0), 0
    if node_version < (20, 3): raise ValueError("NODE_20_3_OR_NEWER_REQUIRED")
    if systemd_version < 250: raise ValueError("SYSTEMD_250_OR_NEWER_REQUIRED")


def install(bundle_root, package_sha256, *, root="/", resolver=socket.getaddrinfo,
            runner=_runner, uid_lookup=lambda: pwd.getpwnam("ax-sentinel").pw_uid,
            sentinel_gid=lambda: grp.getgrnam("ax-sentinel").gr_gid,
            reader_gid=lambda: grp.getgrnam("axodus").gr_gid, hostname=socket.gethostname,
            now_ms=lambda: int(time.time() * 1000), chown=os.chown, fchown=os.fchown,
            resolver_config=Path("/etc/resolv.conf"), root_uid=0):
    if os.geteuid() != 0 and root == "/":
        raise PermissionError("INSTALL_REQUIRES_ADMINISTRATOR")
    root = Path(root)
    def rooted(path): return root / str(path).lstrip("/")
    stage, unit, policy_path = map(rooted, (STAGE, UNIT, POLICY))
    legacy_policy_path = rooted(LEGACY_POLICY)
    state, public = rooted(STATE), rooted(PUBLIC)
    for path in (stage, unit, policy_path, legacy_policy_path, state, public):
        if path.exists() or path.is_symlink():
            raise FileExistsError("SUCCESSOR_INSTALL_CONFLICT:" + str(path))
    manifest_bytes, payload = read_payload(bundle_root, package_sha256, root_uid)
    verify_toolchain(runner)
    addresses, resolvers = route_addresses(resolver, resolver_config)
    uid, gid, public_gid = uid_lookup(), sentinel_gid(), reader_gid()
    made = []
    actions = []
    try:
        for parent in ("/opt/axodus", "/var/lib/axodus/sentinel", "/var/lib/axodus-public",
                       "/etc/axodus/sentinel", "/etc/systemd/system"):
            _ensure_parent(rooted(parent), root, root_uid, made, chown)
        for directory, mode, owner, group in [
            (stage, 0o755, 0, 0),
            (state, 0o700, uid, gid), (state / "store", 0o700, uid, gid),
            (state / "receipts", 0o700, uid, gid), (state / "c06", 0o700, uid, gid),
            (state / "attempts", 0o700, uid, gid), (public, 0o750, uid, public_gid)]:
            if directory.exists():
                continue
            _mkdir(directory, mode, owner, group, made, chown)
        stage_directories = {stage}
        for rel in payload:
            parent = (stage / rel).parent
            while parent != stage:
                stage_directories.add(parent)
                parent = parent.parent
        for directory in sorted(stage_directories, key=lambda p: len(p.parts)):
            if not directory.exists(): _mkdir(directory, 0o755, 0, 0, made, chown)
        for rel, data in payload.items():
            target = stage / rel
            _write_new(target, data, 0o444, 0, 0, made, fchown)
        manifest_path = stage / "MANIFEST.json"
        _write_new(manifest_path, manifest_bytes, 0o444, 0, 0, made, fchown)
        binding = {"schemaVersion": 1, "packageSha256": package_sha256,
                   "manifestSha256": sha(manifest_bytes)}
        _write_new(stage / "STAGE-BINDING.json", (json.dumps(binding, separators=(",", ":")) + "\n").encode(),
                   0o444, 0, 0, made, fchown)
        # The stage directories and service parents are immutable to the runtime.
        for directory in sorted((item for item in stage.rglob("*") if item.is_dir()), key=lambda p: len(p.parts), reverse=True):
            chown(directory, 0, 0); os.chmod(directory, 0o555)
        policy = make_policy(package_sha256, hostname(), addresses, resolvers, now_ms())
        policy_bytes = (json.dumps(policy, separators=(",", ":")) + "\n").encode()
        _write_new(policy_path, policy_bytes, 0o440, 0, gid, made, fchown)
        unit_text = make_unit(addresses, resolvers).encode()
        _write_new(unit, unit_text, 0o644, 0, 0, made, fchown)
        runner(["/usr/bin/systemctl", "daemon-reload"]); actions.append("reloaded")
        actions.append("start_requested")
        runner(["/usr/bin/systemctl", "start", SERVICE + ".service"])
        actions.append("started")
        runner(["/usr/bin/systemctl", "is-active", "--quiet", SERVICE + ".service"])
        return {"status": "INSTALLED_AND_STARTED", "service": SERVICE + ".service",
                "url": "http://127.0.0.1:4177", "packageSha256": package_sha256,
                "policyId": policy["policyId"], "policyVersion": policy["policyVersion"],
                "roundBudget": policy["roundBudget"], "allowedAddressCount": len(addresses) + len(resolvers)}
    except Exception:
        if "start_requested" in actions:
            try: runner(["/usr/bin/systemctl", "stop", SERVICE + ".service"])
            except Exception: pass
        for item in made:
            if item == stage or stage in item.parents:
                try: item.chmod(0o755)
                except OSError: pass
        for item in reversed(made):
            try:
                if item.is_dir() and not item.is_symlink(): item.rmdir()
                else: item.unlink()
            except OSError: pass
        try: runner(["/usr/bin/systemctl", "daemon-reload"])
        except Exception: pass
        raise


def uninstall(*, runner=_runner, root="/", root_uid=0):
    root = Path(root)
    def rooted(path): return root / str(path).lstrip("/")
    unit, policy_path, stage = map(rooted, (UNIT, POLICY, STAGE))
    for path in (unit, policy_path, stage):
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode) or info.st_uid != root_uid:
            raise ValueError("SUCCESSOR_UNINSTALL_TARGET_UNTRUSTED:" + str(path))
    if not stat.S_ISDIR(stage.lstat().st_mode) or not stat.S_ISREG(unit.lstat().st_mode) \
            or not stat.S_ISREG(policy_path.lstat().st_mode):
        raise ValueError("SUCCESSOR_UNINSTALL_TARGET_UNTRUSTED")
    for base, dirs, files in os.walk(stage, followlinks=False):
        for name in dirs + files:
            child = Path(base) / name
            item = child.lstat()
            if stat.S_ISLNK(item.st_mode) or item.st_uid != root_uid:
                raise ValueError("SUCCESSOR_UNINSTALL_STAGE_UNTRUSTED")
    runner(["/usr/bin/systemctl", "stop", SERVICE + ".service"])
    for base, dirs, _files in os.walk(stage, followlinks=False):
        for name in dirs: (Path(base) / name).chmod(0o755)
    stage.chmod(0o755)
    for path in (unit, policy_path, stage):
        if path.exists():
            if path.is_dir(): shutil.rmtree(path)
            else: path.unlink()
    runner(["/usr/bin/systemctl", "daemon-reload"])
    return {"status": "UNINSTALLED_DATA_PRESERVED", "preserved": [str(STATE), str(PUBLIC)]}


def _trusted_regular(path, *, owner, mode, group=None):
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode) or info.st_uid != owner \
            or group is not None and info.st_gid != group or stat.S_IMODE(info.st_mode) != mode \
            or info.st_nlink != 1:
        raise ValueError("SUCCESSOR_REPAIR_FILE_UNTRUSTED:" + str(path))
    return info


def _verify_directory_ancestors(path, root, root_uid):
    root = Path(root)
    relative = Path(path).relative_to(root)
    current = root
    chain = [current]
    for part in relative.parts[:-1]:
        current = current / part
        chain.append(current)
    for directory in chain:
        info = directory.lstat()
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode) or info.st_uid != root_uid \
                or stat.S_IMODE(info.st_mode) & 0o022:
            raise ValueError("SUCCESSOR_REPAIR_PARENT_UNTRUSTED:" + str(directory))


def _verify_installed_stage(stage, old_package_sha256, root_uid):
    if old_package_sha256 != V2_BASE_PACKAGE_SHA256:
        raise ValueError("SUCCESSOR_REPAIR_BASE_NOT_PINNED_V2")
    root_info = stage.lstat()
    if stat.S_ISLNK(root_info.st_mode) or not stat.S_ISDIR(root_info.st_mode) or root_info.st_uid != root_uid \
            or stat.S_IMODE(root_info.st_mode) != 0o755:
        raise ValueError("SUCCESSOR_REPAIR_STAGE_UNTRUSTED")
    binding_path = stage / "STAGE-BINDING.json"
    _trusted_regular(binding_path, owner=root_uid, mode=0o444)
    binding = json.loads(binding_path.read_bytes())
    if binding != {"schemaVersion": 1, "packageSha256": old_package_sha256,
                   "manifestSha256": V2_BASE_MANIFEST_SHA256}:
        raise ValueError("SUCCESSOR_REPAIR_BASE_BINDING_MISMATCH")
    manifest_path = stage / "MANIFEST.json"
    _trusted_regular(manifest_path, owner=root_uid, mode=0o444)
    manifest_bytes = manifest_path.read_bytes()
    if sha(manifest_bytes) != binding["manifestSha256"]:
        raise ValueError("SUCCESSOR_REPAIR_BASE_MANIFEST_MISMATCH")
    manifest = json.loads(manifest_bytes)
    if list(manifest) != ["schemaVersion", "files"] or manifest["schemaVersion"] != 1 \
            or len(manifest["files"]) != len(BASE_FILES) \
            or {item.get("path") for item in manifest["files"]} != set(BASE_FILES):
        raise ValueError("SUCCESSOR_REPAIR_BASE_FILE_SET_MISMATCH")
    for item in manifest["files"]:
        rel = Path(item["path"])
        if rel.is_absolute() or ".." in rel.parts or item.get("mode") != 0o444:
            raise ValueError("SUCCESSOR_REPAIR_BASE_MANIFEST_INVALID")
        path = stage / rel
        info = _trusted_regular(path, owner=root_uid, mode=0o444)
        data = path.read_bytes()
        if info.st_size != item.get("size") or len(data) != item["size"] or sha(data) != item.get("sha256"):
            raise ValueError("SUCCESSOR_REPAIR_BASE_PAYLOAD_MISMATCH")
    expected = set(BASE_FILES) | {"MANIFEST.json", "STAGE-BINDING.json"}
    actual = {path.relative_to(stage).as_posix() for path in stage.rglob("*") if path.is_file() or path.is_symlink()}
    expected_dirs = set()
    for rel in expected:
        current = Path(rel).parent
        while current != Path("."):
            expected_dirs.add(current.as_posix()); current = current.parent
    directories = [path for path in stage.rglob("*") if path.is_dir()]
    actual_dirs = {path.relative_to(stage).as_posix() for path in directories}
    if actual != expected or actual_dirs != expected_dirs or any(path.is_symlink() for path in stage.rglob("*")):
        raise ValueError("SUCCESSOR_REPAIR_BASE_FILE_SET_MISMATCH")
    for directory in directories:
        info = directory.lstat()
        if info.st_uid != root_uid or stat.S_IMODE(info.st_mode) != 0o555:
            raise ValueError("SUCCESSOR_REPAIR_BASE_DIRECTORY_UNTRUSTED")
    return manifest


def _sync_directory(path):
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try: os.fsync(fd)
    finally: os.close(fd)


def _write_atomic(path, data, mode, owner, group, *, fchown=os.fchown):
    temporary = path.with_name(path.name + ".repair-" + uuid.uuid4().hex)
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), mode)
    try:
        with os.fdopen(fd, "wb", closefd=False) as output:
            output.write(data); output.flush(); os.fsync(fd)
        fchown(fd, owner, group); os.fchmod(fd, mode)
    finally: os.close(fd)
    os.replace(temporary, path)
    _sync_directory(path.parent)


def _remove_stage(path):
    if not path.exists(): return
    for child in path.rglob("*"):
        if child.is_dir() and not child.is_symlink(): child.chmod(0o755)
    path.chmod(0o755)
    shutil.rmtree(path)


def _verify_local_startup_preflight(*, port=4177, timeout_seconds=20.0, poll_interval_seconds=0.25,
                                    connection_timeout_seconds=1.0, clock=time.monotonic, sleep=time.sleep,
                                    service_status=None, on_retry=None):
    """Wait briefly for the already-started local UI; never retries a response or analysis request."""
    if not (1 <= port <= 65535 and 0 < timeout_seconds <= 60
            and 0 < poll_interval_seconds <= 2 and 0 < connection_timeout_seconds <= 5):
        raise ValueError("SUCCESSOR_REPAIR_READINESS_CONFIGURATION_INVALID")
    if service_status is None:
        def service_status():
            try:
                _runner(["/usr/bin/systemctl", "is-active", "--quiet", SERVICE + ".service"])
                return True
            except Exception:
                return False

    deadline = clock() + timeout_seconds
    transient_errnos = {errno.ECONNREFUSED, errno.ECONNRESET, errno.ETIMEDOUT}
    last_transport_error = "NOT_LISTENING"
    while True:
        remaining = deadline - clock()
        if remaining <= 0:
            try:
                active = service_status()
            except Exception as error:
                raise RuntimeError("SUCCESSOR_REPAIR_READINESS_STATUS_UNAVAILABLE") from error
            code = "SUCCESSOR_REPAIR_UI_STARTUP_TIMEOUT" if active else "SUCCESSOR_REPAIR_SERVICE_EXITED_BEFORE_UI_READY"
            raise RuntimeError(f"{code}:{last_transport_error}")

        connection = http.client.HTTPConnection("127.0.0.1", port,
            timeout=min(connection_timeout_seconds, remaining))
        try:
            connection.request("GET", "/api/state?profile=M30", headers={"Connection": "close"})
            response = connection.getresponse()
            if response.status != 200:
                raise RuntimeError("SUCCESSOR_REPAIR_LOCAL_STATE_UNAVAILABLE")
            # The UI serializes up to 1,000 rows, including expanded status labels.
            # Allow the full valid model plus serialization overhead without an unbounded read.
            max_state_bytes = 2_000_000
            body = response.read(max_state_bytes + 1)
            if len(body) > max_state_bytes:
                raise RuntimeError("SUCCESSOR_REPAIR_LOCAL_STATE_OVERSIZED")
            try:
                state = json.loads(body)
            except (json.JSONDecodeError, UnicodeDecodeError) as error:
                raise RuntimeError("SUCCESSOR_REPAIR_LOCAL_STATE_INVALID") from error
            preflight = state.get("preflight") if isinstance(state, dict) else None
            if not isinstance(preflight, dict):
                raise RuntimeError("SUCCESSOR_REPAIR_LOCAL_STATE_INVALID")
            if preflight.get("status") != "PASS":
                reason = preflight.get("reason", "UNSPECIFIED")
                if not isinstance(reason, str) or not re.fullmatch(r"[A-Z0-9_]{1,80}", reason):
                    reason = "UNSPECIFIED"
                raise RuntimeError("SUCCESSOR_REPAIR_STARTUP_PREFLIGHT_BLOCKED:" + reason)
            return {"status": "PASS"}
        except RuntimeError:
            raise
        except (ConnectionError, TimeoutError, socket.timeout, http.client.RemoteDisconnected, OSError) as error:
            if isinstance(error, OSError) and not isinstance(error, (ConnectionError, TimeoutError, socket.timeout)) \
                    and error.errno not in transient_errnos:
                raise RuntimeError("SUCCESSOR_REPAIR_LOCAL_STATE_UNAVAILABLE") from error
            last_transport_error = ("CONNECTION_REFUSED" if isinstance(error, ConnectionRefusedError)
                                    else "CONNECTION_RESET" if isinstance(error, ConnectionResetError)
                                    else "TRANSPORT_TIMEOUT" if isinstance(error, (TimeoutError, socket.timeout))
                                    else "EARLY_DISCONNECT")
            if on_retry is not None:
                on_retry()
        except Exception as error:
            raise RuntimeError("SUCCESSOR_REPAIR_LOCAL_STATE_UNAVAILABLE") from error
        finally:
            connection.close()
        remaining = deadline - clock()
        if remaining > 0:
            sleep(min(poll_interval_seconds, remaining))


def repair_stage(bundle_root, new_package_sha256, *, root="/", runner=_runner,
                 old_package_sha256=V2_BASE_PACKAGE_SHA256,
                 root_uid=0, service_uid=None, service_gid=None, public_gid=None,
                 fchown=os.fchown, verify_preflight=_verify_local_startup_preflight):
    """Atomically replace only the sealed V1 code stage and package binding."""
    if os.geteuid() != 0 and root == "/": raise PermissionError("INSTALL_REQUIRES_ADMINISTRATOR")
    root = Path(root)
    def rooted(path): return root / str(path).lstrip("/")
    stage, unit, policy_path = map(rooted, (STAGE, UNIT, POLICY))
    legacy_policy_path = rooted(LEGACY_POLICY)
    state, public = rooted(STATE), rooted(PUBLIC)
    parent = stage.parent
    for path in (stage, unit, policy_path, legacy_policy_path, state, public):
        _verify_directory_ancestors(path, root, root_uid)
    if old_package_sha256 != V2_BASE_PACKAGE_SHA256:
        raise ValueError("SUCCESSOR_REPAIR_BASE_NOT_PINNED_V2")
    if new_package_sha256 == old_package_sha256:
        raise ValueError("SUCCESSOR_REPAIR_NEW_DIGEST_REQUIRED")
    manifest_bytes, payload = read_payload(bundle_root, new_package_sha256, root_uid)
    _verify_installed_stage(stage, old_package_sha256, root_uid)
    unit_info = _trusted_regular(unit, owner=root_uid, mode=0o644)
    unit_text = unit.read_text()
    if "User=ax-sentinel\n" not in unit_text or "Group=ax-sentinel\n" not in unit_text \
            or f"ExecStart=/usr/bin/node {STAGE}/trading-core/services/trading-core/dev/sentinel-profile-watch/server.mjs --systemd-dev-service\n" not in unit_text:
        raise ValueError("SUCCESSOR_REPAIR_UNIT_MISMATCH")
    if service_uid is None or service_gid is None or public_gid is None:
        raise ValueError("SUCCESSOR_REPAIR_ACCOUNT_IDS_REQUIRED")
    for path, owner, group, mode in ((state, service_uid, service_gid, 0o700),
                                     (public, service_uid, public_gid, 0o750)):
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode) or info.st_uid != owner \
                or info.st_gid != group or stat.S_IMODE(info.st_mode) != mode:
            raise ValueError("SUCCESSOR_REPAIR_DATA_PATH_UNTRUSTED:" + str(path))
    for name in ("store", "receipts", "c06", "attempts"):
        path = state / name
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode) or info.st_uid != service_uid \
                or info.st_gid != service_gid or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError("SUCCESSOR_REPAIR_DATA_PATH_UNTRUSTED:" + str(path))
    _trusted_regular(policy_path, owner=root_uid, mode=0o440, group=service_gid)
    old_policy_bytes = policy_path.read_bytes()
    policy = json.loads(old_policy_bytes)
    now = int(time.time() * 1000)
    if policy.get("packageSha256") != old_package_sha256 or policy.get("serviceId") != SERVICE \
            or policy.get("schemaVersion") != 2 or policy.get("policyVersion") != WATCHDOG_POLICY_VERSION \
            or policy.get("roundBudget") != "UNBOUNDED_WITHIN_WINDOW" or "maxRounds" in policy \
            or policy.get("enabled") is not True or policy.get("watchdogAllowed") is not True:
        raise ValueError("ACTIVE_V2_POLICY_MISMATCH")
    if not isinstance(policy.get("notBefore"), int) or not isinstance(policy.get("expiresAt"), int) \
            or not policy["notBefore"] <= now < policy["expiresAt"] - 30000:
        raise ValueError("ACTIVE_V2_WINDOW_EXPIRED_OR_TOO_SHORT")
    if policy.get("limits") != WIDE_LIMITS:
        raise ValueError("ACTIVE_V2_BASE_LIMITS_MISMATCH")
    policy["packageSha256"] = new_package_sha256
    policy["limits"] = WIDE_LIMITS
    new_policy_bytes = (json.dumps(policy, separators=(",", ":")) + "\n").encode()
    token = uuid.uuid4().hex
    temporary_stage = parent / f".{SERVICE}.repair-new-{token}"
    backup_stage = parent / f".{SERVICE}.repair-old-{token}"
    if temporary_stage.exists() or backup_stage.exists(): raise FileExistsError("SUCCESSOR_REPAIR_TEMP_CONFLICT")
    temporary_stage.mkdir(mode=0o700)
    os.chown(temporary_stage, root_uid, root_uid)
    try:
        directories = {temporary_stage}
        for rel in payload:
            current = (temporary_stage / rel).parent
            while current != temporary_stage:
                directories.add(current); current = current.parent
        for directory in sorted(directories, key=lambda item: len(item.parts)):
            if directory != temporary_stage:
                directory.mkdir(mode=0o755); os.chown(directory, root_uid, root_uid)
        for rel, data in payload.items():
            target = temporary_stage / rel
            fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o444)
            try:
                with os.fdopen(fd, "wb", closefd=False) as output:
                    output.write(data); output.flush(); os.fsync(fd)
                os.fchown(fd, root_uid, root_uid); os.fchmod(fd, 0o444)
            finally: os.close(fd)
        _write_atomic(temporary_stage / "MANIFEST.json", manifest_bytes, 0o444, root_uid, root_uid)
        binding = {"schemaVersion": 1, "packageSha256": new_package_sha256, "manifestSha256": sha(manifest_bytes)}
        _write_atomic(temporary_stage / "STAGE-BINDING.json",
                      json.dumps(binding, separators=(",", ":")).encode(), 0o444, root_uid, root_uid)
        for directory in sorted((item for item in temporary_stage.rglob("*") if item.is_dir()),
                                key=lambda item: len(item.parts), reverse=True):
            os.chown(directory, root_uid, root_uid); os.chmod(directory, 0o555)
        os.chmod(temporary_stage, 0o755)
        for directory in sorted((item for item in temporary_stage.rglob("*") if item.is_dir()),
                                key=lambda item: len(item.parts), reverse=True):
            _sync_directory(directory)
        _sync_directory(temporary_stage)
    except Exception:
        _remove_stage(temporary_stage)
        raise

    stop_attempted = False
    swapped = False
    policy_created = False
    try:
        runner(["/usr/bin/systemctl", "is-active", "--quiet", SERVICE + ".service"])
        if policy_path.read_bytes() != old_policy_bytes:
            raise ValueError("ACTIVE_V2_POLICY_CHANGED")
        stop_attempted = True
        runner(["/usr/bin/systemctl", "stop", SERVICE + ".service"])
        os.replace(stage, backup_stage); swapped = True
        os.replace(temporary_stage, stage); _sync_directory(parent)
        policy_created = True
        _write_atomic(policy_path, new_policy_bytes, 0o440, root_uid, service_gid, fchown=fchown)
        runner(["/usr/bin/systemctl", "start", SERVICE + ".service"])
        runner(["/usr/bin/systemctl", "is-active", "--quiet", SERVICE + ".service"])
        preflight = verify_preflight()
        if not isinstance(preflight, dict) or preflight.get("status") != "PASS":
            reason = preflight.get("reason", "UNSPECIFIED") if isinstance(preflight, dict) else "UNSPECIFIED"
            if not isinstance(reason, str) or not re.fullmatch(r"[A-Z0-9_]{1,80}", reason):
                reason = "UNSPECIFIED"
            raise RuntimeError("SUCCESSOR_REPAIR_STARTUP_PREFLIGHT_BLOCKED:" + reason)
    except Exception as failure:
        rollback_error = None
        try:
            if stop_attempted: runner(["/usr/bin/systemctl", "stop", SERVICE + ".service"])
            if swapped and backup_stage.exists():
                failed_stage = parent / f".{SERVICE}.repair-failed-{token}"
                if stage.exists(): os.replace(stage, failed_stage)
                os.replace(backup_stage, stage); _sync_directory(parent)
                if failed_stage.exists(): _remove_stage(failed_stage)
            if policy_created:
                _trusted_regular(policy_path, owner=root_uid, mode=0o440, group=service_gid)
                current = policy_path.read_bytes()
                if current == new_policy_bytes:
                    _write_atomic(policy_path, old_policy_bytes, 0o440, root_uid, service_gid, fchown=fchown)
                elif current != old_policy_bytes:
                    raise ValueError("SUCCESSOR_REPAIR_V2_POLICY_CHANGED_DURING_ROLLBACK")
            if stop_attempted: runner(["/usr/bin/systemctl", "start", SERVICE + ".service"])
        except Exception as error:
            rollback_error = error
        if temporary_stage.exists(): _remove_stage(temporary_stage)
        if rollback_error is not None:
            raise RuntimeError("SUCCESSOR_REPAIR_ROLLBACK_INCOMPLETE") from rollback_error
        raise failure
    try:
        _remove_stage(backup_stage)
        cleanup = "REMOVED"
    except Exception:
        cleanup = "RETAINED_FOR_REVIEW"
    return {"status": "REPAIRED_AND_STARTED" if cleanup == "REMOVED" else "REPAIRED_AND_STARTED_BACKUP_REMAINS",
            "backupCleanup": cleanup, "startupPreflight": preflight, "service": SERVICE + ".service",
            "oldPackageSha256": old_package_sha256, "packageSha256": new_package_sha256,
            "policyId": policy["policyId"], "policyVersion": policy["policyVersion"],
            "roundBudget": policy["roundBudget"],
            "preservedDataPaths": [str(STATE), str(PUBLIC), str(POLICY)]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("install-start", "repair-stage", "stop-uninstall"))
    parser.add_argument("--bundle-root")
    parser.add_argument("--package-sha256")
    args = parser.parse_args()
    if os.geteuid() != 0:
        raise SystemExit("STOP: run this administrator entrypoint through the reviewed root-controlled bundle copy")
    if args.action in ("install-start", "repair-stage"):
        if not args.bundle_root or not args.package_sha256:
            raise SystemExit("STOP: bundle root and externally pinned package SHA-256 are required")
        if args.action == "install-start":
            result = install(args.bundle_root, args.package_sha256)
        else:
            account = pwd.getpwnam("ax-sentinel"); group = grp.getgrnam("ax-sentinel"); public = grp.getgrnam("axodus")
            result = repair_stage(args.bundle_root, args.package_sha256, service_uid=account.pw_uid,
                service_gid=group.gr_gid, public_gid=public.gr_gid)
    else:
        result = uninstall()
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
