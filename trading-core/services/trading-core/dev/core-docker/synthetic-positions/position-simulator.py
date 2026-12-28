"""Drive one admitted DEV proposal through the pinned native executor on a sealed tape."""

from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import sys
from types import SimpleNamespace


class NativeErrors(logging.Handler):
    def emit(self, record):
        if record.levelno >= logging.ERROR:
            raise ValueError("NATIVE_EXECUTOR_ERROR")


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def offline():
    interfaces = Path("/proc/net/dev").read_text().splitlines()[2:]
    return len(interfaces) == 1 and re.fullmatch(r"\s*lo:(\s+0){16}\s*", interfaces[0]) is not None


def deny_io(event, _arguments):
    if event.startswith("socket.") or event in ("subprocess.Popen", "os.system", "os.exec", "os.fork"):
        raise ValueError("SIMULATOR_EXTERNAL_IO_DENIED")


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def verify_digest(raw, expected):
    require(re.fullmatch(r"[0-9a-f]{64}", expected) and sha(raw) == expected, "SIMULATION_INPUT_DIGEST")


def money(value):
    require(type(value) is str and re.fullmatch(r"(?:0|[1-9][0-9]{0,23})(?:\.[0-9]{1,12})?", value),
            "SIMULATION_DECIMAL")
    result = Decimal(value)
    require(result > 0, "SIMULATION_PRICE")
    return result


