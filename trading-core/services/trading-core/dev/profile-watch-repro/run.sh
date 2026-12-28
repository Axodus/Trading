#!/usr/bin/env bash
set -euo pipefail

support_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
repo=$(git -C "$support_dir" rev-parse --show-toplevel)
service=trading-core/services/trading-core
tests=(dev/sentinel-profile-watch/profile-watch.test.mjs)

case "${1:-}" in
  e2e) revision=379970dd95b91eedef2cd9e4e088e1dc84715d08 ;;
  integrated)
    revision=62ddb117a3fcabaf167b56e66a1af65717a983ad
    tests+=(dev/sentinel-profile-watch/bounded-offline-cycle.test.mjs
      dev/sentinel-five-pair-budget/five-pair-budget.test.mjs)
    ;;
  *) echo "Usage: bash $0 {e2e|integrated}" >&2; exit 2 ;;
esac

(cd "$support_dir" && sha256sum --check --strict SHA256SUMS)
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
git -C "$repo" archive "$revision" | tar -x -C "$scratch"
compiled="$scratch/dist-test/$service/src/market-data/binance"
mkdir -p "$compiled"
cp -- "$support_dir"/support/*.js "$compiled/"
if [[ "$1" == e2e ]]; then
  cp -- "$support_dir/support/asset-selection-offline.mjs" "$scratch/$service/scripts/"
fi

cd "$scratch/$service"
unshare --user --map-root-user --net bash -c '
  set -eu
  ip link set lo up
  exec node --test "$@"
' bash "${tests[@]}"
