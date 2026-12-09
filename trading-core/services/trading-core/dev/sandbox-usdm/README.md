# Binance USD-M demo boundary

Official REST testnet origin: `https://demo-fapi.binance.com`. The legacy `testnet.binancefuture.com` harness is not used. This separate one-shot check is offline only until dedicated demo credentials and a bounded order lifecycle are verified. It never reads `.env.local` or starts Core strategies.

Run: `node dev/sandbox-usdm/one-shot.mjs --offline`

The output is synthetic. `SIGNED_BALANCE_OK` means the signature and response contract were exercised against a mock, not that a Binance account was reached. Lifecycle states are a fixture, not submitted orders. The only permitted request in the module is a signed demo balance read; order submission is deliberately unavailable while dedicated credentials are absent.

For a later separately controlled demo balance check, place dedicated USD-M demo keys only in `~/.config/axodus/binance-usdm-demo.json`, owned by the current user, mode 0600, with fields `environment` equal to `BINANCE_USDM_DEMO`, `apiKey`, and `apiSecret`. Do not use mainnet or `.env.local` keys. The executable currently refuses live mode; the sandbox identity and controlled order lifecycle must be verified before enabling it.
