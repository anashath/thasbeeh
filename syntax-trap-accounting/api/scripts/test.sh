#!/usr/bin/env bash
# Integration tests: throw-away Postgres + all migrations, then `node --test`.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SUPA="$HERE/../../supabase"
PGBIN=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}
PORT=${PGPORT:-54331}
WORK=$(mktemp -d); RUN=""
if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; RUN="runuser -u postgres --"; fi
cleanup() { $RUN "$PGBIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1; rm -rf "$WORK"; }
trap cleanup EXIT
$RUN "$PGBIN/initdb" -D "$WORK/data" -A trust >/dev/null || exit 2
$RUN "$PGBIN/pg_ctl" -D "$WORK/data" -o "-k $WORK -p $PORT -c listen_addresses=127.0.0.1 -c max_connections=100 -c fsync=off" -l "$WORK/log" -w start >/dev/null || { cat "$WORK/log"; exit 2; }
psq() { $RUN "$PGBIN/psql" -h "$WORK" -p "$PORT" -X -q -v ON_ERROR_STOP=1 -o /dev/null "$@"; }
psq -d postgres -c "create database st" || exit 2
psq -d st < "$SUPA/tests/00_supabase_shim.sql" || exit 2
for f in "$SUPA"/migrations/*.sql; do psq -d st < "$f" || { echo "FAILED: $f"; exit 2; }; done
export DATABASE_URL="postgres://postgres@127.0.0.1:$PORT/st"
cd "$HERE/.." && node --test --test-concurrency=1 test/*.test.js
