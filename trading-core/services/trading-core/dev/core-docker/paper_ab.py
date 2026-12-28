"""Microtrend v3 paired paper experiment. No external transport or exchange configuration."""
import collections
import contextlib
import hashlib
import json
import os
import select
import signal
import subprocess
import sys
import time
from decimal import Decimal as D, getcontext
from pathlib import Path

from paper_m1 import MINUTE, SESSION, Invalid, Snapshot, capture, check, iso, millis, now_ms, scope_identity

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[4] / "quants-lab"))
sys.path.insert(0, str(HERE.parent / "microtrend-paper"))
from microtrend_source import EXPECTED_SOURCE_HASH, MicrotrendConfig, MicrotrendScalperStrategy, source_hash
from core.quant_simulation.models import ClosedTradeResult

STATE = Path.home() / ".local/state/axodus-paper-m1"

getcontext().prec = 65
IMAGE = "sha256:b0386defec86e0d35c2cb6546957e97a88d05b37ac19d6103ab892e2a7fcfba3"
ARMS = ("HOT", "HOT_OBSERVING")
CAPITAL, SLIP, FEE = D("100000"), D("0.0002"), D("0.0005")
# Same DEV research parameters as compass-paper-fixture.py. Never optimize on the trial.
PARAMS = {
    "ma_flat_epsilon_bps": "0.5", "ema9_entry_proximity_bps": "1500.0",
    "ema21_entry_proximity_bps": "8.0", "ema21_pullback_proximity_bps": "10.0",
    "wma50_pullback_proximity_bps": "15.0", "quantity_or_notional": "1.0",
    "holding_period_ms": 1000, "jev_observation_window_ms": 60000,
    "jev_min_observations": 3, "jev_min_persistence_ratio": "0.6",
    "jev_aggression_threshold": "0.2", "jev_ofi_threshold": "0.1",
}
CONFIG = MicrotrendConfig(**PARAMS)


@contextlib.contextmanager
def simulation(fixture):
    check(source_hash() == EXPECTED_SOURCE_HASH, "MICROTREND_SOURCE_MISMATCH")
    command = ["docker", "run", "--pull=never", "--rm", "-i", "--network=none", "--read-only",
               "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=48", "--memory=384m", "--cpus=1"]
    for name in ("paper-ab-core.mjs", "compass-paper-gate.mjs"):
        command += ["--mount", f"type=bind,src={HERE / name},dst=/app/trading-core/services/trading-core/scripts/{name},readonly"]
    command += [IMAGE, "node", "scripts/paper-ab-core.mjs", "fixture" if fixture else "paper"]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as child:
        def call(**message):
            child.stdin.write(json.dumps(message, separators=(",", ":")) + "\n")
            child.stdin.flush()
            if not select.select([child.stdout], [], [], 6)[0]:
                raise RuntimeError("CORE_TIMEOUT")
            line = child.stdout.readline()
            if not line:
                raise RuntimeError("CORE_UNAVAILABLE")
            response = json.loads(line)
            if (response["provider"], response["realOrderGate"], response["fixture"]) != ("simulation", "CLOSED", fixture):
                raise RuntimeError("CORE_BOUNDARY")
            return response["result"]
        try:
            yield call
        finally:
            child.stdin.close()
            try:
                child.wait(timeout=8)
            except subprocess.TimeoutExpired:
                child.kill()
                raise


def decide(strategy, bar, qty):
    stamp = iso(bar["closeTime"] + 1)
    return strategy.decide({
        "marketStateId": f"{bar['symbol']}:{stamp}", "marketTime": stamp, "observedAt": bar["receivedAt"],
        "validityContext": "historical", "marketPrice": bar["close"], "timeframe": bar["interval"],
        "candleClosed": bar["closed"], "microstructureSnapshots": (),
    }, D(qty))


