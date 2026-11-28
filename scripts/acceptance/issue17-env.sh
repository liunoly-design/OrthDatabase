#!/usr/bin/env bash
# Source from the isolated release worktree. Credentials are generated there.
orth17_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
orth17_env="$orth17_root/.orth-data/issue17-operator.env"
if [[ ! -f "$orth17_env" ]]; then
  printf 'Initialize the #17 preview with issue17-local.sh seed\n' >&2
  return 2
fi
source "$orth17_env"

export DATABASE_URL=postgresql://orth17_owner@127.0.0.1:45720/orth17
export TEST_DATABASE_URL=postgresql://orth17_owner@127.0.0.1:45720/postgres
export ORTH_APPLICATION_DATABASE_URL=postgresql://orth17_application@127.0.0.1:45720/orth17
export ORTH_GOVERNANCE_DATABASE_URL=postgresql://orth17_governance@127.0.0.1:45720/orth17
export ORTH_PUBLISHER_DATABASE_URL=postgresql://orth17_publisher@127.0.0.1:45720/orth17
export ORTH_WORKER_DATABASE_URL=postgresql://orth17_worker@127.0.0.1:45720/orth17
export HOST=127.0.0.1
export ORTH_APPLICATION_API_ORIGIN=http://127.0.0.1:45721
export ORTH_WEB_ACCOUNT_ORIGIN=$ORTH_APPLICATION_API_ORIGIN
export ORTH_GOVERNANCE_API_URL=http://127.0.0.1:45722/api/governance/v1/
export ORTH_OPERATIONS_ORIGIN=http://127.0.0.1:45723
export ORTH_DATA_DIR="$orth17_root/.orth-data/attachments"
export ORTH17_REPLAY=1
