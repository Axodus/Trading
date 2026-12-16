# White Rabbit DEV pilot continuity

The previous recorder wrote 30 packets from 09:12:54 through 09:41:54 UTC.
The direct control consumer recorded a shutdown at 09:42:51 UTC. The 10×
file follower processed 14 packets through 09:25:54 UTC and stopped at
09:26:12 UTC. Its normal terminal record shows that its input ended. The
follower's exit status and stderr were unavailable, so the reason its input
closed is undetermined. The recorded source and export timestamps contradict
a capture outage at that time.

The DEV launcher now pipes the local recorder directly into the 10× minimum
sizing consumer. The launcher keeps a local single-run lock and records
collector and consumer stderr. A terminal record distinguishes early input
closure from the planned deadline. Qualification failure blocks entry.
Position protection processes the M1 export before qualification and requires
price continuity. Missing position prices block new entries. Existing risk
budgets, ATR and A1 target apply.

The previous APTUSDT SHORT key for 09:20 UTC is preserved separately. Archived
M1 candles show the first stop crossing at 09:31 UTC, with high 0.31690 and
stop 0.3167678571428571. The capture arrived at 09:31:54.147 UTC. No fill was
added to the closed session, and its stored PnL was left as reported.

The focused regression ran the actual pilot entrypoint in the network-disabled
Core image with a bounded archived fixture and frozen clock. Removing Compass
on the target candle still produced TARGET through the simulation provider,
with a qualification veto and explicit early-input-closure terminal record.

## Prospective rerun

One 10× simulation started at 11:05:56.326 UTC and stopped normally at
11:35:53.904 UTC on December 16, 2026. The direct stream delivered all 30
scheduled packets and the consumer recorded all 30 distinct M1 closes.
There were six signals, three approved entries, two no-pyramiding refusals
and one window-change refusal. Nine subsequent candidate checks were
deduplicated. No position closed, so realized PnL was 0 USDT and there is
no realized R. ICPUSDT SHORT, BARDUSDT LONG and AIAUSDT SHORT were open
at shutdown. Their last verified marks preceded gaps in symbol-level price
coverage. Entries failed closed after the gaps. The terminal record flagged
uncertain position outcomes. The isolated container used only the simulation
provider and was removed after exit.
