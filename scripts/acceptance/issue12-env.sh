# Source from the checkout root. These credentials are for the isolated loopback preview.
export DATABASE_URL="postgresql://orth12_owner@127.0.0.1:45680/orth12"
export TEST_DATABASE_URL="postgresql://orth12_owner@127.0.0.1:45680/postgres"
export ORTH_APPLICATION_DATABASE_URL="postgresql://orth12_application@127.0.0.1:45680/orth12"
export ORTH_GOVERNANCE_DATABASE_URL="postgresql://orth12_governance@127.0.0.1:45680/orth12"
export ORTH_PUBLISHER_DATABASE_URL="postgresql://orth12_publisher@127.0.0.1:45680/orth12"
export ORTH_WORKER_DATABASE_URL="postgresql://orth12_worker@127.0.0.1:45680/orth12"
export ORTH_OPERATOR_USER="orth12-rehearsal" ORTH_OPERATOR_PASSWORD="orth12-local-only"
export HOST=127.0.0.1
export ORTH_APPLICATION_API_ORIGIN="http://127.0.0.1:45681"
export ORTH_GOVERNANCE_API_URL="http://127.0.0.1:45682/api/governance/v1/"
export ORTH_OPERATIONS_ORIGIN="http://127.0.0.1:45683"
export ORTH_DATA_DIR="$PWD/.orth-data/attachments"
