#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
cd "$root"
source scripts/acceptance/issue13-env.sh
mkdir -p .orth-data/evidence .orth-data/socket "$ORTH_DATA_DIR"

require_free() {
  if lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; then
    printf 'Preview port %s already in use\n' "$1" >&2
    exit 2
  fi
}

verify_database() {
  psql "$TEST_DATABASE_URL" -Atc "SHOW data_directory" | grep -Fx "$root/.orth-data/pg"
}

case "${1:-}" in
  seed)
    if ! pg_ctl -D .orth-data/pg status >/dev/null 2>&1; then
      require_free 45690
      if [[ ! -f .orth-data/pg/PG_VERSION ]]; then
        initdb -D .orth-data/pg -U orth13_owner -A trust --locale=en_US.UTF-8 > .orth-data/evidence/initdb.log
      fi
      pg_ctl -D .orth-data/pg -l "$root/.orth-data/postgres.log" -w start \
        -o "-h 127.0.0.1 -p 45690 -k '$root/.orth-data/socket'"
    fi
    verify_database
    if [[ $(psql "$TEST_DATABASE_URL" -Atc "SELECT 1 FROM pg_database WHERE datname = 'orth13'") != 1 ]]; then
      createdb --maintenance-db="$TEST_DATABASE_URL" orth13
    fi
    npm run migrate
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
SELECT format('CREATE ROLE %I LOGIN IN ROLE %I', login, membership)
FROM (VALUES ('orth13_application','orth_application'), ('orth13_governance','orth_governance'),
  ('orth13_publisher','orth_publisher'), ('orth13_worker','orth_worker')) AS logins(login, membership)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = login) \gexec
SQL
    ;;
  serve)
    verify_database
    for port in 45691 45692 45693; do require_free "$port"; done
    pids=()
    trap 'kill "${pids[@]}" 2>/dev/null || true' EXIT
    trap 'exit 0' INT TERM
    start_service() {
      PORT=$2 node "$3" >> ".orth-data/evidence/$1.log" 2>&1 &
      pids+=("$!")
      printf '%s\n' "$!" > ".orth-data/$1.pid"
    }
    start_service application 45691 src/application/start.ts
    start_service governance 45692 src/start-governance.ts
    start_service operations 45693 src/start-operations.ts
    wait "${pids[@]}"
    ;;
  *) printf 'Usage: %s {seed|serve}\n' "$0" >&2; exit 2 ;;
esac
