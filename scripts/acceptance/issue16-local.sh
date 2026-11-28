#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
cd "$root"
case "${1:-}:${2:-}" in
  seed:before|seed:after|seed:before-paced|seed:after-paced|seed:official|measure:before|measure:after|measure:before-paced|measure:after-paced|plans:before|plans:after|serve:after|serve:official) ;;
  *) echo "Usage: $0 seed {before|after|before-paced|after-paced|official}, measure {before|after|before-paced|after-paced} <workbook> <wrong-file>, plans {before|after}, serve {after|official}" >&2; exit 2 ;;
esac
command=$1
profile=$2
source scripts/acceptance/issue16-env.sh "$profile"
evidence="$root/.orth-data/evidence/$profile"
baseline="$root/.orth-data/baseline"
mkdir -p "$evidence" "$ORTH_DATA_DIR"
if [[ $profile != official && ! -d "$baseline/src" ]]; then
  mkdir -p "$baseline"
  git archive c56988d8b0b36b0b5b4fab305f27502bf9a67a9d | tar -x -C "$baseline"
  ln -s "$root/node_modules" "$baseline/node_modules"
fi
require_free() {
  if lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Loopback port $1 already has a listener" >&2
    exit 2
  fi
}
if [[ $command == seed ]]; then
  if ! pg_ctl -D .orth-data/pg status >/dev/null 2>&1; then
    require_free 45670
    mkdir -p .orth-data/socket
    if [[ ! -f .orth-data/pg/PG_VERSION ]]; then
      initdb -D .orth-data/pg -U orth16_owner -A trust --locale=en_US.UTF-8 > .orth-data/evidence/initdb.log
    fi
    pg_ctl -D .orth-data/pg -l "$root/.orth-data/postgres.log" -w start \
      -o "-h 127.0.0.1 -p 45670 -k '$root/.orth-data/socket' -c shared_buffers=128MB -c log_min_duration_statement=250 -c log_line_prefix='%m [%p] %d %a '"
  fi
  psql "$TEST_DATABASE_URL" -Atc "SHOW data_directory" | grep -Fx "$root/.orth-data/pg"
  createdb --maintenance-db="$TEST_DATABASE_URL" "$orth16_database"
  if [[ $profile == official ]]; then
    npm run migrate
  else
    node "$baseline/src/migrate.ts"
    psql "$DATABASE_URL" -v price_count=500000 -f scripts/acceptance/capacity-fixture.sql > "$evidence/fixture.log"
    if [[ $profile == after* ]]; then
      npm run migrate
      psql "$DATABASE_URL" -c "ANALYZE orth_catalog.price_record"
    fi
  fi
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
SELECT format('CREATE ROLE %I LOGIN IN ROLE %I', login, membership)
FROM (VALUES ('orth37_worker','orth_worker'), ('orth16_application','orth_application'),
  ('orth16_governance','orth_governance'), ('orth16_publisher','orth_publisher')) AS logins(login, membership)
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = login) \gexec
ALTER ROLE orth16_application SET session_preload_libraries = auto_explain;
ALTER ROLE orth16_application SET auto_explain.log_min_duration = '250ms';
ALTER ROLE orth16_application SET auto_explain.log_analyze = on;
ALTER ROLE orth16_application SET auto_explain.log_timing = off;
ALTER ROLE orth16_application SET auto_explain.log_buffers = on;
SQL
  exit
fi
psql "$TEST_DATABASE_URL" -Atc "SHOW data_directory" | grep -Fx "$root/.orth-data/pg"
require_free "$orth16_app_port"
require_free "$orth16_gov_port"
postgres_log="$root/.orth-data/postgres.log"
log_start=$(wc -l < "$postgres_log")
pids=()
cleanup() {
  if [[ ${#pids[@]} -gt 0 ]]; then
    kill "${pids[@]}" 2>/dev/null || true
    wait "${pids[@]}" 2>/dev/null || true
  fi
}
trap cleanup EXIT
if [[ $command == plans ]]; then
  psql "$DATABASE_URL" -c "ALTER ROLE orth16_application IN DATABASE $orth16_database SET auto_explain.log_min_duration = '0ms'"
  trap 'cleanup; psql "$DATABASE_URL" -c "ALTER ROLE orth16_application IN DATABASE $orth16_database RESET auto_explain.log_min_duration"' EXIT
fi
if [[ $profile == before* ]]; then cd "$baseline"; fi
start_service() {
  PORT=$2 nohup node "$3" >> "$evidence/$1.log" 2>&1 </dev/null &
  pids+=("$!")
  if [[ $profile == official ]]; then printf '%s\n' "$!" > "$root/.orth-data/$1.pid"; fi
}
start_service application "$orth16_app_port" src/application/start.ts
start_service governance "$orth16_gov_port" src/start-governance.ts
if [[ $profile == official ]]; then
  require_free "$orth16_ops_port"
  start_service operations "$orth16_ops_port" src/start-operations.ts
fi
ready() {
  curl -fsS "$ORTH_APPLICATION_API_ORIGIN/api/v1/account/session" >/dev/null 2>&1 &&
    curl -fsS -u "$ORTH_OPERATOR_USER:$ORTH_OPERATOR_PASSWORD" "${ORTH_GOVERNANCE_API_URL}sources" >/dev/null 2>&1
}
for attempt in {1..40}; do
  if ready; then break; fi
  sleep 0.25
done
ready
if [[ $command == serve ]]; then
  trap 'exit 0' INT TERM
  # The preview processes stay attached to this invocation.
  wait "${pids[@]}"
  exit
fi
if [[ $command == plans ]]; then
  node "$root/scripts/acceptance/issue16-plan-requests.mjs" > "$evidence/plan-requests.json"
  tail -n "+$((log_start + 1))" "$postgres_log" > "$evidence/http-explain.log"
else
  [[ $# == 4 && -f $3 && -f $4 ]] || { echo "Supply absolute paths to the workbook and wrong-file input" >&2; exit 2; }
  node "$root/scripts/acceptance/capacity.mjs" "$3" "$4" "$(dirname "$4")" "$evidence" --capacity-only
  tail -n "+$((log_start + 1))" "$postgres_log" |
    awk 'length($0) > 4000 { print substr($0, 1, 4000) " [truncated]"; next } { print }' > "$evidence/slow-sql.log"
fi
