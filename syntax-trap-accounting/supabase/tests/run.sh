#!/usr/bin/env bash
# Runs the whole database suite against a throw-away Postgres cluster.
#   supabase/tests/run.sh            -> apply migrations, run tests, print failures
#   KEEP=1 supabase/tests/run.sh     -> leave the cluster running for poking around
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
MIG="$HERE/../migrations"
PGBIN=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}
PORT=${PGPORT:-54329}
WORK=$(mktemp -d)
RUN=""
if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; RUN="runuser -u postgres --"; fi
cleanup() { if [ -z "${KEEP:-}" ]; then $RUN "$PGBIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1; rm -rf "$WORK"; fi; }
trap cleanup EXIT

$RUN "$PGBIN/initdb" -D "$WORK/data" -A trust >/dev/null || exit 2
$RUN "$PGBIN/pg_ctl" -D "$WORK/data" -o "-k $WORK -p $PORT -c listen_addresses='' -c max_connections=200 -c fsync=off" \
     -l "$WORK/log" -w start >/dev/null || { cat "$WORK/log"; exit 2; }
psq() { $RUN "$PGBIN/psql" -h "$WORK" -p "$PORT" -X -q -v ON_ERROR_STOP=1 "$@"; }
psq -d postgres -c "create database st" || exit 2

apply() { psq -d st -o /dev/null < "$1" || { echo "FAILED: $1"; exit 2; }; }
apply "$HERE/00_supabase_shim.sql"
for f in "$MIG"/*.sql; do apply "$f"; done
[ -n "${MUTATE:-}" ] && apply "$MUTATE"
apply "$HERE/01_testlib.sql"
apply "$HERE/02_fixtures.sql"
for f in "$HERE"/[1-9]*_*.sql; do echo "== $(basename "$f")"; apply "$f"; done

# ---- test 13: 50 concurrent posts, gap-free numbering (real parallel sessions) ----
psq -d st -c "select t.draft_entry(t.id('A'), date '2027-06-15',
      '[{\"a\":\"1000\",\"dr\":10},{\"a\":\"4900\",\"cr\":10}]', 'concurrency') from generate_series(1,50)" >/dev/null
psq -At -d st -c "select id from journal_entries where memo = 'concurrency'" > "$WORK/ids"
xargs -P 50 -I{} $RUN "$PGBIN/psql" -h "$WORK" -p "$PORT" -X -q -d st \
   -c "select t.as_user('acct_a')" -c "select post_journal_entry('{}')" < "$WORK/ids" > "$WORK/conc.out" 2>&1
psq -d st -o /dev/null <<'SQL'
with n as (select substr(number, 4)::int as n from journal_entries where memo = 'concurrency' and status = 'posted')
select t.ok('13 concurrent: all 50 posted',        (select count(*) from n) = 50);
with n as (select substr(number, 4)::int as n from journal_entries where memo = 'concurrency' and status = 'posted')
select t.ok('13 concurrent: no duplicate numbers', (select count(distinct n) from n) = 50);
with n as (select substr(number, 4)::int as n from journal_entries where memo = 'concurrency' and status = 'posted')
select t.ok('13 concurrent: no gaps',              (select max(n) - min(n) + 1 from n) = 50);
select t.ok('13 concurrent: counter == last number + 1',
  (select next_value from document_sequences where tenant_id = t.id('A') and doc_type = 'journal')
  = (select max(substr(number, 4)::int) + 1 from journal_entries where tenant_id = t.id('A') and number is not null));
SQL

# ---- summary ----
psq -d st -At -F ' | ' -c "select 'FAIL', name, coalesce(detail,'') from t.results where not ok order by id"
read -r pass fail < <(psq -d st -At -F ' ' -c "select count(*) filter (where ok), count(*) filter (where not ok) from t.results")
echo "passed: $pass  failed: $fail"
psq -d st -At -c "select '  ' || name from t.results where name like '13 %' and ok order by id"
[ "$fail" = "0" ]
