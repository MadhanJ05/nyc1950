#!/usr/bin/env bash
# Light screenshot run (experience spec task 1.3). Builds the app once, starts `next start` on 127.0.0.1 on a free
# port (once per fixture world named in app/e2e/screens.json), runs app/scripts/screens.ts, and always stops the
# server. Writes tests/results/tmp/ui/<screen>-<state>-<width>.png. Free: no network except the Google Fonts
# download that next/font does during the build. NOT called by scripts/regression-check.sh.
set -u

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO" || exit 2

LOGDIR="$REPO/tests/results/tmp/ui-server"
mkdir -p "$LOGDIR" "$REPO/tests/results/tmp/ui"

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

free_port() {
  node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'
}

echo "==== build ===="
# Home is prerendered, so Fixture_Mode (the badge, the stand-in reel strips) must be on at build time too.
if ! env -u VERCEL_ENV READER_FIXTURES=1 npm --prefix app run build >"$LOGDIR/build.log" 2>&1; then
  echo "build FAILED, last 40 lines of $LOGDIR/build.log"
  tail -n 40 "$LOGDIR/build.log"
  exit 1
fi

WORLDS="$(node -e 'const e=require("./app/e2e/screens.json");console.log([...new Set(e.map(x=>x.world||"main"))].join("\n"))')" || exit 2

status=0
for world in $WORLDS; do
  PORT="$(free_port)" || exit 2
  echo "==== world $world on 127.0.0.1:$PORT ===="
  # next start runs from app/ (it reads ./.next and ./data). `exec` makes the background PID the server itself.
  # Fixture_Mode (experience Req 24): READER_FIXTURES=1 serves recorded data with no network and no model call, and
  # drops the Anthropic key and the Upstash variables. VERCEL_ENV is unset so that the mode is not refused.
  ( cd "$REPO/app" && unset VERCEL_ENV && READER_FIXTURES=1 READER_FIXTURE_WORLD="$world" REMOVAL_HASH_SECRET=test-only-not-a-real-secret \
      exec node_modules/.bin/next start -H 127.0.0.1 -p "$PORT" ) \
    >"$LOGDIR/next-start-$world.log" 2>&1 &
  SERVER_PID=$!
  ready=0
  for _ in $(seq 1 100); do
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then break; fi
    if curl -s -o /dev/null "http://127.0.0.1:$PORT/"; then ready=1; break; fi
    sleep 0.3
  done
  if [ "$ready" -ne 1 ]; then
    echo "server did not start, last 40 lines of $LOGDIR/next-start-$world.log"
    tail -n 40 "$LOGDIR/next-start-$world.log"
    status=1
    stop_server
    continue
  fi
  SCREENS_BASE_URL="http://127.0.0.1:$PORT" SCREENS_WORLD="$world" npm --prefix app run --silent screens || status=1
  stop_server
done

exit "$status"
