#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
reference=${1:?supply the archived #37 original-files directory}
nmpa=${2:?supply the archived #29 official files directory}
policies=${3:?supply the archived #35 official policy directory}
source scripts/acceptance/issue16-env.sh official
originals="$PWD/.orth-data/demo-originals"
evidence="$PWD/.orth-data/evidence/official"
mkdir -p "$originals" "$evidence"
# Link only files read by the Worker. The seeder derives separate local policy HTML files.
names=$(node --input-type=module - "$reference/replay.json" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const manifest = JSON.parse(readFileSync(process.argv[2], "utf8"));
for (const { name } of manifest.files) {
  assert.match(name, /^[\w.-]+$/u);
  assert.ok(name !== "." && name !== "..");
  console.log(name);
}
console.log("udi_full.url");
JS
)
while IFS= read -r name; do
  case "$name" in
    award.html|fujian.html|hunan.html) ;;
    *) ln -sfn "$reference/$name" "$originals/$name" ;;
  esac
done <<< "$names"
for generated in award.html fujian.html hunan.html policy-manifest.json published.json replay.json; do
  [[ ! -L "$originals/$generated" ]]
done
cp "$reference/replay.json" "$originals/replay.json"
node --input-type=module -e 'import {requireDemoServices} from "./scripts/acceptance/isolated-services.mjs"; await requireDemoServices(true)'
node src/start-catalog-worker.ts "$originals/hubei-20241115.xlsx" > "$evidence/catalog-worker.json"
node src/start-worker.ts samples/hunan-joint-results.json samples/hunan-joint-results.xls > "$evidence/hunan-worker.json"
node scripts/acceptance/seed-mixed-demo.mjs "$originals" "$nmpa" "$policies" "$originals" > "$evidence/seed-mixed.log"
node src/start-catalog-worker.ts --mixed-replay "$originals/replay.json" "$originals" > "$evidence/mixed-worker.json"
node src/start-catalog-worker.ts --mixed-replay "$originals/replay.json" "$originals" > "$evidence/mixed-rerun.json"
batch=$(node --input-type=module - "$evidence" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = file => JSON.parse(readFileSync(process.argv[2] + "/" + file, "utf8"));
const first = read("mixed-worker.json");
const rerun = read("mixed-rerun.json");
assert.equal(first.id, rerun.id);
assert.equal(rerun.replayed, true);
console.log(rerun.id);
JS
)
node scripts/acceptance/verify-mixed-replay.mjs "$originals/replay.json" "$batch" > "$evidence/reconcile.json"