def wire_decimal(number):
    text = format(number, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def read_tape(raw, expected_digest, pair):
    verify_digest(raw, expected_digest)
    from microtrend_inert.contract import parse
    tape = parse(raw)
    require(set(tape) == {"schema", "instrument", "pairDigest", "frames"}
            and tape["schema"] == "microtrend.lifecycle.tape.v1"
            and tape["instrument"] == "TEST-USDT" and tape["pairDigest"] == pair,
            "SIMULATION_TAPE_BINDING")
    frames = tape["frames"]
    require(type(frames) is list and 3 <= len(frames) <= 256, "SIMULATION_TAPE_LENGTH")
    steps = []
    for frame in frames:
        require(set(frame) == {"atMs", "price"} and type(frame["atMs"]) is int
                and 0 < frame["atMs"] < 2**53
                and (not steps or frame["atMs"] > steps[-1][0]), "SIMULATION_TAPE_CLOCK")
        steps.append((frame["atMs"], money(frame["price"])))
    return steps


def read_proposal(raw, expected_digest):
    verify_digest(raw, expected_digest)
    from microtrend_inert.contract import native_values, parse
    request = parse(raw)
    require(set(request) == {"schema", "mode", "authority", "entryAllowed", "executionAllowed",
                             "identity", "configuration", "validation"}
            and request["schema"] == "microtrend.lifecycle.request.v1"
            and request["mode"] == "DEV_OFFLINE_SYNTHETIC_ONLY" and request["authority"] == "NONE"
            and request["entryAllowed"] is request["executionAllowed"] is False, "SIMULATION_REQUEST_SCOPE")
    wire, identity, validated = (request[k] for k in ("configuration", "identity", "validation"))
    require(set(identity) == {"runId", "pairDigest", "proposalId", "proposalDigest", "intentId",
                              "configurationDigest", "executorId", "positionId"}
            and re.fullmatch(r"[0-9a-f]{32}", identity["runId"])
            and re.fullmatch(r"[0-9a-f]{64}", identity["pairDigest"]), "SIMULATION_REQUEST_IDENTITY")
    # Use the same JSON representation and digest as the PCM result producer.
    raw_config = json.loads(raw)["configuration"]
    config_digest = "sha256:" + sha(json.dumps(raw_config, separators=(",", ":"), sort_keys=True,
                                                allow_nan=False).encode())
    require(validated["schema"] == "microtrend.vertical.result.v1"
            and validated["mode"] == "DEV_OFFLINE_INERT"
            and validated["validity"] == "CURRENT_SYNTHETIC" and validated["state"] == "NOT_STARTED"
            and validated["validation"] == "VALIDATED_SYNTHETIC_ONLY"
            and validated["executionAllowed"] is False and validated["authority"] == "NONE"
            and validated["configuration"] == wire
            and validated["configurationDigest"] == identity["configurationDigest"] == config_digest,
            "SIMULATION_PCM_RECEIPT")
    require(wire["authority"] == "NONE" and wire["executionAllowed"] is wire["expired"] is False
            and wire["domain"] == "SYNTHETIC_DEV_RISK_POLICY_V1"
            and wire["variant"] in ("A1", "A2", "A3") and wire["instrument"] == "TEST-USDT"
            and wire["side"] in ("BUY", "SELL") and type(wire["leverage"]) is int and wire["leverage"] == 2
            and wire["position_duration"] is wire["realized_cost"] is None
            and identity["proposalId"] == validated["proposalId"] == wire["proposal_id"]
            and identity["intentId"] == validated["intentId"] == wire["intent_id"]
            and identity["proposalDigest"] == wire["digest"]
            and identity["executorId"] == validated["configurationId"] == wire["id"]
            and identity["positionId"] == wire["id"] + ":position",
            "SIMULATION_CONFIGURATION_BINDING")
    issued = datetime.fromisoformat(wire["issued_at"])
    expires = datetime.fromisoformat(wire["expires_at"])
    require(issued <= datetime.now(timezone.utc) < expires and 0 < (expires-issued).total_seconds() <= 30,
            "SIMULATION_PROPOSAL_EXPIRED")
    if type(wire["timestamp"]) is int:
        wire = {**wire, "timestamp": Decimal(wire["timestamp"])}
    typed = SimpleNamespace(**native_values(wire))
    plan = {key: wire[key] for key in ("instrument", "side", "variant", "quantity", "stop", "target")}
    plan.update(plannedCost=wire["planned_cost"], initialRisk=wire["initial_risk"])
    return identity, plan, typed


def execute_position(hb, plan, frames):
    from microtrend_inert.specialization import VENUE, specialize
    from simulation import MemoryTape

    tape = MemoryTape(hb, SimpleNamespace(identity=plan.id, entry=plan.entry))
    tape.now_ms, tape.mark = frames[0]
    kind = hb.common.OrderType.MARKET
    executor_base = hb.position.__base__
    runnable = sys.modules[executor_base.__base__.__module__]
    scheduled = []

    class IsolatedPosition(specialize(hb, produced_digest=plan.digest)):
        """Use the specialization's barriers on a native loop with an in-memory venue."""

        def __init__(self):
            self._bind(plan)
            config = hb.position_config(
                id=plan.id, timestamp=plan.timestamp, controller_id=plan.controller_id,
                connector_name=VENUE, trading_pair=plan.instrument, amount=plan.quantity,
                entry_price=plan.entry, side=hb.common.TradeType[plan.side], leverage=plan.leverage,
                triple_barrier_config=hb.barriers(open_order_type=kind),
            )
            hb.position.__init__(self, strategy=tape, config=config, update_interval=0)

        def place_order(self, *, connector_name, trading_pair, order_type, side, amount, price, position_action):
            require(connector_name == VENUE and trading_pair == plan.instrument and order_type == kind,
                    "SIMULATION_VENUE_ONLY")
            return tape.record(side, amount, price, position_action)

        async def _sleep(self, delay):
            pass  # Native shutdown is advanced by the tape, with no real clock wait.

    # The existing PCM loader denies scheduling and unrelated dependencies.
    # Capture only this one native coroutine, as in NE. No task or service is started.
    old_scheduler = runnable.safe_ensure_future
    position_module = sys.modules[hb.position.__module__]
    old_candidate = position_module.PerpetualOrderCandidate
    runnable.safe_ensure_future = scheduled.append
    position_module.PerpetualOrderCandidate = SimpleNamespace
    try:
        subject = IsolatedPosition()
        handler = NativeErrors()
        subject.logger().addHandler(handler)
        try:
            executor_base.start(subject)
            require(subject.status == hb.status.RUNNING and len(scheduled) == 1, "SIMULATION_START")
            return consume_frames(hb, tape, subject, scheduled[0], frames)
        finally:
            subject.logger().removeHandler(handler)
            for task in scheduled:
                task.close()
    finally:
        runnable.safe_ensure_future = old_scheduler
        position_module.PerpetualOrderCandidate = old_candidate


def consume_frames(hb, tape, subject, loop, frames):
    states = ["NOT_STARTED", "RUNNING"]
    fills = []
    seen = set()
    pending = None
    for at, price in frames:
        tape.now_ms, tape.mark = at, price
        if pending is not None:
            order, tracked = pending
            amount = order.amount
            fee = (amount * price * Decimal("0.0004")).quantize(Decimal("0.000000000001"))
            tape.fill(order, price, amount, fee)
            require(tracked.order is order and order.is_filled and len(order.order_fills) == 1,
                    "SIMULATION_NATIVE_FILL")
            [record] = order.order_fills.values()
            fills.append({"id": record.trade_id, "action": order.position.name, "side": order.trade_type.name,
                          "quantity": wire_decimal(record.fill_base_amount),
                          "price": wire_decimal(record.fill_price), "fee": wire_decimal(record.fee.amount),
                          "feeCurrency": "USDT"})
            pending = None
        try:
            require(loop.send(None) is None, "SIMULATION_NATIVE_TICK")
        except StopIteration:
            require(subject.status == hb.status.TERMINATED, "SIMULATION_NATIVE_LOOP_STOP")
        if subject.status.name != states[-1]:
            states.append(subject.status.name)
        if subject.status == hb.status.TERMINATED:
            break
        for tracked in (subject._open_order, subject._close_order):
            if tracked and tracked.order_id not in seen:
                require(pending is None, "SIMULATION_MULTIPLE_PENDING")
                seen.add(tracked.order_id)
                pending = tape.created(tracked), tracked
    opened = sum((Decimal(x["quantity"]) for x in fills if x["action"] == "OPEN"), Decimal(0))
    closed = sum((Decimal(x["quantity"]) for x in fills if x["action"] == "CLOSE"), Decimal(0))
    require(states == ["NOT_STARTED", "RUNNING", "SHUTTING_DOWN", "TERMINATED"]
            and subject.close_type.name in ("STOP_LOSS", "TAKE_PROFIT")
            and pending is None and not tape.listeners and opened == closed == subject.config.amount,
            "SIMULATION_TAPE_NO_COMPLETE_LIFECYCLE")
    return states, fills, subject.close_type.name, opened - closed


def main():
    require(sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode and offline(),
            "SIMULATOR_DISCONNECTED_REQUIRED")
    sys.addaudithook(deny_io)
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    sys.path.append("/runtime/lib/python3.12/site-packages")

    from microtrend_inert.native import load_native
    raw = sys.stdin.buffer.read(65537)
    require(0 < len(raw) <= 65536, "SIMULATION_REQUEST_SIZE")
    identity, plan, typed = read_proposal(raw, os.environ["CORE_LIFECYCLE_REQUEST_SHA256"])
    with Path("/trajectory/lifecycle-tape.json").open("rb") as stream:
        tape = stream.read(65537)
    require(0 < len(tape) <= 65536, "SIMULATION_TAPE_SIZE")
    frames = read_tape(tape, os.environ["LIFECYCLE_TAPE_SHA256"], identity["pairDigest"])
    _, hb, _ = load_native()
    # Copy only the NE tape implementation. Its historical orders or fills are never read.
    hb.events = sys.modules["hummingbot.core.event.events"]
    hb.flight = sys.modules["hummingbot.core.data_type.in_flight_order"]
    states, fills, reason, residual = execute_position(hb, typed, frames)
    require(offline(), "SIMULATION_NETWORK_ACTIVITY")
    for fill in fills:
        fill.update(executorId=identity["executorId"], positionId=identity["positionId"])
    result = {
        "schema": "microtrend.lifecycle.result.v1", "mode": "DEV_OFFLINE_SYNTHETIC_ONLY",
        "authority": "NONE", "entryAllowed": False, "executionAllowed": False,
        "requestSha256": sha(raw), "identity": identity, "plan": plan, "states": states,
        "closeReason": reason, "fills": fills, "residualBase": wire_decimal(residual),
        "requiresCoreReconciliation": bool(residual),
    }
    sys.stdout.write(json.dumps(result, ensure_ascii=False, separators=(",", ":"), allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError) as error:
        reason = str(error)
        print(reason if re.fullmatch(r"[A-Z0-9_]+", reason) else "SIMULATOR_HOLD", file=sys.stderr)
        raise SystemExit(1)
