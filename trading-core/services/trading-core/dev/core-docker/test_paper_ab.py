"""Offline command regression. Both real Core arms receive identical synthetic inputs."""
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch
from decimal import Decimal
from pathlib import Path

from paper_ab import ARMS, Trial, run, simulation
from paper_m1 import Invalid, MINUTE, Snapshot, iso, millis, parse, read_export

BASE = millis("2026-09-30T00:02:00.000Z")
PAIR = "BTCUSDT"


def sample(i, state="HOT", symbol=PAIR, kind="CANDIDATE", status="AVAILABLE", side="LONG"):
    close = BASE + i * MINUTE
    m30 = close // (30 * MINUTE) * 30 * MINUTE
    m5 = close // (5 * MINUTE) * 5 * MINUTE
    bars = []
    for n in range(i - 49, i + 1):
        t = BASE + n * MINUTE
        price = str(100 if n <= 0 else (105 if n == 1 else 112 if n == 2 else 117 + n))
        bars.append(dict(symbol=symbol, openAt=iso(t - MINUTE), closeAt=iso(t), receivedAt=iso(max(t, BASE) + 3000),
                         open=price, high=price, low=price, close=price, volume="1"))
    row = dict(symbol=symbol, kind=kind, status=status, bars=bars if status == "AVAILABLE" else [])
    data = dict(schemaVersion=1, interval="1m", source="BINANCE_USDM_PUBLIC_REST", sentinelCloseAt=iso(m30),
                closeAt=iso(close), publishedAt=iso(close + 4000), validUntil=iso(close + MINUTE),
                budget=dict(used=1, remaining=9, limit=10, observed=1, local=1, circuitUntil=0), rows=[row])
    key = "b" * 64
    results = [] if kind != "CANDIDATE" else [
        dict(symbol=symbol, side=side, state=state, observationId=f"{key}:{symbol}:{side}",
             sourceTime=iso(m30), m5CloseAt=iso(m5), evidenceTime=iso(m5 + 1000), expiresAt=iso(m5 + 300000))]
    counts = {s: sum(r["state"] == s for r in results) for s in ("HOT", "OBSERVING", "COLD", "UNKNOWN")}
    feed = dict(schemaVersion=1, modelVersion="COMPASS_M5_TREND_V0_3_PULLBACK_HOT", source=data["source"],
                sentinelMode="LIVE_DEV_PUBLIC", status="CURRENT", acquisitionStatus="READY", sentinelCloseAt=iso(m30),
                sentinelAvailableAt=iso(m30 + 1000), asOfAt=iso(m30 + 1000), validUntilAt=iso(m30 + 1800000),
                snapshotFingerprint=key, eligibleCount=len(results), counts=counts, results=results)
    return data, dict(schemaVersion=1, feed=feed, receivedAt=iso(close + 5000))


class Contract(unittest.TestCase):
    def test_closed_availability_price_and_schema(self):
        for field, value in [("openAt", iso(BASE)), ("receivedAt", iso(BASE + 4900)), ("high", "0"),
                             ("close", "NaN"), ("extra", True), ("symbol", "ETHUSDT")]:
            data, _ = sample(0)
            data["rows"][0]["bars"][-1][field] = value
            with self.assertRaises(Invalid):
                Snapshot(data, BASE + 5000)
        data, _ = sample(0)
        last = Snapshot(data, BASE + 5000).available[PAIR][-1]
        self.assertEqual((last["openTime"], last["closeTime"], last["closed"]), (BASE - MINUTE, BASE - 1, True))
        for now in (BASE + 3999, BASE + MINUTE):
            with self.assertRaises(Invalid):
                Snapshot(data, now)
        data["rows"] *= 2
        with self.assertRaisesRegex(Invalid, "DUPLICATE_SYMBOL"):
            Snapshot(data, BASE + 5000)
        with self.assertRaises(Invalid):
            parse('{"rows":[],"rows":[]}')

    def test_posix_and_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            folder.chmod(0o750)
            path = folder / "paper-m1-v1.json"
            def read():
                return read_export(path, os.getuid(), os.getgid())
            with self.assertRaises(Invalid):
                read()
            data = sample(0)[0]
            path.write_text(json.dumps(data))
            path.chmod(0o640)
            self.assertEqual(data, read())
            with self.assertRaises(Invalid):
                read_export(path, os.getuid() + 1, os.getgid())
            path.chmod(0o644)
            with self.assertRaises(Invalid):
                read()
            path.chmod(0o640)
            link = folder / "link"
            link.symlink_to(path)
            with self.assertRaises(Invalid):
                read_export(link, os.getuid(), os.getgid())
            os.link(path, folder / "other")
            with self.assertRaises(Invalid):
                read()


