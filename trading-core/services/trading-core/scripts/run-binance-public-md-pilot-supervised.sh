#!/usr/bin/env bash
set -euo pipefail

readonly PILOT_ROOT='/var/tmp/axodus-binance-public-md-pilot'
readonly PROJECT_ROOT='/opt/Axodus/Trading/trading-core/services/trading-core'
readonly RUNNER_JS='/opt/Axodus/Trading/dist/services/trading-core/trading-core/services/trading-core/src/market-data/binance/binance-public-pilot-runner.js'

mode="${1:-}"
run_id="${2:-}"
if [[ "$mode" != '--print-plan' && "$mode" != '--execute-supervised' ]]; then
  echo 'usage: run-binance-public-md-pilot-supervised.sh --print-plan|--execute-supervised <run-id>' >&2
  exit 64
fi
if [[ ! "$run_id" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]]; then
  echo 'invalid run-id' >&2
  exit 64
fi

unit="axodus-binance-md-pilot-${run_id}.service"
printf -v command '%q ' \
  systemd-run --user --wait --collect --unit="$unit" \
  --property=RuntimeMaxSec=1920s --property=MemoryMax=1G --property=CPUQuota=200% \
  --property=TasksMax=32 --property=KillMode=control-group --property=TimeoutStopSec=5s \
  --property=SendSIGKILL=yes --property=ProtectSystem=strict --property=ProtectHome=read-only \
  --property=PrivateTmp=yes --property=NoNewPrivileges=yes \
  --property="ReadWritePaths=$PILOT_ROOT" --property="WorkingDirectory=$PROJECT_ROOT" \
  /usr/bin/bwrap --die-with-parent --unshare-pid --ro-bind / / --bind "$PILOT_ROOT" "$PILOT_ROOT" \
  --proc /proc --dev /dev --tmpfs /tmp --chdir "$PROJECT_ROOT" \
  /usr/bin/env -i PATH=/usr/bin:/bin NODE_ENV=production \
  /usr/bin/node "$RUNNER_JS" --capture --run-id "$run_id"

if [[ "$mode" == '--print-plan' ]]; then
  printf 'NETWORK_EXECUTION_NOT_PERFORMED\nplanned_command=%s\n' "${command% }"
  exit 0
fi

for tool in systemd-run bwrap; do
  command -v "$tool" >/dev/null || { echo "required external supervisor unavailable: $tool" >&2; exit 69; }
done
[[ -d "$PILOT_ROOT" && ! -L "$PILOT_ROOT" ]] || { echo 'pilot root missing or symlinked' >&2; exit 73; }
[[ "$(stat -c '%a' "$PILOT_ROOT")" == '700' ]] || { echo 'pilot root permissions must be 0700' >&2; exit 73; }
[[ -f "$RUNNER_JS" ]] || { echo 'built pilot runner is missing' >&2; exit 69; }

exec systemd-run --user --wait --collect --unit="$unit" \
  --property=RuntimeMaxSec=1920s --property=MemoryMax=1G --property=CPUQuota=200% \
  --property=TasksMax=32 --property=KillMode=control-group --property=TimeoutStopSec=5s \
  --property=SendSIGKILL=yes --property=ProtectSystem=strict --property=ProtectHome=read-only \
  --property=PrivateTmp=yes --property=NoNewPrivileges=yes \
  --property="ReadWritePaths=$PILOT_ROOT" --property="WorkingDirectory=$PROJECT_ROOT" \
  /usr/bin/bwrap --die-with-parent --unshare-pid --ro-bind / / --bind "$PILOT_ROOT" "$PILOT_ROOT" \
  --proc /proc --dev /dev --tmpfs /tmp --chdir "$PROJECT_ROOT" \
  /usr/bin/env -i PATH=/usr/bin:/bin NODE_ENV=production \
  /usr/bin/node "$RUNNER_JS" --capture --run-id "$run_id"