class Book:
    def __init__(self, arm):
        self.arm = arm
        self.positions, self.pending, self.strategies = {}, {}, {}
        self.trades = collections.defaultdict(list)
        self.counts = collections.Counter(evaluations=0, candidatesWithBars=0, signals=0, entries=0, exits=0)
        self.refused = collections.Counter()
        self.fees = self.slippage = self.realized = self.drawdown = D(0)
        self.peak = CAPITAL

    def refuse(self, symbol, reason):
        self.refused[reason] += 1
        self.pending.pop(symbol, None)
        # No external reject callback in v3. Re-warm flat strategies and restore loss/cooldown history.
        if symbol not in self.positions:
            self.strategies.pop(symbol, None)

    def settle(self, symbol, close, reference, pending, core, clock, guard):
        decision, signal_at, expires = pending
        opening = decision.action == "ENTER"
        sign = 1 if decision.side == "BUY" else -1
        price = reference * (1 + SLIP * sign)
        fee, slip = price * FEE, abs(price - reference)
        old = self.positions.get(symbol)
        if D(decision.quantity) != 1 or opening != (old is None) or old and sign != -old["qty"]:
            raise RuntimeError("POSITION_MISMATCH")
        if opening and sum(p["price"] for p in self.positions.values()) + price + fee > CAPITAL + self.realized - self.fees:
            self.refuse(symbol, "CAPITAL_LIMIT")
            return None
        guard()
        result = core(op="fill", arm=self.arm, action=decision.action, side=decision.side, symbol=symbol,
                      price=str(price), reference=str(reference), signalAt=signal_at, expires=expires, now=clock())
        if result.get("refused"):
            if opening:
                self.refuse(symbol, result["refused"])
            return None
        at = iso(result["at"])
        if opening:
            self.positions[symbol] = {"qty": sign, "price": price, "fee": fee, "slip": slip, "at": at}
            self.counts["entries"] += 1
        else:
            gross = (price - old["price"]) * old["qty"]
            fees = old["fee"] + fee
            trade = ClosedTradeResult(result["id"], "BUY" if sign == -1 else "SELL", D(1), old["at"], at,
                                      old["price"], price, gross, fees, old["slip"] + slip, gross - fees)
            self.trades[symbol].append(trade)
            self.strategies[symbol].on_trade_closed(trade)
            self.realized += gross
            del self.positions[symbol]
            self.counts["exits"] += 1
        self.fees += fee
        self.slippage += slip
        del self.pending[symbol]
        return dict(result, action=decision.action, arm=self.arm, symbol=symbol, signalAt=iso(signal_at),
                    observedClose=iso(close), fee=fee, slippage=slip)

    def step(self, symbol, bars, gate, gap, core, clock, guard):
        bar = bars[-1]
        close = bar["closeTime"] + 1
        allowed = gate and gate["allowed"] and (self.arm != "HOT" or gate["hotOnly"])
        if allowed:
            self.counts["candidatesWithBars"] += 1
        if gap and symbol not in self.positions:
            self.strategies.pop(symbol, None)
        event = None
        pending = self.pending.get(symbol)
        if pending:
            decision, signal_at, expires = pending
            if decision.action == "ENTER" and (not allowed or gap or clock() >= expires or
                    gate["side"] != ("LONG" if decision.side == "BUY" else "SHORT")):
                self.refuse(symbol, "ENTRY_INVALIDATED")
            else:
                event = self.settle(symbol, close, D(bar["close"]), pending, core, clock, guard)
        if symbol not in self.strategies:
            model = self.strategies[symbol] = MicrotrendScalperStrategy(CONFIG)
            for warm in bars[:-1]:
                if decide(model, warm, 0).action != "NO_ACTION":
                    raise RuntimeError("UNEXPECTED_BACKFILL_ACTION")
            for trade in self.trades[symbol]:
                model.on_trade_closed(trade)
        decision = decide(self.strategies[symbol], bar, self.positions.get(symbol, {}).get("qty", 0))
        self.counts["evaluations"] += 1
        if decision.action == "ENTER":
            self.counts["signals"] += 1
            if not allowed:
                self.refuse(symbol, "CONTROL_OBSERVING" if gate and gate["allowed"] else
                            gate["reason"] if gate else "NO_CURRENT_ELIGIBILITY")
            elif clock() >= millis(gate["expiresAt"]) or clock() >= close + MINUTE:
                self.refuse(symbol, "SIGNAL_EXPIRED")
            elif gate["side"] != ("LONG" if decision.side == "BUY" else "SHORT"):
                self.refuse(symbol, "SIDE_MISMATCH")
            else:
                self.pending[symbol] = (decision, clock(), millis(gate["expiresAt"]))
        elif decision.action == "EXIT":
            self.pending[symbol] = (decision, clock(), None)
        elif decision.action != "NO_ACTION":
            raise RuntimeError("UNKNOWN_DECISION")
        return event

    def report(self, marks, close):
        unrealized = D(0)
        positions = {}
        for symbol, pos in self.positions.items():
            at, price = marks[symbol]
            pnl = (price - pos["price"]) * pos["qty"]
            unrealized += pnl
            positions[symbol] = dict(pos, markAt=iso(at), stale=at != close, mark=price, grossOpen=pnl)
        equity = CAPITAL + self.realized + unrealized - self.fees
        self.peak = max(self.peak, equity)
        self.drawdown = max(self.drawdown, self.peak - equity)
        closed = [trade for trades in self.trades.values() for trade in trades]
        return dict(counts=dict(self.counts), refused=dict(self.refused), grossClosed=self.realized,
                    netClosed=sum((t.net_pnl for t in closed), D(0)), fees=self.fees, slippageIncluded=self.slippage,
                    grossOpen=unrealized, markedNet=equity - CAPITAL, maxDrawdown=self.drawdown,
                    open=positions, pending={s: d.action for s, (d, _, _) in self.pending.items()})


