"""Restricted host for the existing Hummingbot candle route; no execution services."""
import os
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from routers.market_data import router
from services.federated_market_data import FederatedMarketDataBudget, is_scoped_market_data_auth
from services.market_data_service import MarketDataService

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.state.market_data_service = MarketDataService(
    connector_service=None, federated_budget=FederatedMarketDataBudget.from_environment())
app.include_router(router)


@app.middleware("http")
async def restrict(request: Request, call_next):
    allowed = is_scoped_market_data_auth(
        request.headers.get("authorization"), request.method, request.url.path,
        os.getenv("AXODUS_FED_MARKET_DATA_TOKEN"))
    if not allowed:
        return JSONResponse(status_code=403, content={"detail": "FED_ACCESS_CLOSED"})
    request.state.federated_market_data_token = True
    return await call_next(request)
