#!/usr/bin/env bash
# Full-stack check: throw-away Postgres + all migrations + real API + production build of the UI + headless Chromium.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); WEB="$HERE/.."; SUPA="$WEB/../supabase"; API="$WEB/../api"
PGBIN=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}
PGP=54332; APIP=8099; WEBP=4173; SECRET="e2e-secret-e2e-secret-e2e-secret-123456"
WORK=$(mktemp -d); RUN=""; SHOTS=${SHOTS:-$WORK/shots}; mkdir -p "$SHOTS"
if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; RUN="runuser -u postgres --"; fi
PIDS=()
cleanup() { for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null; done; $RUN "$PGBIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1; [ -z "${KEEP:-}" ] && rm -rf "$WORK"; }
trap cleanup EXIT
$RUN "$PGBIN/initdb" -D "$WORK/data" -A trust >/dev/null || exit 2
$RUN "$PGBIN/pg_ctl" -D "$WORK/data" -o "-k $WORK -p $PGP -c listen_addresses=127.0.0.1 -c fsync=off" -l "$WORK/log" -w start >/dev/null || exit 2
psq() { $RUN "$PGBIN/psql" -h "$WORK" -p "$PGP" -X -q -v ON_ERROR_STOP=1 -o /dev/null "$@"; }
psq -d postgres -c "create database st" && psq -d st < "$SUPA/tests/00_supabase_shim.sql" || exit 2
for f in "$SUPA"/migrations/*.sql; do psq -d st < "$f" || { echo "FAILED $f"; exit 2; }; done
USER_ID=$(cat /proc/sys/kernel/random/uuid)
psq -d st -c "insert into auth.users (id, email) values ('$USER_ID', 'owner@example.test')"

( cd "$API" && DATABASE_URL="postgres://postgres@127.0.0.1:$PGP/st" SUPABASE_JWT_SECRET="$SECRET" CORS_ORIGINS="http://127.0.0.1:$WEBP" PORT=$APIP node src/server.js >"$WORK/api.log" 2>&1 ) & PIDS+=($!)
( cd "$WEB" && VITE_API_URL="http://127.0.0.1:$APIP" VITE_SUPABASE_URL="http://127.0.0.1:9" VITE_SUPABASE_ANON_KEY=anon npx vite build >"$WORK/build.log" 2>&1 \
   && npx vite preview --host 127.0.0.1 --port $WEBP --strictPort >"$WORK/web.log" 2>&1 ) & PIDS+=($!)
for i in $(seq 1 60); do curl -fs "http://127.0.0.1:$APIP/health" >/dev/null && curl -fs "http://127.0.0.1:$WEBP/" >/dev/null && break; sleep 0.5; done
curl -fs "http://127.0.0.1:$APIP/health" >/dev/null || { echo "API did not start"; cat "$WORK/api.log"; exit 2; }
curl -fs "http://127.0.0.1:$WEBP/" >/dev/null || { echo "web did not start"; cat "$WORK/build.log" "$WORK/web.log"; exit 2; }
cd "$WEB" && USER_ID="$USER_ID" SECRET="$SECRET" BASE="http://127.0.0.1:$WEBP" SHOTS="$SHOTS" node e2e/flow.cjs
rc=$?; [ $rc -ne 0 ] && { echo "--- api.log"; tail -20 "$WORK/api.log"; }; echo "screenshots: $SHOTS"; exit $rc
