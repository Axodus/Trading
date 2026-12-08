# Sentinel M30 DEV snapshot — 2026-12-08

This branch preserves the exact Sentinel M30 DEV package installed on the IdeaPad after the state persistence fix. It is a backup of the tested release, not a deployment or a production-readiness claim.

The package screens the supported perpetual-USDT universe at M30 closes without the former five-pair shortlist. It uses closed candles and quote volume to evaluate persistent movement, candle quality, and trend alignment. Three confirmed checks still require live liquidity and order-book validation before a row becomes Eligible. The scheduled watchdog publishes the same classified rows as the manual action. The service reads market data only and places no orders.

- `SENTINEL-M30-TRIAGE.tar.gz` is the exact installed archive. Its digest is in `SHA256SUMS`.
- `payload/` is the complete, inspectable archive, with a per-file manifest.
- The installed application writes compact state, bounds retained state and history, and preserves the previous package's consumed-close checks.
- No private policy files, credentials, state, receipts, audit ledger, live logs, or machine-specific sudo command are included.

## Verify offline

From this release directory:

```sh
sha256sum -c SHA256SUMS
node --test tests/store-transition.test.mjs
SENTINEL_DEV_BUNDLE="$PWD/SENTINEL-M30-TRIAGE.tar.gz" \
  SENTINEL_DEV_BUNDLE_SHA256="$(cut -d' ' -f1 SHA256SUMS)" \
  node --test tests/loopback.test.mjs
```

The store regression seeds the previous near-limit state, expands from 19 to 517 monitored pairs, and checks that the eight prior rounds remain. The loopback test uses simulated market data and checks manual and scheduled publication at full coverage. It does not connect to Binance or alter the running service. The live post-fix close is tracked separately.
