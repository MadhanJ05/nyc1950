#!/usr/bin/env bash
# Offline regression check for the district resolver and the page reader. Free: no network, no paid API.
# Runs every step even if an earlier one fails, prints a short summary, and exits
# non-zero if any step failed. Output of failed steps is tailed from tests/results/tmp/.
set -u

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO" || exit 2

OUT="$REPO/tests/results/tmp/regression-check"
mkdir -p "$OUT"

NAMES=()
CODES=()
SECS=()
TOTAL_START=$SECONDS

run_step() {
  local name="$1"
  shift
  local log="$OUT/${name}.log"
  local start=$SECONDS
  "$@" >"$log" 2>&1
  local code=$?
  NAMES+=("$name")
  CODES+=("$code")
  SECS+=("$((SECONDS - start))")
  if [ "$code" -ne 0 ]; then
    echo "---- $name FAILED (exit $code), last 40 lines of $log ----"
    tail -n 40 "$log"
  fi
}

run_step pytest .venv/bin/pytest -q
run_step vitest env PROPERTY_QUICK=1 npm --prefix app run test -- --run
run_step typecheck npm --prefix app run typecheck
run_step eval-resolver npm --prefix app run eval:resolver
run_step eval-reader npm --prefix app run eval:reader

failed=0
echo "==== regression-check summary ===="
for i in "${!NAMES[@]}"; do
  if [ "${CODES[$i]}" -eq 0 ]; then
    status="PASS"
  else
    status="FAIL"
    failed=$((failed + 1))
  fi
  printf '%-14s %s  %ss\n' "${NAMES[$i]}" "$status" "${SECS[$i]}"
done
echo "total $((SECONDS - TOTAL_START))s, failed steps: $failed"

[ "$failed" -eq 0 ]
