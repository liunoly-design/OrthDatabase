#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
cd "$root"
data="$root/.orth-data"

require_free() {
  if lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; then
    printf 'Preview port %s already in use\n' "$1" >&2
    exit 2
  fi
}

verify_database() {
  [[ $(psql "$TEST_DATABASE_URL" -XAtc 'SHOW data_directory') == "$data/pg" ]]
}

if [[ ${1:-} == seed ]]; then
  mkdir -p "$data/evidence" "$data/socket"
  if [[ ! -f "$data/issue17-operator.env" ]]; then
    (umask 077; printf 'export ORTH_OPERATOR_USER=orth17_preview\nexport ORTH_OPERATOR_PASSWORD=%s\n' \
      "$(openssl rand -hex 24)" > "$data/issue17-operator.env")
  fi
fi
source scripts/acceptance/issue17-env.sh
mkdir -p "$ORTH_DATA_DIR"

case "${1:-}" in
  seed)
    if ! pg_ctl -D "$data/pg" status >/dev/null 2>&1; then
      require_free "$ORTH17_PORT_BASE"
      if [[ ! -f "$data/pg/PG_VERSION" ]]; then
        initdb -D "$data/pg" -U orth17_owner -A trust --locale=en_US.UTF-8 > "$data/evidence/initdb.log"
      fi
      pg_ctl -D "$data/pg" -l "$data/postgres.log" -w start -o "-h 127.0.0.1 -p $ORTH17_PORT_BASE -k '$data/socket'"
    fi
    verify_database
    if [[ $(psql "$TEST_DATABASE_URL" -XAtc "SELECT 1 FROM pg_database WHERE datname = 'orth17'") != 1 ]]; then
      createdb --maintenance-db="$TEST_DATABASE_URL" orth17
    fi
    npm run migrate
    psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 <<'SQL'
SELECT format('CREATE ROLE %I LOGIN IN ROLE %I', login, membership)
FROM (VALUES ('orth17_application','orth_application'), ('orth17_governance','orth_governance'),
  ('orth17_publisher','orth_publisher'), ('orth17_worker','orth_worker')) AS logins(login, membership)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = login) \gexec
SQL
    ;;
  application|governance|operations|stop)
    verify_database
    service="$1"
    if [[ "$service" == stop ]]; then
      service="${2:-}"
    fi
    case "$service" in
      application) port=$((ORTH17_PORT_BASE + 1)); entry=dist/application/application/start.js ;;
      governance) port=$((ORTH17_PORT_BASE + 2)); entry=dist/governance/start-governance.js ;;
      operations) port=$((ORTH17_PORT_BASE + 3)); entry=dist/operations/start-operations.js ;;
      *) exit 2 ;;
    esac
    if [[ "$1" == stop ]]; then
      pid=$(cat "$data/$service.pid")
      [[ $(lsof -a -p "$pid" -iTCP:"$port" -sTCP:LISTEN -nP -t) == "$pid" ]]
      [[ $(ps -p "$pid" -o command=) == "node $entry" ]]
      [[ $(lsof -a -p "$pid" -d cwd -Fn | tail -1) == "n$root" ]]
      kill -TERM "$pid"
      for attempt in {1..30}; do
        if ! kill -0 "$pid" 2>/dev/null; then exit 0; fi
        sleep 1
      done
      printf 'Preview %s did not stop
' "$service" >&2
      exit 1
    fi
    require_free "$port"
    test -f "$entry"
    export PORT=$port
    unset DATABASE_URL TEST_DATABASE_URL ORTH_WORKER_DATABASE_URL
    case "$service" in
      application)
        unset ORTH_GOVERNANCE_DATABASE_URL ORTH_PUBLISHER_DATABASE_URL ORTH_OPERATOR_USER ORTH_OPERATOR_PASSWORD ORTH_DATA_DIR
        if [[ -z "$ORTH_WEB_ACCOUNT_ORIGIN" ]]; then unset ORTH_WEB_ACCOUNT_ORIGIN; fi
        ;;
      governance)
        unset ORTH_APPLICATION_DATABASE_URL
        ;;
      operations)
        unset ORTH_APPLICATION_DATABASE_URL ORTH_GOVERNANCE_DATABASE_URL ORTH_PUBLISHER_DATABASE_URL
        unset ORTH_OPERATOR_USER ORTH_OPERATOR_PASSWORD ORTH_DATA_DIR
        ;;
    esac
    printf '%s\n' "$$" > "$data/$1.pid"
    exec node "$entry"
    ;;
  stop-db)
    verify_database
    pg_ctl -D "$data/pg" -m fast -w stop
    ;;
  *)
    printf 'Usage: %s {seed|application|governance|operations|stop <service>|stop-db}\n' "$0" >&2
    exit 2
    ;;
esac
