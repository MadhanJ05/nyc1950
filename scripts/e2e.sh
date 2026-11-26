#!/usr/bin/env bash
# E2E_Suite runner (experience spec, Req 28.4 to 28.10). Local only: no paid call, no network except what the build's
# next/font download needs. NOT called by scripts/regression-check.sh.
#
# Steps, all run even when an earlier one fails (Req 28.6):
#   build -> secret scan -> Playwright (scenarios, axe, full Screenshot_Set in tests/results/tmp/ui/) -> Budget_Check -> Lighthouse_Check.
# Playwright starts and stops its own `next start` per fixture world (3101 to 3103). Lighthouse needs a main-world server
# after that, so this script starts one itself on 3101 (free again once Playwright has exited) and stops it on exit.
# Prints one PASS/FAIL line per step plus total wall time. Exit 1 if any step failed. Full logs: tests/results/tmp/e2e/*.log
set -u

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO" || exit 2

LOGDIR="$REPO/tests/results/tmp/e2e"
mkdir -p "$LOGDIR" "$REPO/tests/results/tmp/ui"

# An obvious fake, the same one scripts/screens.sh uses. The removal route needs a secret to run; a real one must never
# reach an E2E run.
export REMOVAL_HASH_SECRET="test-only-not-a-real-secret"
# Money guard: the fixture servers get no Anthropic key and no Upstash credentials.
unset ANTHROPIC_API_KEY UPSTASH_REDIS_REST_URL UPSTASH_REDIS_REST_TOKEN VERCEL_ENV

SERVER_PID=""
stop_server() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    pkill -TERM -P "$SERVER_PID" 2>/dev/null
    kill -TERM "$SERVER_PID" 2>/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      kill -0 "$SERVER_PID" 2>/dev/null || break
      sleep 0.3
    done
    pkill -KILL -P "$SERVER_PID" 2>/dev/null
    kill -KILL "$SERVER_PID" 2>/dev/null
    wait "$SERVER_PID" 2>/dev/null
  fi
  SERVER_PID=""
}
trap stop_server EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

START=$SECONDS
FAILED=0
# Leftover-directory check (Req 34.2, 34.3): a marker, so that only directories made during this run are counted.
MARKER="$LOGDIR/.run-start"
touch "$MARKER"
SUMMARY=()

# step <name> <log> <command...>: run, log, record PASS/FAIL, never abort the script.
step() {
  local name="$1" log="$LOGDIR/$2.log" t0=$SECONDS
  shift 2
  if "$@" >"$log" 2>&1; then
    SUMMARY+=("PASS  $name ($((SECONDS - t0)) s)")
  else
    SUMMARY+=("FAIL  $name ($((SECONDS - t0)) s)  log: tests/results/tmp/e2e/$(basename "$log")")
    FAILED=1
  fi
}

# Home is prerendered, so Fixture_Mode (the badge, the stand-in reel strips) must be on at build time too.
# The build alone gets an obvious fake NYC_API_KEY (nyc-map Req 10.9), so that the secret scan below can look for it;
# it is not exported, and no server of this run gets it.
step "build (READER_FIXTURES=1)" build env READER_FIXTURES=1 NYC_API_KEY=fake-nyc-key-DO-NOT-USE npm --prefix app run build
if [ "$FAILED" -ne 0 ]; then
  printf '%s\n' "${SUMMARY[@]}"
  echo "FAIL  total $((SECONDS - START)) s (build failed, later steps skipped)"
  exit 1
fi

# Build output (.next/static, prerendered HTML and RSC) holds neither the fake key nor api.nyc.gov (Req 10.9).
step "Secret scan (build output)" secret-scan env NYC_API_KEY=fake-nyc-key-DO-NOT-USE node app/scripts/secret-scan.mjs

step "Playwright (scenarios, axe, Screenshot_Set)" playwright bash -c 'cd app && exec node_modules/.bin/playwright test'

step "Budget_Check" budget bash -c 'cd app && exec node scripts/budget-check.mjs'

# The Colour_Tone CPU budget (nyc-map Req 56.8), alone, so other work does not inflate the CPU time of a tile.
step "Tone CPU budget" tone-budget bash -c 'cd app && TONE_BUDGET=1 TONE_BUDGET_FULL=1 exec node_modules/.bin/vitest run tests/tiles/toneBudget.test.ts'

# Main-world server for Lighthouse, on the port Lighthouse_Check uses by default.
lighthouse_run() {
  ( cd "$REPO/app" && READER_FIXTURES=1 READER_FIXTURE_WORLD=main VERCEL_ENV= NODE_ENV=production ANTHROPIC_API_KEY= \
      exec node_modules/.bin/next start -H 127.0.0.1 -p 3101 ) >"$LOGDIR/next-main.log" 2>&1 &
  SERVER_PID=$!
  local ready=0
  for _ in $(seq 1 100); do
    kill -0 "$SERVER_PID" 2>/dev/null || break
    if curl -fs -o /dev/null http://127.0.0.1:3101/; then ready=1; break; fi
    sleep 0.3
  done
  if [ "$ready" -ne 1 ]; then echo "main-world server did not start (see next-main.log)"; return 1; fi
  ( cd "$REPO/app" && node scripts/lighthouse-check.mjs http://127.0.0.1:3101 )
  local rc=$?
  stop_server
  return "$rc"
}
step "Lighthouse_Check (main)" lighthouse lighthouse_run

leftover_check() {
  local found
  # Any directory this run created, whatever its name, except the run's own output folders.
  found="$(find "$REPO/tests/results/tmp" -mindepth 1 -maxdepth 1 -type d -newer "$MARKER" \
    ! -name e2e ! -name ui ! -name lighthouse ! -name playwright)"
  if [ -n "$found" ]; then echo "leftover temporary directories:"; echo "$found"; return 1; fi
}
step "Temporary directories (no leftovers)" leftovers leftover_check

printf '%s\n' "${SUMMARY[@]}"
if [ "$FAILED" -eq 0 ]; then
  echo "PASS  all steps, total $((SECONDS - START)) s"
  exit 0
fi
echo "FAIL  total $((SECONDS - START)) s"
exit 1
