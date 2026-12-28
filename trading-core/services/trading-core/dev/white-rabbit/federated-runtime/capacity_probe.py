"""Offline capacity probe; run with the pinned WP-00 image and read-only source mounts."""
import asyncio
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import time


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


root = Path('/candidate')
import hummingbot.core.api_throttler.async_throttler as native
assert Path(native.__file__).read_bytes() == (root / 'hummingbot/core/api_throttler/async_throttler.py').read_bytes()
priority = load('hummingbot.core.api_throttler.federated_priority',
                root / 'hummingbot/core/api_throttler/federated_priority.py')
from hummingbot.data_feed.candles_feed.binance_perpetual_candles.constants import CANDLES_ENDPOINT, RATE_LIMITS
api = load('fed_api_policy', '/api/services/federated_market_data.py')


async def main():
    now = time.time()
    utc = lambda t: time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(t))
    rev = 'a' * 40
    patch = 'b' * 64
    os.environ.update({
        'AXODUS_FED_M1_TRANSPORT_ENABLED': '1', 'AXODUS_FED_API_WORKERS': '1',
        'AXODUS_HUMMINGBOT_API_REVISION': rev, 'AXODUS_HUMMINGBOT_API_BASE_REVISION': api.FederatedPolicy.API_BASE_REVISION,
        'AXODUS_HUMMINGBOT_CORE_REVISION': rev, 'AXODUS_HUMMINGBOT_CORE_BASE_REVISION': api.FederatedPolicy.CORE_BASE_REVISION,
        'AXODUS_HUMMINGBOT_CORE_PATCH_SHA256': patch,
    })
    policy = {
        'schemaVersion': 1, 'policyId': 'capacity-fixture-only',
        'authorityRef': 'AXODUS-EXEC-MANDATE-FEDERATED-MARKET-DATA-01',
        'issuedAt': utc(now - 120), 'expiresAt': utc(now + 3600),
        'expectedApiRevision': rev, 'expectedApiBaseRevision': api.FederatedPolicy.API_BASE_REVISION,
        'expectedCoreRevision': rev, 'expectedCoreBaseRevision': api.FederatedPolicy.CORE_BASE_REVISION,
        'expectedCorePatchSha256': patch, 'instanceCount': 1, 'instanceId': 'offline',
        'rest': {'weightPer60s': 600, 'windowSeconds': 60, 'p0WeightPer60s': 300,
                 'p1WeightPer60s': 200, 'p2WeightPer60s': 100},
        'websocket': {'maxConnections': 10, 'maxSubscriptions': 10, 'controlMessagesPerSecond': 10,
                      'p0ControlMessagesPerSecond': 4, 'p1ControlMessagesPerSecond': 3,
                      'p2ControlMessagesPerSecond': 3, 'reconnectBaseMs': 250,
                      'reconnectMaxMs': 8000, 'reconnectMaxAttemptsPer5m': 20},
        'demand': {'p0': 3, 'p1': 5, 'p2': 2, 'uniqueSymbols': 10, 'historyCandles': 50},
    }
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / 'policy.json'
        raw = json.dumps(policy, sort_keys=True).encode()
        path.write_bytes(raw)
        budget = api.FederatedMarketDataBudget(api.FederatedPolicy(str(path), hashlib.sha256(raw).hexdigest()))
        budget._started_monotonic -= 61  # fixture warmup only
        priorities = ['P0'] * 3 + ['P1'] * 5 + ['P2'] * 2
        feeds = [(f'F{i}', priority_name) for i, priority_name in enumerate(priorities)]
        permits = await asyncio.gather(*(budget.admit_feed(key, p, 'binance_perpetual', RATE_LIMITS, {}) for key, p in feeds))
        throttler = permits[0][0]
        assert all(t is throttler for t, _ in permits)
        duplicate, evicted = await budget.admit_feed('F0', 'P0', 'binance_perpetual', RATE_LIMITS, {})
        assert duplicate is throttler and not evicted and len(budget._feeds) == 10

        async def request(p):
            with priority.request_priority(p):
                async with throttler.execute_task(CANDLES_ENDPOINT):
                    pass  # no exchange transport

        # Each phase is one kline request per feed. Retry/backfill are simulated, not unlimited.
        phase = {}
        for name in ('pairValidation', 'initialHistory', 'gapBackfill', 'oneRetry'):
            before = len(throttler._task_logs)
            await asyncio.gather(*(request(p) for _, p in feeds))
            logs = throttler._task_logs[before:]
            phase[name] = sum(x.weight for x in logs if x.rate_limit.limit_id == 'REQUEST_WEIGHT')
        rest = {}
        for lane in ('P0', 'P1', 'P2'):
            rest[lane] = sum(x.weight for x in throttler._task_logs
                             if x.rate_limit.limit_id == 'AXODUS_FED_REST_' + lane)
        total = sum(x.weight for x in throttler._task_logs if x.rate_limit.limit_id == 'REQUEST_WEIGHT')
        assert total == sum(phase.values()) == 40 and rest == {'P0': 12, 'P1': 20, 'P2': 8}

        # Fill lower-priority REST lanes directly through the native throttler, then prove P0 can proceed.
        small = priority.FederatedPriorityAsyncThrottler(RATE_LIMITS, {'p0': 6, 'p1': 4, 'p2': 2})
        for p, count in [('P1', 4), ('P2', 2), ('P0', 6)]:
            for _ in range(count):
                with priority.request_priority(p):
                    async with small.execute_task(CANDLES_ENDPOINT):
                        pass
        for p in ('P0', 'P1', 'P2'):
            with priority.request_priority(p):
                assert not small.execute_task(CANDLES_ENDPOINT).within_capacity()
        assert sum(x.weight for x in small._task_logs if x.rate_limit.limit_id == 'REQUEST_WEIGHT') == 12

        async def subscribe(key, p):
            await budget.websocket_open(key, p)
            await budget.websocket_subscribe(key)

        controls = []
        original_control = budget.control_message

        async def measured_control(p='P1'):
            await original_control(p)
            controls.append((time.monotonic(), p))

        budget.control_message = measured_control
        await asyncio.gather(*(subscribe(key, p) for key, p in feeds))
        assert len(budget._connections) == len(budget._subscriptions) == 10
        try:
            await budget.websocket_open('extra', 'P1')
        except api.FederatedPolicyError as error:
            assert 'CAPACITY_EXHAUSTED' in str(error)
        else:
            raise AssertionError('extra websocket admitted')
        delays = [budget.reconnect_delay(key, 1) for key, _ in feeds]
        for key, p in feeds:
            await budget.websocket_close(key)
        await asyncio.gather(*(subscribe(key, p) for key, p in feeds))
        delays += [budget.reconnect_delay(key, 2) for key, _ in feeds]
        try:
            budget.reconnect_delay('extra', 1)
        except api.FederatedPolicyError as error:
            assert 'RECONNECT_BUDGET_EXHAUSTED' in str(error)
        else:
            raise AssertionError('reconnect budget exceeded')
        assert len(budget._connections) == len(budget._subscriptions) == 10
        def peak_in_second(lane=None):
            times = [t for t, p in controls if lane is None or p == lane]
            return max(sum(0 <= t - prior < 1 for prior in times) for t in times)

        peaks = {lane: peak_in_second(lane) for lane in ('P0', 'P1', 'P2')}
        assert len(controls) == 20 and peak_in_second() <= 10
        assert all(peaks[lane] <= limit for lane, limit in zip(('P0', 'P1', 'P2'), (4, 3, 3)))
        print(json.dumps({'result': 'OFFLINE_CAPACITY_PASS', 'feeds': len(feeds), 'deduplicated': True,
                          'restWeightByPhase': phase, 'restWeightByPriority': rest, 'restWeightTotal': total,
                          'restSaturationFixture': {'total': 12, 'p0': 6, 'p1': 4, 'p2': 2, 'p0Protected': True},
                          'wsPeakConnections': 10, 'wsPeakSubscriptions': 10, 'wsControlMessages': len(controls),
                          'wsPeakControlPerSecond': peak_in_second(), 'wsPeakControlByLane': peaks,
                          'wsControlLimitPerSecond': 10, 'reconnectAttemptsInWindow': len(delays),
                          'reconnectLimitPer5m': 20, 'maxBackoffSeconds': max(delays), 'externalRequests': 0}, sort_keys=True))


if __name__ == '__main__':
    asyncio.run(main())
