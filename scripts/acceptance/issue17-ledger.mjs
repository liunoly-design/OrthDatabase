import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { Pool } from "pg";
import { sha256 } from "../../src/attachments.ts";
import { convertPolicy } from "../../src/policy-extract.ts";
import { policyEffectLabels } from "../../src/policy-display.ts";
import { requireDemoServices } from "./isolated-services.mjs";

assert.equal(process.env.ORTH17_REPLAY, "1");
await requireDemoServices(true);
const evidence = ".orth-data/evidence";
const read = path => readFile(evidence + "/" + path, "utf8").then(JSON.parse);
const publicBase = process.env.ORTH_APPLICATION_API_ORIGIN;
const governance = process.env.ORTH_GOVERNANCE_API_URL;
const authorization = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
async function get(url, headers) {
  const reply = await fetch(url, { headers });
  assert.equal(reply.status, 200, url);
  return reply;
}

const batches = [
  { issue: 12, category: "人工关节", candidates: "price-rows.json", accounts: "policies.json" },
  { issue: 13, category: "骨科脊柱", candidates: "price-rows.json", accounts: "policies.json" },
  { issue: 14, category: "骨科创伤", candidates: "trauma-price-rows.json", accounts: "trauma-policies.json" },
  { issue: 15, category: "运动医学", candidates: "sports-price-candidates.json", accounts: "sports-policies.json" }
];
const db = new Pool({ connectionString: process.env.DATABASE_URL });
let rows, integrity, versions;
try {
  ({ rows } = await db.query(`
    SELECT c.price_id, c.source->>'notice_url' AS notice_url, c.source->>'attachment_url' AS attachment_url,
      c.source->>'sheet_name' AS sheet_name, c.source->>'sha256' AS sha256,
      c.reviewed_at IS NOT NULL AS reviewed, p.price_id IS NOT NULL AS published
    FROM orth_governance.import_candidate AS c
    LEFT JOIN orth_catalog.publication_revision AS p ON p.candidate_id = c.price_id
  `));
  ({ rows: [integrity] } = await db.query(`
    SELECT
      (SELECT count(*)::int FROM orth_governance.collection_task t
        LEFT JOIN orth_governance.import_candidate c ON c.price_id = t.candidate_id
        WHERE t.status = 'imported' AND c.price_id IS NULL) AS imported_tasks_without_candidate,
      (SELECT count(*)::int FROM orth_catalog.price_record p
        LEFT JOIN orth_catalog.publication_revision r USING (price_id,record_version)
        WHERE r.price_id IS NULL) AS prices_without_current_revision,
      (SELECT count(*)::int FROM orth_catalog.publication_revision r
        LEFT JOIN orth_catalog.price_record p USING (price_id)
        WHERE p.price_id IS NULL) AS revisions_without_price,
      (SELECT count(*)::int FROM orth_governance.monitor_run r LEFT JOIN orth_governance.monitor_version v USING (version_id)
        WHERE r.status = 'succeeded' AND v.version_id IS NULL) AS successful_runs_without_version
  `));
  ({ rows: [versions] } = await db.query(`
    SELECT (SELECT count(*)::int FROM orth_catalog.price_v1) AS public_prices,
      (SELECT count(*)::int FROM orth_catalog.price_public_versions_v1) AS public_price_versions,
      (SELECT count(*)::int FROM orth_catalog.policy_version_v1) AS public_policy_versions
  `));
} finally {
  await db.end();
}
assert.ok(Object.values(integrity).every(count => count === 0));

const before = await readFile(evidence + "/before-repeat.txt", "utf8");
const after = await readFile(evidence + "/after-repeat.txt", "utf8");
assert.equal(before, after, "Same-source replay changed the release");
const candidates = new Map(rows.map(row => [row.price_id, row]));
const warned = [];
const accountedPrices = new Set();
const allPolicies = new Map();
const coverage = await (await get(publicBase + "/api/v1/procurement/topics")).json();

