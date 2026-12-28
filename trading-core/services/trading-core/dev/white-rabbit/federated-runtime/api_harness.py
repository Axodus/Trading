"""Offline HTTP harness: candidate API + candidate throttler hooks + fixture REST."""
import importlib.metadata
import json
import os
import sys
import time
from pathlib import Path
from types import MethodType, SimpleNamespace

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
import uvicorn

ROOT = Path("/workspace")
sys.path.insert(0, str(ROOT / "hummingbot-api"))


# The runner builds the candidate gitlink from source in this isolated container
# before starting the API. These imports therefore resolve to that wheel.
from hummingbot import __file__ as hummingbot_package_path
from hummingbot.core.api_throttler.async_throttler import AsyncThrottler
from hummingbot.core.api_throttler.federated_priority import FederatedPriorityAsyncThrottler
from hummingbot.data_feed.candles_feed.candles_base import CandlesBase as InstalledCandlesBase
from hummingbot.data_feed.candles_feed.binance_perpetual_candles.binance_perpetual_candles import (
    BinancePerpetualCandles,
)

CandidateCandlesBase = InstalledCandlesBase
from services.federated_market_data import FederatedMarketDataBudget, FederatedPolicy
from services.market_data_service import MarketDataService
from routers.market_data import router as market_data_router

assert str(hummingbot_package_path).startswith("/tmp/core-installed/")
assert issubclass(FederatedPriorityAsyncThrottler, AsyncThrottler)
assert issubclass(BinancePerpetualCandles, InstalledCandlesBase)

metrics = {"simulatedRestRequests": 0, "feedStarts": 0}


def fixture_rows(now_seconds):
    latest_open = (int(now_seconds) // 60) * 60 - 60
    first_open = latest_open - 49 * 60
    rows = []
    for index in range(50):
        open_time = first_open + index * 60
        rows.append([
            open_time * 1000, "100", "101", "99", "100.5", "2",
            (open_time + 59) * 1000, "200", 5, "1", "100", "0",
        ])
    return rows


class SimulatedRestAssistant:
    def __init__(self, throttler):
        self.throttler = throttler

    async def execute_request(self, *, throttler_limit_id, **kwargs):
        async with self.throttler.execute_task(throttler_limit_id):
            metrics["simulatedRestRequests"] += 1
            return fixture_rows(time.time())


original_attach = CandidateCandlesBase.attach_federated_transport


def attach_candidate_transport(feed, throttler, budget, feed_key, priority):
    original_attach(feed, throttler, budget, feed_key, priority)
    feed._api_factory = SimpleNamespace(
        get_rest_assistant=lambda: _resolved(SimulatedRestAssistant(throttler))
    )

    def start_fixture(self):
        metrics["feedStarts"] += 1
        parsed = self._parse_rest_candles(fixture_rows(time.time()))
        self._candles.extend(parsed)

    feed.start = MethodType(start_fixture, feed)


async def _resolved(value):
    return value


# Patch only the concrete Hummingbot feed's Python base methods. NetworkBase,
# BinancePerpetualCandles, CandlesFactory, AsyncThrottler and the API route stay real.
InstalledCandlesBase.attach_federated_transport = attach_candidate_transport
InstalledCandlesBase.fetch_candles = CandidateCandlesBase.fetch_candles

raw_policy = Path(os.environ["AXODUS_FED_POLICY_PATH"]).read_bytes()
budget = FederatedMarketDataBudget(FederatedPolicy(
    os.environ["AXODUS_FED_POLICY_PATH"], os.environ["AXODUS_FED_POLICY_SHA256"]
))
# This harness starts after the fixture's simulated warmup. The production startup
# quiet window remains covered by the focused API tests and is not shortened in code.
budget._started_monotonic = time.monotonic() - 61
service = MarketDataService(connector_service=object(), federated_budget=budget)

app = FastAPI()
app.state.market_data_service = service
app.state.harness_metrics = metrics
app.include_router(market_data_router)


@app.middleware("http")
async def fixture_auth(request: Request, call_next):
    from services.federated_market_data import is_scoped_market_data_auth

    authorized = is_scoped_market_data_auth(
        request.headers.get("authorization"), request.method, request.url.path,
        os.environ["AXODUS_FED_MARKET_DATA_TOKEN"],
    )
    if request.url.path == "/market-data/candles" and request.method == "POST" and not authorized:
        return JSONResponse(status_code=401, content={"detail": "FED_MARKET_DATA_AUTH_REQUIRED"})
    request.state.federated_market_data_token = authorized
    return await call_next(request)


@app.get("/__offline_health")
async def offline_health():
    return {
        "ready": True,
        "candidateThrottlerClass": type(next(iter(budget._throttlers.values()))).__name__
        if budget._throttlers else "NOT_CREATED",
        "nativeThrottlerBase": FederatedPriorityAsyncThrottler.__mro__[1].__name__,
        "sharedThrottlerInstances": len(budget._throttlers),
        "installedCoreVersion": importlib.metadata.version("hummingbot"),
        "installedCoreSourceRevision": os.environ["AXODUS_BUILT_CORE_SOURCE_REVISION"],
        "candidateWheelSha256": os.environ["AXODUS_BUILT_CORE_WHEEL_SHA256"],
        "simulatedRestRequests": metrics["simulatedRestRequests"],
        "feedStarts": metrics["feedStarts"],
        "connectedToExternalNetwork": False,
        "dockerSocketMounted": False,
    }


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000, access_log=False)
