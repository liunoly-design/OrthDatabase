import assert from "node:assert/strict";
import { topicReplay } from "./topic-replay.mjs";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { sha256 } from "../../src/attachments.ts";
import { collectPrice, stageAwardBatch } from "../../src/collect-price.ts";
import { readTraumaHenanRow, readTraumaRenewalRow, traumaAwardParserVersion, traumaSources } from "../../src/trauma-award.ts";

const replay = topicReplay(14);
const app = replay.app;
const governance = replay.governance + "/api/governance/v1/";
const directory = replay.originals;
const evidence = replay.evidence;
const rowsPath = evidence + "/trauma-price-rows.json";
const files = { henan: "qinghai1.xlsx", hebei: "chengde.xlsx", renewal: "qinghai-renewal2.xlsx" };
const authorization = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
const legacyRows = new Set([1958, 1959, 1962, 1963, 2034, 2035, 2042, 2043]);
const renewalKey = row => [row.cells[1], row.cells[12]].join("|");

assert.equal(process.env.ORTH_APPLICATION_API_ORIGIN, app);
assert.equal(process.env.ORTH_GOVERNANCE_API_URL, governance);
assert.equal(process.env.ORTH_WORKER_DATABASE_URL, replay.database("worker"));
assert.equal(process.env.ORTH_DATA_DIR, resolve(".orth-data/attachments"));

async function request(url, status = 200, method = "GET") {
  const headers = {
    ...(url.startsWith(governance) && { authorization }),
    ...(method === "POST" && { "content-type": "application/json" })
  };
  const response = await fetch(url, { method, headers, ...(method === "POST" && { body: "{}" }) });
  assert.equal(response.status, status, url + (response.status === status ? "" : " " + await response.text()));
  return status === 200 ? response.json() : null;
}

async function stage(persist) {
  const originals = {};
  for (const [kind, file] of Object.entries(files)) {
    originals[kind] = await readFile(directory + "/" + file);
    assert.equal(sha256(originals[kind]), traumaSources[kind].digest, file);
  }
  const data = JSON.parse(execFileSync("python3", ["scripts/acceptance/issue14-read-sheets.py", directory],
    { encoding: "utf8", maxBuffer: 96 * 1024 * 1024 }));
  const rows = [];
  const audit = [];
  const legacy = new Map();
  const existing = persist ? new Set((await request(governance + "candidates")).map(row => row.price_id)) : new Set();

  async function save(kind, candidates, counts) {
    assert.equal(new Set(candidates.map(row => row.price_id)).size, candidates.length);
    const replays = candidates.filter(row => existing.has(row.price_id)).length;
    if (persist) await stageAwardBatch(candidates, originals[kind], "ORTH_WORKER_DATABASE_URL", traumaAwardParserVersion);
    rows.push(...candidates);
    audit.push({ kind, sha256: traumaSources[kind].digest, candidates: candidates.length, replays, ...counts });
  }

  for (const kind of ["henan", "hebei"]) {
    const [[sheet, raw]] = Object.entries(data[kind]);
    const header = raw[1];
    assert.deepEqual([header.cells[0], header.cells[8], header.cells[9], header.cells[12]],
      ["产品编码", "规格", "型号", "中选价格（元）"]);
    const candidates = [];
    let excluded = 0, pending = 0;
    for (const row of raw.slice(2)) {
      if (legacyRows.has(row.number)) {
        if (kind === "henan") legacy.set(row.cells[0], row.cells);
        else assert.deepEqual(row.cells, legacy.get(row.cells[0]), "跨地区同一联盟官方清单的同编码行");
        candidates.push(readTraumaHenanRow(row, header, sheet, traumaSources[kind]));
      } else if (["普通接骨螺钉", "中空（空心）螺钉（非锁定）"].includes(row.cells[1])) pending++;
      else excluded++;
    }
    assert.equal(candidates.length, legacyRows.size);
    await save(kind, candidates, { total: raw.length - 2, excluded, pending, duplicates: 0 });
  }

  const productRows = data.renewal["产品表"];
  const products = Map.groupBy(productRows.slice(1), row => [row.cells[3], row.cells[11]].join("|"));
  const candidates = new Map();
  const sheets = {};
  for (const [sheet, raw] of Object.entries(data.renewal)) {
    if (sheet === "产品表") continue;
    const [header, ...dataRows] = raw;
    assert.deepEqual(header.cells.slice(22), ["是否中选", "中选价格", "中选部件价格", "伴随服务价格"]);
    const stats = { reviewed: dataRows.length, candidates: 0, duplicates: 0, excluded: [], pending: [] };
    for (const row of dataRows) {
      if (row.cells[22] !== "招标范围内-中选") {
        stats.excluded.push({ row: row.number, status: row.cells[22] });
        continue;
      }
      try {
        const linked = (products.get(renewalKey(row)) ?? []).filter(product => product.cells[24] === row.cells[22]);
        if (linked.length !== 1) throw new Error("无法唯一对应同部件及注册证的中选产品");
        const candidate = readTraumaRenewalRow(row, linked[0], sheet, header);
        const key = JSON.stringify([candidate.source.trauma_award, candidate.product_system, candidate.applicant, candidate.amount]);
        if (candidates.has(key)) stats.duplicates++;
        else {
          candidates.set(key, candidate);
          stats.candidates++;
        }
      } catch (error) {
        stats.pending.push({ row: row.number, reason: error.message });
      }
    }
    sheets[sheet] = stats;
  }
  assert.ok([...candidates.values()].some(row => row.source.trauma_award.service_amount !== null), "必须包含实际披露服务金额的原表行");
  await save("renewal", [...candidates.values()], { sheets, productRows: productRows.length - 1 });
  await writeFile(rowsPath, JSON.stringify(rows, null, 2));
  await writeFile(evidence + "/trauma-intake.json", JSON.stringify(audit, null, 2));
  console.log(JSON.stringify(audit.map(({ sheets, ...summary }) => ({ ...summary, sheets })), null, 2));
}

