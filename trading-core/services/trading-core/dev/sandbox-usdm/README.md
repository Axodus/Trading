# Binance USD-M demo boundary

Official REST testnet origin: `https://demo-fapi.binance.com`. The legacy `testnet.binancefuture.com` harness is not used. This separate one-shot check is offline only until dedicated demo credentials and a bounded order lifecycle are verified. It never reads `.env.local` or starts Core strategies.

Run offline: `node dev/sandbox-usdm/one-shot.mjs --offline`

After dedicated demo credentials are provisioned, run exactly one authenticated balance read: `node dev/sandbox-usdm/one-shot.mjs --demo-balance`. This opt-in path makes one signed `GET /fapi/v3/balance` to the fixed HTTPS demo origin with normal TLS validation, a five-second timeout, no redirect or fallback, and no order endpoint. Output contains only a status, asset count, and request count; no balances, keys, or exchange error body. Failure prints a sanitized code and exits 2.

The `--offline` output is synthetic. `SIGNED_BALANCE_OK` in that mode means the signature and response contract were exercised against a mock, not that a Binance account was reached. Lifecycle states there are a fixture, not submitted orders.

Place dedicated USD-M demo keys only in `~/.config/axodus/binance-usdm-demo.json`, owned by the invoking user, mode 0600, with exactly `environment` equal to `BINANCE_USDM_DEMO`, `apiKey`, and `apiSecret`. Provision them locally outside the repository; do not paste them into chat or use mainnet or `.env.local` keys. The file must be regular and unlinked, and is opened without following a symlink. The credential label is checked locally; a successful signed read is the exchange-side proof that the keys work in Demo.

## Isolated Core Demo lifecycle

The separate `docker-compose.demo-usdm.yml` profile uses its own database and Docker network. It mounts only the dedicated Demo credential file read-only, never starts a strategy, and never joins the existing Core DEV or Sentinel stacks. The Core lifecycle records a fixed attempt and execution client ID durably before one Demo-only, post-only GTX limit submission. It then queries the exact ID, cancels, verifies the terminal exchange status, and checks own open orders and positions. HTTP 503 and transport ambiguity lead to exact lookup, never another POST. Unresolved results exit nonzero and retain the isolated database volume for investigation.

From the reconstruction root, the one-shot command is:

`AXODUS_DEMO_UID=$(id -u) AXODUS_DEMO_GID=$(id -g) docker compose -p axodus-demo-usdm -f docker-compose.demo-usdm.yml up --no-build --abort-on-container-exit --exit-code-from run`

Build the isolated image before that command with `AXODUS_DEMO_UID=$(id -u) AXODUS_DEMO_GID=$(id -g) docker compose -f docker-compose.demo-usdm.yml build --pull=false run`. A rerun uses the fixed durable attempt and must not submit a second order. Preserve the `axodus-demo-usdm_demo_order_pg` volume; `docker compose -p axodus-demo-usdm -f docker-compose.demo-usdm.yml down` stops only this project without deleting its volume. This is a one-shot Demo test, not a strategy or production execution path.
