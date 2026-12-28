"""Read-only PAPER_M1 v1 adapter. Authority contents remain private to Sentinel."""
import grp
import hashlib
import http.client
import json
import os
import pwd
import stat
import time
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path

from jsonschema import Draft202012Validator

MINUTE = 60_000
SESSION = 360 * MINUTE
SCOPE = Path("/etc/axodus/sentinel/paper-m1-v1.json")
EXPORT = Path("/var/lib/axodus-public/sentinel-profile-watch-dev-v1/paper-m1-v1.json")
SCHEMA = Path(__file__).with_name("paper-m1.schema.json").read_bytes()
if hashlib.sha256(SCHEMA).hexdigest() != "676cae572fd22bea197fbd30d0bba72b573b47133cc30db1064ed04a3819165d":
    raise RuntimeError("PAPER_SCHEMA_MISMATCH")
VALIDATOR = Draft202012Validator(json.loads(SCHEMA))


class Invalid(ValueError):
    pass


def check(condition, code):
    if not condition:
        raise Invalid(code)


def now_ms():
    return time.time_ns() // 1_000_000


def iso(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def millis(text):
    try:
        value = round(datetime.fromisoformat(text).timestamp() * 1000)
        check(iso(value) == text, "INVALID_TIMESTAMP")
        return value
    except (TypeError, ValueError, OverflowError, OSError):
        raise Invalid("INVALID_TIMESTAMP") from None


def parse(raw):
    def unique(pairs):
        check(len(dict(pairs)) == len(pairs), "DUPLICATE_KEY")
        return dict(pairs)
    try:
        return json.loads(raw, object_pairs_hook=unique, parse_constant=lambda _: check(False, "NONFINITE"))
    except (ValueError, RecursionError):
        raise Invalid("INVALID_JSON") from None


def check_file(info, uid, gid, mode):
    check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == uid and info.st_gid == gid
          and stat.S_IMODE(info.st_mode) == mode and 0 < info.st_size <= 2_000_000, "UNTRUSTED_FILE")


def scope_identity():
    # Stat only. The gateway authenticates the private policy before every publication.
    try:
        check(SCOPE.resolve(strict=True) == SCOPE, "SCOPE_PATH")
        for parent in SCOPE.parents:
            info = parent.stat()
            check(not info.st_uid and not info.st_mode & 0o022, "SCOPE_PATH")
        meta = SCOPE.lstat()
        check_file(meta, 0, pwd.getpwnam("ax-sentinel").pw_gid, 0o440)
        return meta.st_dev, meta.st_ino, meta.st_ctime_ns
    except (OSError, KeyError, Invalid) as exc:
        raise RuntimeError("PAPER_SCOPE_ABSENT_OR_REVOKED") from exc


def read_export(path, uid, gid):
    try:
        folder = path.parent
        check(folder.resolve(strict=True) == folder, "UNTRUSTED_DIRECTORY")
        parent = os.open(folder, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
        try:
            meta = os.fstat(parent)
            check((meta.st_uid, meta.st_gid, stat.S_IMODE(meta.st_mode)) == (uid, gid, 0o750), "UNTRUSTED_DIRECTORY")
            fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
            with os.fdopen(fd, "rb") as file:
                before = os.fstat(fd)
                check_file(before, uid, gid, 0o640)
                raw = file.read(2_000_001)
                check(len(raw) == before.st_size and os.fstat(fd).st_ctime_ns == before.st_ctime_ns, "EXPORT_CHANGED")
                return parse(raw)
        finally:
            os.close(parent)
    except OSError:
        raise Invalid("M1_UNAVAILABLE") from None


def capture():
    data = read_export(EXPORT, pwd.getpwnam("ax-sentinel").pw_uid, grp.getgrnam("axodus").gr_gid)
    conn = http.client.HTTPConnection("127.0.0.1", 4177, timeout=2)
    try:
        conn.request("GET", "/api/compass?profile=M30", headers={"Cache-Control": "no-store"})
        response = conn.getresponse()
        check(response.status == 200, "COMPASS_HTTP")
        raw = response.read(2_000_001)
        check(len(raw) <= 2_000_000, "COMPASS_SIZE")
        feed = parse(raw)
    except (Invalid, OSError, http.client.HTTPException):
        feed = None  # Keep position management independent of Compass.
    finally:
        conn.close()
    return data, {"schemaVersion": 1, "receivedAt": iso(now_ms()), "feed": feed}


def window(row, close, published):
    output = []
    for i, bar in enumerate(row["bars"]):
        end = close - (49 - i) * MINUTE
        check(bar["symbol"] == row["symbol"] and millis(bar["openAt"]) == end - MINUTE
              and millis(bar["closeAt"]) == end and end <= millis(bar["receivedAt"]) <= published, "BAR_WINDOW")
        fields = {k: bar[k] for k in ("open", "high", "low", "close", "volume")}
        o, h, low, c, _ = map(Decimal, fields.values())
        check(0 < low <= min(o, c) <= max(o, c) <= h, "BAR_PRICE")
        output.append(dict(fields, symbol=row["symbol"], interval="1m", openTime=end - MINUTE,
                           closeTime=end - 1, closed=True, receivedAt=bar["receivedAt"]))
    return output


class Snapshot:
    def __init__(self, data, now):
        check(VALIDATOR.is_valid(data), "M1_SCHEMA")
        self.close = millis(data["closeAt"])
        self.published = millis(data["publishedAt"])
        self.deadline = millis(data["validUntil"])
        check(self.close == now // MINUTE * MINUTE and self.close <= self.published <= now < self.deadline
              <= self.close + MINUTE, "M1_EXPIRED_OR_FUTURE")
        self.m30 = data["sentinelCloseAt"]
        check(self.m30 is None or millis(self.m30) == now // 1_800_000 * 1_800_000, "M30_MISMATCH")
        self.budget = data["budget"]
        check(self.budget["remaining"] + self.budget["used"] <= 10, "BUDGET_INVALID")
        self.rows = {}
        self.available = {}
        for row in data["rows"]:
            symbol = row["symbol"]
            check(symbol not in self.rows, "DUPLICATE_SYMBOL")
            check(self.m30 or row["kind"] == "CONTINUITY_ONLY", "NO_SENTINEL")
            self.rows[symbol] = row
            if row["status"] == "AVAILABLE":
                check(len(symbol) >= 6, "UNSUPPORTED_SYMBOL")
                self.available[symbol] = window(row, self.close, self.published)
        check(len(self.available) <= 10, "CAPACITY_INVALID")
        self.digest = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
