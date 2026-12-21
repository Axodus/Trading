# White Rabbit offline qualification at c186ff3

Run from the Trading worktree on the machine holding the three existing local
journals. Only the audit and this record are added. No market requests.

```sh
node .instructions/validation/white-rabbit-coverage.mjs ~/.local/state/axodus-paper-m1/*.jsonl ~/.local/state/axodus/compass-v03-trials/*/observations.jsonl
```

| Source | UTC coverage | Usable evidence |
|---|---|---|
| BTC, ZEC USDT | Jun 23 00:00–Jul 7 00:00 exclusive, 2026 | 20,160 M1 each |
| SUI, WLD USDT | Jun 23 18:20–Jul 7 00:00 exclusive | 19,060 M1 each |
| ICP, PUMP USDT | Sep 15 21:01–Sep 29 21:01 exclusive | 20,160 M1 each, two hash-identical aliases excluded |
| Generic Compass observer | Dec 12–13 | 288 unique M5 closes across 288 + 166 rows. Wrong strategy. |
| Prior paper journal | Dec 13 05:44–11:44 | 3,914 records, 340 distinct poll closes. Counts and timestamps only. |

118,760 contiguous symbol-minutes support 23,750 aligned M5, 7,914 M15 and
3,956 M30 price windows before indicator warmup. These are grid counts.
No exchange timestamp was used as receipt time. The 73 common December
M5 buckets establish only temporal overlap. No qualified chain was found.
All 340 observed M1 closes had publication strictly after close, so the
adjacent close was unavailable at the next open. Prior-window availability
cannot be established from aggregate counts.

The actual core-trace CLI rejected the incomplete frame with
SENTINEL_INVALID_OR_STALE. The touch-replay CLI returned INVALID_UTC for
missing capturedAt. normalizeCompass rejected both generic samples with
COMPASS_ENVELOPE_INVALID. No synthetic source substitution, holdout scoring,
or scenario selection occurred.

## Minimum synchronized replay slice

1. Retain a complete scheduled M30 publication, counts, rows, side, cutoff,
   publication/read times, expiry and snapshot identity. Require the latest
   completed current universe at decision time, with exactly one eligible match.
2. Preserve the full specific MICROTREND_SCALPER_V1_0 contract 1.0.0 envelope,
   identity hashes, cutoffs and receipt time. Bind aligned M15 close and EMA9
   to the same evidence. Two contiguous eligible M5 closes within that M30
   establish first HOT or recovery. EMA21 remains informational. Include
   15 contiguous M5 ranges with observed arrivals for ATR14. Never carry a
   confirmation across an unsupported eligibility boundary.
3. Join two PAPER_M1 v1 snapshots per touch, 50 contiguous bars each with
   receivedAt, publishedAt, validUntil and recorder capturedAt. History must
   be read by touch open and end at that open or one minute earlier. Touch
   must be read after close and before expiry. Reject conflicting overlaps.
4. Preserve a decision quote and subsequent ordered marks through exit,
   fresh M15 invalidations, instrument constraints and correlation groups.
   Keep point-in-time universe changes, rejected signals and overlapping
   positions for chronological replay. Reconstructed prices alone cannot
   authenticate any publication. Freeze inputs and split before holdout.

Trading boundary: core-trace currently allows SYNTHETIC_FROZEN only.
compare.mjs hardcodes a synthetic tape and risk-policy.mjs expects a direct
frame.candle for the pullback extreme, while touch-replay adapts paperM1
internally. Historical use requires a provenance-preserving replay input
and normalized touch bar before sizing. Do not relabel a capture as synthetic
to pass admission. The existing numerical settings remain experimental.
