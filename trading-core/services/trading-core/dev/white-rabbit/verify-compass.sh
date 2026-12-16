#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
fixture_root="$(mktemp -d)"
trap 'rm -rf -- "$fixture_root"' EXIT
cp -- "${1:?Pass the pinned Sentinel DEV archive}" "$fixture_root/fixture.tar.gz"
printf '%s  %s\n' 823d7f2713cea2c46cd78e3d1f93f50abe46f9ae2e377e628e174d15b477fe92 "$fixture_root/fixture.tar.gz" | sha256sum -c -
cp -- "$(dirname -- "$(dirname -- "$1")")/test-round.mjs" "$fixture_root/test-round.mjs"
printf '%s  %s\n' ba653266389ea9e1ba734646e437b372d47e98adf9651366bb94d67af3f0dba7 "$fixture_root/test-round.mjs" | sha256sum -c -
tar -xzf "$fixture_root/fixture.tar.gz" --no-same-owner -C "$fixture_root"
exec_test='ip link set lo up; test "$(ip -o link | wc -l)" -eq 1; test -z "$(ip route show)"; exec node --test compass-adapter.test.mjs'
WHITE_RABBIT_SENTINEL_FIXTURE_STAGE="$fixture_root" unshare --user --map-current-user --keep-caps --net bash -euc "$exec_test"
