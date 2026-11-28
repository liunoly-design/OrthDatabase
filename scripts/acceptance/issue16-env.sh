# Source from the checkout root. These are dedicated, loopback-only acceptance logins.
case "${1:-}" in
  before|after|before-paced|after-paced)
    orth16_database="orth37_capacity_16_${1/-/_}"
    orth16_app_port=45671
    orth16_gov_port=45672
    orth16_ops_port=45673
    export ORTH_ACCEPTANCE_PROFILE="issue16-capacity"
    ;;
  official)
    orth16_database=orth16_official
    orth16_app_port=45674
    orth16_gov_port=45675
    orth16_ops_port=45676
    export ORTH_ACCEPTANCE_PROFILE="issue16-official"
    ;;
  *) return 2 ;;
esac
export DATABASE_URL="postgresql://orth16_owner@127.0.0.1:45670/$orth16_database"
export TEST_DATABASE_URL="postgresql://orth16_owner@127.0.0.1:45670/postgres"
export ORTH_APPLICATION_DATABASE_URL="postgresql://orth16_application@127.0.0.1:45670/$orth16_database?application_name=orth16-application"
export ORTH_GOVERNANCE_DATABASE_URL="postgresql://orth16_governance@127.0.0.1:45670/$orth16_database"
export ORTH_PUBLISHER_DATABASE_URL="postgresql://orth16_publisher@127.0.0.1:45670/$orth16_database"
export ORTH_WORKER_DATABASE_URL="postgresql://orth37_worker@127.0.0.1:45670/$orth16_database?application_name=orth16-worker"
export ORTH_OPERATOR_USER="orth16-rehearsal" ORTH_OPERATOR_PASSWORD="orth16-local-only"
export HOST=127.0.0.1
export ORTH_APPLICATION_API_ORIGIN="http://127.0.0.1:$orth16_app_port"
export ORTH_GOVERNANCE_API_URL="http://127.0.0.1:$orth16_gov_port/api/governance/v1/"
export ORTH_OPERATIONS_ORIGIN="http://127.0.0.1:$orth16_ops_port"
export ORTH_DATA_DIR="$PWD/.orth-data/attachments/$1"
