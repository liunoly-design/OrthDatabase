#!/usr/bin/env bash
# Source from the isolated release worktree. Credentials are generated there.
orth17_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
orth17_env="$orth17_root/.orth-data/issue17-operator.env"
if [[ ! -f "$orth17_env" ]]; then
  printf 'Initialize the #17 preview with issue17-local.sh seed\n' >&2
  return 2
fi
source "$orth17_env"

export ORTH17_PORT_BASE="${ORTH17_PORT_BASE:-45720}"
if [[ ! "$ORTH17_PORT_BASE" =~ ^[1-9][0-9]{3,4}$ ]] || (( ORTH17_PORT_BASE > 65532 )); then
  printf 'ORTH17_PORT_BASE must be a TCP port from 1000 to 65532\n' >&2
  return 2
fi
orth17_host="127.0.0.1:$ORTH17_PORT_BASE"
export DATABASE_URL="postgresql://orth17_owner@$orth17_host/orth17"
export TEST_DATABASE_URL="postgresql://orth17_owner@$orth17_host/postgres"
export ORTH_APPLICATION_DATABASE_URL="postgresql://orth17_application@$orth17_host/orth17"
export ORTH_GOVERNANCE_DATABASE_URL="postgresql://orth17_governance@$orth17_host/orth17"
export ORTH_PUBLISHER_DATABASE_URL="postgresql://orth17_publisher@$orth17_host/orth17"
export ORTH_WORKER_DATABASE_URL="postgresql://orth17_worker@$orth17_host/orth17"
export HOST=127.0.0.1
export ORTH_APPLICATION_API_ORIGIN="http://127.0.0.1:$((ORTH17_PORT_BASE + 1))"
export ORTH_WEB_ACCOUNT_ORIGIN="${ORTH17_WEB_ACCOUNT_ORIGIN-$ORTH_APPLICATION_API_ORIGIN}"
export ORTH_GOVERNANCE_API_URL="http://127.0.0.1:$((ORTH17_PORT_BASE + 2))/api/governance/v1/"
export ORTH_OPERATIONS_ORIGIN="http://127.0.0.1:$((ORTH17_PORT_BASE + 3))"
export ORTH_DATA_DIR="$orth17_root/.orth-data/attachments"
export ORTH17_REPLAY=1