for (const batch of batches) {
  const topic = coverage.topics.find(item => item.category === batch.category);
  const inputs = await read(batch.issue + "/" + batch.candidates);
  const sources = new Map();
  for (const input of inputs) {
    const row = candidates.get(input.price_id);
    assert.ok(row, input.price_id);
    assert.ok(!accountedPrices.has(row.price_id), "Same price ID assigned to two topic sources: " + row.price_id);
    accountedPrices.add(row.price_id);
    const division = input.batch ?? input.source?.sports_award?.basis ?? input.cell?.match(/^[A-Z]+/)?.[0] ?? "";
    const key = JSON.stringify([row.notice_url, row.attachment_url, row.sheet_name, row.sha256, division]);
    const source = sources.get(key) ?? { notice_url: row.notice_url, attachment_url: row.attachment_url,
      sheet_name: row.sheet_name, sha256: row.sha256, division, candidates: 0, published: 0, pending: 0, repeated_reimports: 0 };
    source.candidates++;
    source.repeated_reimports++;
    if (row.published) {
      assert.ok(row.reviewed);
      source.published++;
    } else {
      assert.equal(row.reviewed, false);
      source.pending++;
      warned.push(row.price_id);
    }
    sources.set(key, source);
  }
  batch.sources = [...sources.values()];
  batch.prices = topic.rounds.flatMap(round => round.coverage).reduce((sum, item) => sum + item.price_count, 0);
  assert.equal(batch.sources.reduce((sum, source) => sum + source.published, 0), batch.prices);
  batch.policy_inputs = await read(batch.issue + "/" + batch.accounts);
  for (const policy of batch.policy_inputs) {
    policy.input_sha256 = policy.sha256 ?? policy.original_sha256;
    const prior = allPolicies.get(policy.version_id);
    if (prior) {
      assert.equal(prior.source_url, policy.source_url);
      assert.equal(prior.policy_id, policy.policy_id);
      policy.disposition = "相同官方业务版本";
      continue;
    }
    const publicVersion = "/api/v1/policies/" + policy.policy_id + "/versions/" + policy.version_id;
    const detail = await (await get(publicBase + publicVersion)).json();
    assert.ok(detail.paragraphs.length > 0);
    assert.equal(detail.source_url, policy.source_url);
    const stored = await get(governance + "policies/versions/" + policy.version_id + "/original", { authorization });
    assert.equal(sha256(Buffer.from(await stored.arrayBuffer())), policy.input_sha256);
    policy.disposition = "公开版本与归档哈希一致";
    allPolicies.set(policy.version_id, policy);
  }
  const effectTotals = await Promise.all(Object.keys(policyEffectLabels).map(async effect => {
    const query = new URLSearchParams({ category: batch.category, effect });
    const { total } = await (await get(publicBase + "/api/v1/policies?" + query)).json();
    return [effect, total];
  }));
  const total = effectTotals.reduce((sum, [, count]) => sum + count, 0);
  assert.equal(total, batch.policy_inputs.length);
  batch.policy_count_for_topic = total;
  batch.policy_effect_counts = Object.fromEntries(effectTotals);
}

const shared = batches[3].policy_inputs.filter(item => item.disposition === "相同官方业务版本");
assert.equal(shared.length, 3);
for (const policy of shared) {
  const number = policy.source_url.match(/show(\d+)\.html$/)[1];
  const names = [`13/tianjin-${number}.html`, `15/national-${number}.html`];
  const [spine, sports] = await Promise.all(names.map(async name => {
    const bytes = await readFile(".orth-data/official/" + name);
    return { sha256: sha256(bytes), markdown: (await convertPolicy(name, bytes, ".detailAllcontainer", policy.title)).markdown };
  }));
  assert.equal(spine.sha256, allPolicies.get(policy.version_id).input_sha256);
  assert.equal(sports.sha256, policy.input_sha256);
  assert.notEqual(spine.sha256, sports.sha256);
  assert.equal(spine.markdown, sports.markdown);
  policy.disposition = "两个 HTML 快照字节不同，提取正文一致，共用已发布版本";
  policy.published_original_sha256 = spine.sha256;
}

assert.equal(allPolicies.size, versions.public_policy_versions);
assert.equal(batches.reduce((sum, batch) => sum + batch.prices, 0), versions.public_prices);
assert.equal(warned.length, 6);
for (const id of warned) {
  assert.equal((await fetch(publicBase + "/api/v1/prices/" + id)).status, 404);
}
const joint = await read("12/public-price-reconciliation.json");
assert.deepEqual(warned.sort(), joint.withheld.map(row => row.price_id).sort());
const spine = await read("13/intake.json");
const trauma = await read("14/trauma-intake.json");
const traumaRaw = JSON.parse(execFileSync("python3", ["-B", "scripts/acceptance/issue17-trauma-row-count.py",
  ".orth-data/official/14/qinghai-renewal2.xlsx"], { encoding: "utf8" }));
await writeFile(evidence + "/14/raw-sheet-counts.json", JSON.stringify(traumaRaw, null, 2));
const sports = await read("15/sports-audit.json");
await writeFile(evidence + "/release-ledger.json", JSON.stringify({
  ...versions, integrity, coverage, batches, held_price_ids: warned, repeated_public_projection: after.trim().split("\n"),
  original_reconciliation: {
    joint,
    joint_xls_monitor_counts: (await read("monitor-survey.json")).report.counts,
    spine, spine_source_versions: await read("13/source-ledger.json"),
    trauma, trauma_raw_sheet_rows: traumaRaw,
    sports
  }
}, null, 2));
console.log(JSON.stringify({ ...versions, integrity, repeat_price_inputs: accountedPrices.size,
  policy_inputs: batches.reduce((sum, batch) => sum + batch.policy_inputs.length, 0), policy_shared_versions: shared.length }));
