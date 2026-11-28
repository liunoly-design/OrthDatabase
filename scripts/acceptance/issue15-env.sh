# Source from the checkout root. These credentials are for the isolated loopback preview.
export DATABASE_URL="postgresql://orth15_owner@127.0.0.1:45710/orth15"
export TEST_DATABASE_URL="postgresql://orth15_owner@127.0.0.1:45710/postgres"
export ORTH_APPLICATION_DATABASE_URL="postgresql://orth15_application@127.0.0.1:45710/orth15"
export ORTH_GOVERNANCE_DATABASE_URL="postgresql://orth15_governance@127.0.0.1:45710/orth15"
export ORTH_PUBLISHER_DATABASE_URL="postgresql://orth15_publisher@127.0.0.1:45710/orth15"
export ORTH_WORKER_DATABASE_URL="postgresql://orth15_worker@127.0.0.1:45710/orth15"
export ORTH_OPERATOR_USER="orth15-rehearsal" ORTH_OPERATOR_PASSWORD="orth15-local-only"
export HOST=127.0.0.1
export ORTH_APPLICATION_API_ORIGIN="http://127.0.0.1:45711"
export ORTH_GOVERNANCE_API_URL="http://127.0.0.1:45712/api/governance/v1/"
export ORTH_WEB_ACCOUNT_ORIGIN="http://127.0.0.1:45711"
export ORTH_OPERATIONS_ORIGIN="http://127.0.0.1:45713"
export ORTH_DATA_DIR="$PWD/.orth-data/attachments"