class Paired(unittest.TestCase):
    def setUp(self):
        context = simulation(True)
        self.core = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        self.trial = Trial(self.core, lambda: self.now, lambda: None)

    def poll(self, n, **kwargs):
        self.now = BASE + n * MINUTE + 5000
        return self.trial.poll(*sample(n, **kwargs))

    def test_hot_dedup_then_continuity_exit_no_compass(self):
        for n in range(5):
            self.assertFalse(self.poll(n)["fills"])
        result = self.poll(5)
        self.assertEqual(len(result["fills"]), 2)
        self.assertEqual(result["fills"][0]["price"], result["fills"][1]["price"])
        self.assertEqual(result["arms"]["HOT"]["open"][PAIR]["mark"], 122)
        self.assertFalse(self.poll(5)["fills"])
        for n in (6, 7):
            self.now = BASE + n * MINUTE + 5000
            data, envelope = sample(n, kind="CONTINUITY_ONLY")
            data["sentinelCloseAt"] = None
            envelope["feed"] = None
            result = self.trial.poll(data, envelope)
        self.assertEqual(len(result["fills"]), 2)
        self.assertEqual(result["arms"]["HOT"], result["arms"]["HOT_OBSERVING"])
        for arm in ARMS:
            metrics = result["arms"][arm]
            self.assertFalse(metrics["open"])
            self.assertEqual(metrics["counts"]["exits"], 1)
            self.assertEqual(metrics["grossClosed"], Decimal("1.9508"))
            self.assertEqual(metrics["netClosed"], Decimal("1.8278002"))
            self.assertGreater(metrics["maxDrawdown"], 0)

    def test_observing_differential(self):
        for i in range(8):
            result = self.poll(i, state="OBSERVING" if i <= 5 else "COLD")
        self.assertEqual(result["arms"]["HOT"]["counts"]["entries"], 0)
        self.assertEqual(result["arms"]["HOT_OBSERVING"]["counts"]["exits"], 1)
        self.assertEqual(result["arms"]["HOT"]["refused"]["CONTROL_OBSERVING"], 1)

    def test_disqualified_or_wrong_side(self):
        for n in range(5):
            self.poll(n)
        self.assertFalse(self.poll(5, state="UNKNOWN")["fills"])
        for n in range(6, 13):
            self.assertFalse(self.poll(n, side="SHORT")["fills"])
        self.assertGreater(self.trial.books[0].refused["SIDE_MISMATCH"], 0)

    def test_expired_removed_and_gap(self):
        for n in range(5):
            self.poll(n)
        data, env = sample(5)
        self.now = BASE + 5 * MINUTE + 5000
        env["feed"]["results"][0]["expiresAt"] = iso(self.now)
        self.assertFalse(self.trial.poll(data, env)["fills"])
        for n in range(6, 10):
            self.assertFalse(self.poll(n, kind="CONTINUITY_ONLY")["fills"])
        self.assertFalse(self.poll(11)["fills"])
        self.assertEqual(self.trial.failures["SERIES_GAP"], 1)

    def test_missing_capacity_progressive_and_conflict(self):
        self.poll(0)
        for status in ("CAPACITY", "BUDGET", "PAPER_HTTP_ERROR", "BACKOFF", "PENDING"):
            n = len(self.trial.coverage)
            result = self.poll(n, status=status)
            self.assertEqual(result["symbolMinutes"][status], 1)
            self.assertEqual(result["newBars"], 0)
        data, env = sample(n)
        data["publishedAt"] = iso(self.now)
        self.assertEqual(self.trial.poll(data, env)["newBars"], 1)
        self.assertEqual(self.trial.poll(data, env)["newBars"], 0)
        data["rows"][0]["bars"][-1]["volume"] = "999"
        with self.assertRaisesRegex(Invalid, "BAR_CONFLICT|PUBLICATION_CONFLICT"):
            self.trial.poll(data, env)
        with self.assertRaisesRegex(Invalid, "SOURCE_REPLAY"):
            self.trial.poll(*sample(n))

    def test_session_guard_revoke_and_replay(self):
        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()):
            token = (1, 2, BASE * 1_000_000)
            ticks = iter(range(6))
            i = 0
            def capture():
                return sample(i)
            def advance(_):
                nonlocal i
                i = next(ticks) + 1
            def invoke(scope):
                run(self.core, capture, lambda: BASE + i * MINUTE + 5000, scope, Path(tmp), advance, True)
            with self.assertRaisesRegex(RuntimeError, "REVOKED"):
                invoke(lambda: token if i < 4 else (1, 3, token[2]))
            path, = Path(tmp).iterdir()
            records = [json.loads(line) for line in path.read_text().splitlines()]
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual([r["status"] for r in records], ["PREFLIGHT", "START", "POLL", "POLL", "POLL", "STOP"])
            self.assertFalse(any(r.get("fills") for r in records))
            with self.assertRaisesRegex(RuntimeError, "ALREADY_RESERVED"):
                invoke(lambda: token)
            with self.assertRaisesRegex(RuntimeError, "OUTSIDE_WINDOW"):
                invoke(lambda: (1, 3, 0))

    def test_original_signal_expires_even_on_new_hot(self):
        with patch.dict(sample.__globals__, BASE=BASE - 2 * MINUTE):
            for n in range(5):
                self.poll(n)
            self.assertIn(PAIR, self.trial.books[0].pending)
            result = self.poll(5)
            self.assertFalse(result["fills"])
            self.assertEqual(result["arms"]["HOT"]["refused"]["ENTRY_INVALIDATED"], 1)

    def test_missing_m1_and_stale_join_do_not_start(self):
        for n in range(3):
            self.now = BASE + n * MINUTE + 5000
            data, env = sample(n)
            if n == 0:
                data["rows"] = []
            elif n == 1:
                data["rows"] = sample(n, status="CAPACITY")[0]["rows"]
            else:
                env["feed"]["sentinelCloseAt"] = iso(BASE - MINUTE)
            with self.assertRaises(Invalid):
                self.trial.poll(data, env)
            self.assertIsNone(self.trial.started)

    def test_pending_entry_removed_and_positions_mark_stale(self):
        for n in range(5):
            self.poll(n)
        result = self.poll(5, kind="CONTINUITY_ONLY")
        self.assertFalse(result["fills"])
        self.assertEqual(result["arms"]["HOT"]["refused"]["ENTRY_INVALIDATED"], 1)
        for n in range(6, 11):
            result = self.poll(n)
        self.assertTrue(result["arms"]["HOT"]["open"])
        gap = self.poll(11, status="BUDGET")
        self.assertTrue(gap["arms"]["HOT"]["open"][PAIR]["stale"])
        self.assertFalse(gap["fills"])
        self.assertFalse(self.poll(12, kind="CONTINUITY_ONLY")["fills"])
        self.assertEqual(len(self.poll(13, kind="CONTINUITY_ONLY")["fills"]), 2)

    def test_file_to_private_journal_with_fixed_http_double(self):
        import paper_m1
        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()):
            directory = Path(tmp)
            folder = directory / "published"
            folder.mkdir()
            folder.chmod(0o750)
            export = folder / "paper-m1-v1.json"
            now = BASE + 5000
            token = (1, 2, (BASE - 352 * MINUTE) * 1_000_000)
            calls = []
            def prepare():
                data, envelope = sample((now - BASE) // MINUTE)
                export.write_text(json.dumps(data))
                export.chmod(0o640)
                http.return_value.getresponse.return_value.status = 200
                http.return_value.getresponse.return_value.read.return_value = json.dumps(envelope["feed"]).encode()
            def sleep(_):
                nonlocal now
                now += MINUTE
                prepare()
            def read(path, uid, gid):
                calls.append(path)
                return read_export(path, os.getuid(), os.getgid())
            with (patch.object(paper_m1, "EXPORT", export), patch.object(paper_m1, "read_export", read),
                  patch.object(paper_m1.pwd, "getpwnam"), patch.object(paper_m1.grp, "getgrnam"),
                  patch.object(paper_m1.http.client, "HTTPConnection") as http, patch.object(paper_m1, "now_ms", lambda: now)):
                prepare()
                run(self.core, paper_m1.capture, lambda: now, lambda: token, directory / "state", sleep, True)
                self.assertEqual(calls, [export] * 8)
                self.assertEqual(http.call_count, 8)
                for call in http.call_args_list:
                    self.assertEqual(call.args, ("127.0.0.1", 4177))
                for call in http.return_value.request.call_args_list:
                    self.assertEqual(call.args, ("GET", "/api/compass?profile=M30"))
            path, = (directory / "state").iterdir()
            records = [json.loads(line) for line in path.read_text().splitlines()]
            self.assertEqual([r["status"] for r in records].count("START"), 1)
            self.assertEqual(records[-1]["status"], "STOP")
            self.assertEqual(records[-1]["observedMinutes"], 8)
            self.assertEqual(records[-1]["arms"]["HOT"], records[-1]["arms"]["HOT_OBSERVING"])
            self.assertEqual(records[-1]["arms"]["HOT"]["counts"]["exits"], 1)

    def test_ten_shared_windows_and_one_waiting(self):
        for i in range(6):
            self.now = BASE + i * MINUTE + 5000
            data, env = sample(i)
            for index in range(10):
                other, feed = sample(i, symbol=f"TEST{index}USDT", status="AVAILABLE" if index < 9 else "CAPACITY")
                data["rows"].extend(other["rows"])
                env["feed"]["results"].extend(feed["feed"]["results"])
            env["feed"]["counts"]["HOT"] = env["feed"]["eligibleCount"] = 11
            data["budget"].update(used=10, local=10, remaining=0)
            result = self.trial.poll(data, env)
        self.assertEqual(result["newBars"], 10)
        self.assertEqual(len(result["fills"]), 20)
        self.assertEqual(result["symbolMinutes"], {"AVAILABLE": 60, "CAPACITY": 6})
        self.assertEqual(result["arms"]["HOT"]["counts"]["entries"], 10)
        self.assertEqual(result["arms"]["HOT"], result["arms"]["HOT_OBSERVING"])


class Boundary(unittest.TestCase):
    def test_missing_scope_stops_before_worker_or_feed(self):
        import paper_ab
        import paper_m1
        with (tempfile.TemporaryDirectory() as tmp, patch.object(paper_m1, "SCOPE", Path(tmp) / "absent"),
              patch.object(paper_ab.sys, "argv", ["paper_ab.py", "--run"]),
              patch.object(paper_ab.os, "geteuid", return_value=1000),
              patch.object(paper_ab.os, "umask"), patch.object(paper_ab.signal, "signal"),
              patch.object(paper_ab, "simulation") as worker, patch.object(paper_ab, "capture") as capture):
            with self.assertRaisesRegex(RuntimeError, "PAPER_SCOPE_ABSENT"):
                paper_ab.main()
            worker.assert_not_called()
            capture.assert_not_called()
