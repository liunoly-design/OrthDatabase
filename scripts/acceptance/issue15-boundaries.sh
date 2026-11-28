#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
cd "$root"
source scripts/acceptance/issue15-env.sh

pause() {
  local pid expected
  pid=$(cat ".orth-data/$1.pid")
  expected=$2
  if [[ $(lsof -a -p "$pid" -iTCP:"$expected" -sTCP:LISTEN -n -P -t) != "$pid" ]]; then
    printf 'Unexpected PID or port for %s\n' "$1" >&2
    exit 2
  fi
  trap "kill -CONT $pid 2>/dev/null || true" EXIT
  kill -STOP "$pid"
}

resume() {
  kill -CONT "$(cat ".orth-data/$1.pid")"
  trap - EXIT
}

pause governance 45712
curl -fsS --max-time 5 'http://127.0.0.1:45711/api/v1/prices?round_id=GH-HD2023-1' >/dev/null
curl -fsS --max-time 5 'http://127.0.0.1:45711/policies' >/dev/null
resume governance
printf '客户价格与政策读取不依赖治理 API 进程\n'

pause application 45711
curl -fsS --max-time 5 -u "$ORTH_OPERATOR_USER:$ORTH_OPERATOR_PASSWORD" 'http://127.0.0.1:45713/ops/candidates/aj_6afb782ae788dc21a0ade61ffb273597' >/dev/null
curl -fsS --max-time 5 -u "$ORTH_OPERATOR_USER:$ORTH_OPERATOR_PASSWORD" 'http://127.0.0.1:45713/ops/policies/data/versions' >/dev/null
resume application
printf '运营候选与政策读取不依赖客户应用进程\n'

for url in 'http://127.0.0.1:45712/api/governance/v1/candidates' 'http://127.0.0.1:45713/ops/candidates/aj_6afb782ae788dc21a0ade61ffb273597/attachment'; do
  [[ $(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$url") == 401 ]]
done
printf '治理候选和原件归档需要运营身份\n'
