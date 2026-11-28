#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
cd "$root"
source scripts/acceptance/issue17-env.sh
node --input-type=module -e 'import { requireDemoServices } from "./scripts/acceptance/isolated-services.mjs"; await requireDemoServices(true)'
mode=${1:-}
hubei=.orth-data/official/catalog/hubei-20241115.xlsx
evidence=.orth-data/evidence

projection() {
  psql "$DATABASE_URL" -XqAt -v ON_ERROR_STOP=1 <<'SQL'
SELECT 'prices',count(*),md5(string_agg(to_jsonb(p)::text, '|' ORDER BY p.price_id)) FROM orth_catalog.price_v1 p
UNION ALL SELECT 'price_versions',count(*),md5(string_agg(to_jsonb(v)::text, '|' ORDER BY v.price_id,v.record_version)) FROM orth_catalog.price_public_versions_v1 v
UNION ALL SELECT 'policies',count(*),md5(string_agg(to_jsonb(v)::text, '|' ORDER BY v.id)) FROM orth_catalog.policy_version_v1 v
UNION ALL SELECT 'candidates',count(*),md5(string_agg(concat_ws(':',price_id,reviewed_at,reviewed_by), '|' ORDER BY price_id)) FROM orth_governance.import_candidate;
SQL
}

case "$mode" in
  initial|repeat) ;;
  *) printf 'Usage: %s {initial|repeat}\n' "$0" >&2; exit 2 ;;
esac

if [[ "$mode" == repeat ]]; then projection > "$evidence/before-repeat.txt"; fi
for issue in 12 13 14 15; do
  logs="$evidence/$issue"
  mkdir -p "$logs"
  for action in stage publish verify; do
    node "scripts/acceptance/issue$issue-prices.mjs" "$action" > "$logs/$mode-$action.log" 2>&1
    if [[ "$action" == stage && "$mode" == initial ]]; then
      node "scripts/acceptance/issue$issue-browser.mjs" review > "$logs/initial-review.log" 2>&1
    fi
    if [[ "$issue" == 12 && "$action" == publish ]]; then
      node scripts/acceptance/issue12-prices.mjs revise-hunan "$hubei" > "$logs/$mode-revise.log" 2>&1
    fi
  done
  node "scripts/acceptance/issue$issue-policies.mjs" publish > "$logs/$mode-policies.log" 2>&1
done
if [[ "$mode" == repeat ]]; then
  projection > "$evidence/after-repeat.txt"
  diff -u "$evidence/before-repeat.txt" "$evidence/after-repeat.txt"
fi