async function publish() {
  const rows = JSON.parse(await readFile(rowsPath, "utf8"));
  const statuses = new Map((await request(governance + "candidates")).map(row => [row.price_id, row.status]));
  let cursor = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (cursor < rows.length) {
      const { price_id } = rows[cursor++];
      const status = statuses.get(price_id);
      assert.ok(status, price_id);
      const url = governance + "candidates/" + price_id;
      if (status === "待复核") await request(url + "/review", 204, "POST");
      if (status !== "已发布") await request(url + "/publish", 204, "POST");
    }
  }));
  console.log("发布", rows.length);
}

async function verify() {
  const rows = JSON.parse(await readFile(rowsPath, "utf8"));
  const report = {};
  for (const [round, candidates] of Map.groupBy(rows, row => row.source.procurement_scope.round_id)) {
    const query = new URLSearchParams({ round_id: round, subject_kind: "component" });
    const found = new Map();
    do {
      const page = await request(app + "/api/v1/prices?" + query);
      for (const price of page.prices) {
        assert.ok(!found.has(price.price_id));
        found.set(price.price_id, price);
      }
      if (page.next_cursor) query.set("after", page.next_cursor);
      else query.delete("after");
    } while (query.has("after"));
    assert.equal(found.size, candidates.length);
    for (const candidate of candidates) {
      const price = found.get(candidate.price_id);
      assert.ok(price);
      assert.deepEqual([price.amount, price.region, price.effective_from, price.unit, price.service_fee_basis],
        [candidate.amount, candidate.region, candidate.effective_from, "元/个", candidate.service_fee_basis]);
    }
    report[round] = found.size;
  }
  const next = await request(app + "/api/v1/prices?round_id=trauma-jjj-renewal-2026");
  assert.deepEqual(next.prices, []);
  for (const row of rows.filter(row => row.source.row_number === 1958)) {
    const detail = await request(app + "/api/v1/catalog/quotes/" + row.price_id);
    assert.equal(detail.related_trauma_prices.length, 1);
    assert.notEqual(detail.related_trauma_prices[0].region, row.region);
    assert.equal(detail.attachment.location, row.source.sheet_name + " · M1958");
  }
  await writeFile(evidence + "/trauma-public-reconciliation.json", JSON.stringify(report, null, 2));
  console.log(report);
}

async function seedRegressionPrices() {
  const samples = [
    ["hunan-joint-results", "xls", "aj_8ccf6bc8657afcaaa14a3a3e901056fc"],
    ["spine-beijing-components", "xlsx", "aj_8b52910bacfcf507c375d519acc26454"]
  ];
  for (const [name, extension, id] of samples) {
    const result = await collectPrice("samples/" + name + ".json", "samples/" + name + "." + extension,
      "ORTH_WORKER_DATABASE_URL");
    assert.equal(result.price_id, id);
    const url = governance + "candidates/" + id;
    for (const operation of ["review", "publish"]) await request(url + "/" + operation, 204, "POST");
  }
}

switch (process.argv[2]) {
  case "preflight": await stage(false); break;
  case "stage": await stage(true); break;
  case "publish": await publish(); break;
  case "verify": await verify(); break;
  case "seed-regressions": await seedRegressionPrices(); break;
  default: throw new Error("Use preflight, stage, publish, verify, or seed-regressions");
}
