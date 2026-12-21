# White Rabbit DEV risk lifecycle 01

Base 7362f8b. From the Trading root run
`sh trading-core/services/trading-core/dev/white-rabbit/run-risk.sh`.
See the adjacent README for fixture, cost, margin, accounting and timing assumptions.
The frozen experiment uses the locally tracked BTCUSDT file for scale only
(2,001 changes, median 0.379973 ATR, grid value 0.50). No holdout evaluated.

Observed in a disposable network-disabled Core container: native approval,
restart duplicate rejected across sides, protected stop while paused, new
M5 reentry, two instruments, short target, pyramiding refusal. Independent
TRADE_RISK, PORTFOLIO_RISK, NOTIONAL, CORRELATION, CONCURRENT and MARGIN
vetoes reached RISK_REJECTED. Original closed risk proof also passed.
11/11 CLI tests passed (replay, touch-replay, core-trace). TypeScript 5.9.3
no-emit passed with an existing local compiler.

Synthetic results only. Each variant used 12 isolated signals and eight
portfolio closes with four overlapping entries rejected.

| Variant | Isolated net | Portfolio net USDT | Mean R | Max DD USDT | Costs | Stops |
|---|---:|---:|---:|---:|---:|---:|
| A1 | 13.4037 | 11.5218 | .1446 | 52.5867 | 2.5553 | 4 |
| A2 | 73.2790 | 51.4504 | .6446 | 52.5867 | 2.5553 | 4 |
| A3 | 133.1543 | 91.3790 | 1.1446 | 52.5867 | 2.5553 | 4 |
| B1 | -8.4834 | .5783 | .0071 | 19.6067 | 2.5553 | 2 |
| B2 | 11.4984 | 20.5601 | .2571 | 19.6067 | 2.5553 | 2 |
| B3 | 31.4802 | 40.5419 | .5071 | 19.6067 | 2.5553 | 2 |
| C1 | 49.0927 | 37.0918 | .4638 | 47.8391 | 2.1782 | 4 |

Matched isolated B1/B2/B3 exits sacrificed 87.8471/127.7406/167.6341
USDT and avoided 65.96 each versus corresponding A paths. Gaps through
stops exceed planned R. No ranking or economic conclusion is supported.
Real historical paired signals and position marks remain unavailable.