class Trial:
    def __init__(self, core, clock, guard):
        self.core, self.clock, self.guard = core, clock, guard
        self.books = [Book(arm) for arm in ARMS]
        self.marks, self.last_bars, self.coverage = {}, {}, {}
        self.last_published, self.digest, self.started = 0, None, None
        self.failures = collections.Counter()
        self.minutes = set()
        self.last_states = {}
        self.last_capture = None

    def poll(self, data, envelope):
        self.guard()
        snap = Snapshot(data, self.clock())
        check(snap.published >= self.last_published, "SOURCE_REPLAY")
        check(snap.published != self.last_published or snap.digest == self.digest, "PUBLICATION_CONFLICT")
        fresh = {}
        for symbol, bars in snap.available.items():
            previous = self.last_bars.get(symbol, {})
            for bar in bars:
                old = previous.get(bar["closeTime"])
                check(not old or bar == old, "BAR_CONFLICT")
            if bars[-1]["closeTime"] not in previous:
                fresh[symbol] = bars
        candidates = [s for s, r in snap.rows.items() if r["kind"] == "CANDIDATE"]
        joined = self.core(op="observe", now=self.clock(), envelope=envelope, m30=snap.m30,
                           candidates=candidates, close=snap.close, deadline=snap.deadline)
        self.guard()
        check(self.clock() < snap.deadline, "M1_EXPIRED_OR_FUTURE")
        gates = {r["symbol"]: r for r in joined["rows"] if r["symbol"] in candidates}
        self.last_published, self.digest = snap.published, snap.digest
        self.last_capture = {"publishedAt": iso(snap.published), "closeAt": iso(snap.close), "validUntil": iso(snap.deadline)}
        self.last_states = dict(collections.Counter(r["status"] for r in snap.rows.values()))
        first = self.started is None
        if first and not fresh.keys() & gates.keys():
            raise Invalid(joined["rejection"] or "AWAITING_JOINED_M1")
        self.minutes.add(snap.close)
        if joined["rejection"]:
            self.failures[joined["rejection"]] += 1
        # Invalidate outstanding entries even between closes. Never renew an old intent.
        for book in self.books:
            for symbol, (decision, _, expires) in list(book.pending.items()):
                gate = gates.get(symbol)
                if decision.action == "ENTER" and (not gate or not gate["allowed"] or
                        book.arm == "HOT" and not gate["hotOnly"] or self.clock() >= expires or
                        gate["side"] != ("LONG" if decision.side == "BUY" else "SHORT")):
                    book.refuse(symbol, "ENTRY_INVALIDATED")
        statuses = {}
        for symbol in set(snap.rows) | {r["symbol"] for r in joined["rows"]} | set().union(*(b.positions for b in self.books)):
            row = snap.rows.get(symbol)
            status = row["status"] if row else "MISSING"
            statuses[symbol] = status
            self.coverage[snap.close, symbol] = status
        fills = []
        for symbol, bars in sorted(fresh.items()):
            gap = symbol in self.marks and self.marks[symbol][0] + MINUTE != snap.close
            if gap:
                self.failures["SERIES_GAP"] += 1
            self.last_bars[symbol] = {bar["closeTime"]: bar for bar in bars}
            self.marks[symbol] = snap.close, D(bars[-1]["close"])
            for book in self.books:
                if symbol not in candidates and symbol not in book.positions:
                    book.strategies.pop(symbol, None)
                    continue
                event = book.step(symbol, bars, gates.get(symbol), gap, self.core, self.clock, self.guard)
                if event:
                    fills.append(event)
        self.guard()
        if first:
            if self.clock() >= snap.deadline:
                raise RuntimeError("SMOKE_WINDOW_ENDED")
            self.started = self.clock()
        return dict(close=iso(snap.close), published=iso(snap.published), snapshot=snap.digest,
                    compassReceived=envelope["receivedAt"], compassRejection=joined["rejection"],
                    compassHash=hashlib.sha256(json.dumps(envelope["feed"], sort_keys=True).encode()).hexdigest(),
                    eligibleGates={s: g["reason"] for s, g in gates.items()},
                    compassStates=dict(collections.Counter(r["state"] for r in joined["rows"])),
                    absent=len(set(candidates) - gates.keys()), budget=snap.budget,
                    m1=dict(collections.Counter(statuses.values())), newBars=len(fresh), fills=fills,
                    **self.report())

    def report(self):
        now = self.clock()
        counts = collections.Counter(self.coverage.values())
        total = sum(counts.values())
        return dict(start=iso(self.started) if self.started else None, at=iso(now),
                    sourceFailures=dict(self.failures), symbolMinutes=dict(counts), latestM1=self.last_states,
                    lastPublication=self.last_capture,
                    observedMinutes=len(self.minutes), availableFraction=counts["AVAILABLE"] / total if total else None,
                    arms={b.arm: b.report(self.marks, now // MINUTE * MINUTE) for b in self.books})


def reserve(directory, identity):
    directory.mkdir(parents=True, mode=0o700, exist_ok=True)
    info = directory.lstat()
    if directory.resolve() != directory or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise RuntimeError("PRIVATE_DIRECTORY_REQUIRED")
    key = hashlib.sha256(str(identity).encode()).hexdigest()[:24]
    path = directory / f"{key}.jsonl"
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    except FileExistsError:
        raise RuntimeError("SESSION_ALREADY_RESERVED") from None
    parent = os.open(directory, os.O_DIRECTORY)
    try:
        os.fsync(parent)
    finally:
        os.close(parent)
    return path, os.fdopen(fd, "w")


def run(core, capture_pair, clock, identity, directory, sleep, fixture=False):
    token = identity()
    # ctime is a local cap and anti-replay marker, never evidence of authorization on its own.
    issued = token[2] // 1_000_000
    initial = clock()
    if not issued <= initial < issued + SESSION:
        raise RuntimeError("SCOPE_OUTSIDE_WINDOW")
    end = issued + SESSION
    limit = time.monotonic() + (end - initial) / 1000
    path, journal = reserve(directory, token)

    def guard():
        if identity() != token or not issued <= clock() < end or time.monotonic() >= limit:
            raise RuntimeError("PAPER_REVOKED_OR_ENDED")

    def emit(status, **details):
        line = json.dumps(dict(status=status, fixture=fixture, **details), default=str, separators=(",", ":"))
        journal.write(line + "\n")
        journal.flush()
        os.fsync(journal.fileno())
        if status in ("PREFLIGHT", "START", "STOP"):
            print(line, flush=True)

    trial = Trial(core, clock, guard)
    with journal:
        emit("PREFLIGHT", pid=os.getpid(), journal=str(path), latestEnd=iso(end), strategy="microtrend-v3",
             sourceHash=EXPECTED_SOURCE_HASH, config=PARAMS, capital=CAPITAL, feeBps=5, slippageBps=2, seed="deterministic")
        reason = "SESSION_BOUND"
        try:
            while clock() < end and time.monotonic() < limit:
                guard()
                try:
                    data, envelope = capture_pair()
                    first = trial.started is None
                    check(isinstance(data, dict) and millis(data.get("publishedAt")) >= issued, "PRE_SESSION_EXPORT")
                    result = trial.poll(data, envelope)
                    cutoff = millis(data["validUntil"])
                    if cutoff % MINUTE:
                        end = min(end, cutoff)
                    emit("START" if first else "POLL", **result)
                except Invalid as exc:
                    code = str(exc)
                    if code not in ("M1_EXPIRED_OR_FUTURE", "M1_UNAVAILABLE"):
                        for book in trial.books:
                            for symbol, (decision, _, _) in list(book.pending.items()):
                                if decision.action == "ENTER":
                                    book.refuse(symbol, "INPUT_INVALID")
                    trial.failures[code] += 1
                    emit("NO_DECISION", reason=code, **trial.report())
                    if code in ("BAR_CONFLICT", "PUBLICATION_CONFLICT", "SOURCE_REPLAY", "DUPLICATE_SYMBOL"):
                        raise RuntimeError("SOURCE_CONFLICT") from exc
                if not trial.started and clock() - initial >= 120_000:
                    raise RuntimeError("NO_VALID_JOIN")
                sleep(max(0, min(5, (end - clock()) / 1000)))
        except BaseException as exc:
            reason = str(exc) if isinstance(exc, RuntimeError) else "INTERRUPTED"
            raise
        finally:
            emit("STOP", reason=reason, measuredSeconds=(clock() - trial.started) // 1000 if trial.started else 0,
                 **trial.report())


def main():
    if sys.argv[1:] == ["--self-test"]:
        import unittest
        import test_paper_ab
        result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromModule(test_paper_ab))
        return int(not result.wasSuccessful())
    if sys.argv[1:] == ["--status"]:
        path = max(STATE.glob("*.jsonl"), key=lambda p: p.lstat().st_mtime_ns, default=None)
        if not path:
            raise SystemExit("NO_PAPER_JOURNAL")
        if path.is_symlink() or path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077:
            raise SystemExit("UNTRUSTED_JOURNAL")
        with path.open() as journal:
            last = next((row for row in reversed(collections.deque(journal, maxlen=2)) if row.endswith("\n")), None)
            print(last or "NO_COMPLETE_RECORD", end="")
        return 0
    if sys.argv[1:] != ["--run"]:
        raise SystemExit("Choose --self-test or --run (requires an active PAPER_M1 export)")
    if os.geteuid() == 0:
        raise SystemExit("NON_ROOT_ONLY")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    scope_identity()  # No worker or localhost call if disarmed.
    with simulation(False) as core:
        run(core, capture, now_ms, scope_identity, STATE, time.sleep)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except RuntimeError as error:
        raise SystemExit(str(error)) from None
