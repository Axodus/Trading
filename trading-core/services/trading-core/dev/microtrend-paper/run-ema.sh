#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd)"
proof_dir="$repo_root/trading-core/services/trading-core/dev/microtrend-paper"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
python3 -B - "$scratch/input.json" <<'PY'
import json
import sys
from datetime import datetime, timedelta, timezone
from decimal import Decimal

base = datetime(2026, 9, 30, tzinfo=timezone.utc)
prices = ["100"] * 22 + ["101", "101", "101", "101", "101"]
quantity = str(Decimal("100") / Decimal("101"))
candles = [{"closedAt": (base + timedelta(minutes=i)).isoformat().replace("+00:00", "Z"),
            "close": price, "low": "99" if i == 22 else "100.9",
            "high": "102" if i == 22 else "101.1", "closed": True,
            "timeframe": "1m", "positionQuantity": quantity if i >= 23 else "0"}
           for i, price in enumerate(prices)]
with open(sys.argv[1], "w", encoding="utf-8") as output:
    json.dump({"candles": candles}, output)
PY
PYTHONPATH="$repo_root/quants-lab" PYTHONDONTWRITEBYTECODE=1 \
  python3 -B "$proof_dir/ema_source.py" < "$scratch/input.json" > "$scratch/decisions.json"
python3 -B - "$scratch/decisions.json" <<'PY'
import json
import sys
rows = json.load(open(sys.argv[1], encoding="utf-8"))["decisions"]
assert len(rows) == 27
assert all(row["action"] == "NO_ACTION" for row in rows[:22])
assert rows[22]["action"] == "ENTER" and rows[22]["side"] == "BUY"
assert sum(row["action"] == "ENTER" for row in rows) == 1
assert all(row["action"] != "EXIT" for row in rows)
PY
docker run --rm --network none --read-only --tmpfs /tmp \
  --mount "type=bind,src=$proof_dir/paper-core.mjs,dst=/proof/paper-core.mjs,readonly" \
  --mount "type=bind,src=$scratch/decisions.json,dst=/proof/decisions.json,readonly" \
  --entrypoint node axodus-core-dev-core:latest \
  /proof/paper-core.mjs /proof/decisions.json \
  /app/dist/services/trading-core/trading-core/services/trading-core/src/index.js
