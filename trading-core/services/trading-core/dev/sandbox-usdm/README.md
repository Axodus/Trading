# Binance USD-M demo boundary

Official REST testnet origin: `https://demo-fapi.binance.com`. The legacy `testnet.binancefuture.com` harness is not used. This separate one-shot check is offline only until dedicated demo credentials and a bounded order lifecycle are verified. It never reads `.env.local` or starts Core strategies.

Run offline: `node dev/sandbox-usdm/one-shot.mjs --offline`

After dedicated demo credentials are provisioned, run exactly one authenticated balance read: `node dev/sandbox-usdm/one-shot.mjs --demo-balance`. This opt-in path makes one signed `GET /fapi/v3/balance` to the fixed HTTPS demo origin with normal TLS validation, a five-second timeout, no redirect or fallback, and no order endpoint. Output contains only a status, asset count, and request count; no balances, keys, or exchange error body. Failure prints a sanitized code and exits 2.

The output is synthetic. `SIGNED_BALANCE_OK` means the signature and response contract were exercised against a mock, not that a Binance account was reached. Lifecycle states are a fixture, not submitted orders. The only permitted request in the module is a signed demo balance read; order submission is deliberately unavailable while dedicated credentials are absent.

Place dedicated USD-M demo keys only in `~/.config/axodus/binance-usdm-demo.json`, owned by the invoking user, mode 0600, with exactly `environment` equal to `BINANCE_USDM_DEMO`, `apiKey`, and `apiSecret`. Provision them locally outside the repository; do not paste them into chat or use mainnet or `.env.local` keys. The file must be regular and unlinked, and is opened without following a symlink. The credential label is checked locally; a successful signed read is the exchange-side proof that the keys work in Demo. The separate order lifecycle remains unavailable.
