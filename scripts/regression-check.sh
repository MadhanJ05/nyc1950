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
  record_step "$name" "$?" "$((SECONDS - start))"
}

record_step() {
  local name="$1" code="$2" secs="$3"
  local log="$OUT/${name}.log"
  NAMES+=("$name")
  CODES+=("$code")
  SECS+=("$secs")
  if [ "$code" -ne 0 ]; then
    echo "---- $name FAILED (exit $code), last 40 lines of $log ----"
    tail -n 40 "$log"
  fi
}

# pytest (one process, about 10 s) runs in the background alongside vitest (nyc-map task 5.9); its exit code and
# its own duration are written to files and recorded in the summary in the same order as before. It runs at a lower
# CPU priority (nice 10), so vitest, the longer step, keeps its cores; pytest still ends well before vitest.
rm -f "$OUT/pytest.code" "$OUT/pytest.secs"
(
  start=$SECONDS
  nice -n 10 .venv/bin/pytest -q >"$OUT/pytest.log" 2>&1
  code=$?
  echo "$((SECONDS - start))" >"$OUT/pytest.secs"
  echo "$code" >"$OUT/pytest.code"
) &
PYTEST_PID=$!

VITEST_START=$SECONDS
env PROPERTY_QUICK=1 npm --prefix app run test -- --run >"$OUT/vitest.log" 2>&1
VITEST_CODE=$?
VITEST_SECS=$((SECONDS - VITEST_START))
wait "$PYTEST_PID"
record_step pytest "$(cat "$OUT/pytest.code" 2>/dev/null || echo 1)" "$(cat "$OUT/pytest.secs" 2>/dev/null || echo 0)"
record_step vitest "$VITEST_CODE" "$VITEST_SECS"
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
