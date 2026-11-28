import assert from "node:assert/strict";
import { topicReplay } from "./topic-replay.mjs";
import { dirname, resolve } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { read } from "xlsx";
import { awardTableBytes, extractHtmlAwardCandidates, parseImportManifest } from "../../src/price-import.ts";
import { collectPrice } from "../../src/collect-price.ts";
import { sha256 } from "../../src/attachments.ts";

const replay = topicReplay(12);
const app = process.env.ORTH_APPLICATION_API_ORIGIN;
const gov = process.env.ORTH_GOVERNANCE_API_URL;
const ops = process.env.ORTH_OPERATIONS_ORIGIN;
assert.equal(app, replay.app);
assert.equal(gov, replay.governance + "/api/governance/v1/");
assert.equal(ops, replay.ops);
assert.equal(process.env.ORTH_WORKER_DATABASE_URL, replay.database("worker"));
assert.equal(process.env.ORTH_DATA_DIR, resolve(".orth-data/attachments"));

const evidence = replay.evidence;
const manifestFolder = ".orth-data/manifests";
const statePath = evidence + "/price-rows.json";
const flaggedSerials = new Set([23, 62, 166]);
const chongqingNotice = "https://ylbzj.cq.gov.cn/zwgk_535/gstz/202411/t20241125_13830709_wap.html";
const auth = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
const download = filename => readFile(filename).then(bytes => ({ bytes, digest: sha256(bytes) }));
async function request(url, status = 200, body) {
  const response = await fetch(url, { headers: { authorization: auth, ...(body && { "content-type": "application/json" }) },
    ...(body && { method: "POST", body: JSON.stringify(body) }) });
  assert.equal(response.status, status, url + " " + (response.status === status ? "" : await response.text()));
  return response;
}
const manifest = name => readFile("samples/" + name + ".json", "utf8").then(JSON.parse);

async function stage(batch, template, sourcePath, rowNumber, supplyPath) {
  const input = { ...template, row_number: rowNumber };
  const path = manifestFolder + "/" + batch + "/" + rowNumber + ".json";
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(input));
  const result = await collectPrice(path, sourcePath, "ORTH_WORKER_DATABASE_URL", supplyPath);
  return { batch, row: rowNumber, ...result };
}

async function mapInParallel(items, handle, n = 6) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    for (let i = next++; i < items.length; i = next++) results[i] = await handle(items[i]);
  }));
  return results;
}

async function stageRows() {
  const [first, national, hunan, fujian] = await Promise.all(
    ["hebei-joint-first-system", "national-joint-extension", "hunan-joint-results", "fujian-joint-results"].map(manifest));
  const hebeiFile = "samples/hebei-joint-first-system.xlsx";
  const nationalFile = replay.originals + "/extension-tianjin.html";
  const hunanFile = "samples/hunan-joint-results.xls";
  const nationalBytes = awardTableBytes(parseImportManifest(national).source, await readFile(nationalFile));
  assert.ok(nationalBytes.equals(gunzipSync(await readFile("samples/national-joint-results.html.gz"))));
  const nationalRows = extractHtmlAwardCandidates(parseImportManifest(national), nationalBytes);
  assert.equal(nationalRows.length, 167);
  async function pricedRows(input, file, count) {
    const { bytes, digest } = await download(file);
    assert.equal(digest, input.sha256);
    const { Sheets } = read(bytes, { type: "buffer", sheets: input.sheet_name });
    const sheet = Sheets[input.sheet_name];
    const rows = Object.keys(sheet).filter(cell => /^A\d+$/.test(cell) && Number.isInteger(sheet[cell].v))
      .map(cell => Number(cell.slice(1))).sort((a, b) => a - b);
    assert.equal(rows.length, count);
    return rows.map(row => ({ row, serial: sheet["A" + row].v }));
  }
  const sources = [
    { key: "hebei-first", input: first, file: hebeiFile, rows: await pricedRows(first, hebeiFile, 721) },
    { key: "national-extension", input: national, file: nationalFile, rows: nationalRows.map(candidate => ({
      row: candidate.source.row_number, serial: Number(candidate.original_rows.at(-1).cells[0])
    })) },
    { key: "hunan-extension", input: hunan, file: hunanFile, rows: await pricedRows(hunan, hunanFile, 167) },
    { key: "fujian-extension", input: fujian, file: nationalFile, rows: [{ row: fujian.row_number, serial: 1 }] }
  ];
  const results = [];
  for (const { key, input, file, rows } of sources) {
    results.push(...await mapInParallel(rows, async ({ row, serial }) => {
      const needsReview = (key === "national-extension" || key === "hunan-extension") && flaggedSerials.has(serial);
      const template = needsReview ? { ...input, governance: { unresolved: [
        "重庆正式执行附件同序号标注取消中选资格，福建资格附件也未列。请核对全国及湖南的资格变更原件与生效日。",
        chongqingNotice
      ] } } : input;
      return { ...await stage(key, template, file, row), serial, needsReview };
    }));
    console.log(key, rows.length);
    await writeFile(statePath, JSON.stringify(results, null, 2));
  }
  assert.equal(new Set(results.map(row => row.price_id)).size, results.length);
}

async function publishRows() {
  const rows = JSON.parse(await readFile(statePath, "utf8"));
  assert.equal(rows.length, 1056);
  const candidates = await (await request(gov + "candidates")).json();
  const statuses = new Map(candidates.map(row => [row.price_id, row.status]));
  assert.equal(rows.filter(row => !statuses.has(row.price_id)).length, 0);
  const published = await mapInParallel(rows, async row => {
    const { price_id } = row;
    if (row.needsReview) {
      assert.equal(statuses.get(price_id), "待复核", price_id + " 需要保留在待复核队列");
      await request(app + "/api/v1/prices/" + price_id, 404);
      return { ...row, status: "待复核" };
    }
    if (statuses.get(price_id) === "待复核") await request(gov + "candidates/" + price_id + "/review", 204, {});
    if (statuses.get(price_id) !== "已发布") await request(gov + "candidates/" + price_id + "/publish", 204, {});
    return { ...row, status: "已发布" };
  });
  await writeFile(evidence + "/price-publications.json", JSON.stringify(published, null, 2));
}

async function reviseHunan(supplyPath) {
  const rows = JSON.parse(await readFile(statePath, "utf8"));
  const legacy = rows.find(row => row.batch === "hunan-extension" && row.row === 5);
  assert.equal(legacy.price_id, "aj_8ccf6bc8657afcaaa14a3a3e901056fc");
  const endpoint = app + "/api/v1/prices/" + legacy.price_id;
  const before = await (await request(endpoint)).json();
  assert.equal(before.amount, "5896.00");
  const input = await manifest("hunan-joint-governance");
  if (before.record_version === 1) {
    assert.equal((await download(supplyPath)).digest, input.supply.sha256);
    const staged = await stage("hunan-evidence", {
      ...input, change: { operation: "additional_evidence", target_price_id: legacy.price_id,
        target_record_version: 1, reason: "补充采购文件的类别组成和可核对的湖北供应清单系统示例。" }
    }, "samples/hunan-joint-results.xls", 5, supplyPath);
    assert.equal(staged.price_id, legacy.price_id);
    for (const action of ["review", "publish"]) await request(gov + "candidates/" + staged.candidate_id + "/" + action, 204, {});
  }
  const after = await (await request(endpoint)).json();
  assert.deepEqual({ ...after, record_version: before.record_version }, before);
  const { published_versions: versions } = await (await request(app + "/api/v1/catalog/quotes/" + legacy.price_id)).json();
  assert.deepEqual(versions.map(row => [row.record_version, row.amount, row.attachment.location]),
    [[2, "5896.00", "Sheet1 · G5"], [1, "5896.00", "Sheet1 · G5"]]);
  await writeFile(evidence + "/hunan-legacy-version.json", JSON.stringify({ before, after, versions }, null, 2));
}

async function verifyPublishedRows() {
  const published = JSON.parse(await readFile(evidence + "/price-publications.json", "utf8"));
  const firstSource = await manifest("hebei-joint-first-system");
  const extensionSource = await manifest("national-joint-extension");
  const hunanSource = await manifest("hunan-joint-results");
  const hebei = read(await readFile("samples/hebei-joint-first-system.xlsx"), {
    type: "buffer", sheets: firstSource.sheet_name
  }).Sheets[firstSource.sheet_name];
  const hunan = read(await readFile("samples/hunan-joint-results.xls"), {
    type: "buffer", sheets: hunanSource.sheet_name
  }).Sheets[hunanSource.sheet_name];
  const extension = read(gunzipSync(await readFile("samples/national-joint-results.html.gz")).toString("utf8"), {
    type: "string"
  }).Sheets.Sheet1;
  const batches = {
    "hebei-first": { sheet: hebei, round: "GH-HD2021-1", region: "河北省", kind: "kit", effective: "2022-04-30" },
    "national-extension": { sheet: extension, round: "GH-HD2024-1", region: "全国", kind: "kit_category", effective: null },
    "hunan-extension": { sheet: hunan, round: "GH-HD2024-1", region: "湖南省", kind: "kit_category", effective: "2024-10-15" },
    "fujian-extension": { sheet: extension, round: "GH-HD2024-1", region: "福建省", kind: "kit_category", effective: "2024-10-12" }
  };
  const results = [];
  for (const [batch, { sheet, round, region, kind, effective }] of Object.entries(batches)) {
    const expected = new Map(published.filter(item => item.batch === batch && item.status === "已发布").map(item => [item.price_id, item.row]));
    const rows = [];
    const params = new URLSearchParams({ round_id: round, region });
    do {
      const page = await (await request(app + "/api/v1/prices?" + params)).json();
      rows.push(...page.prices);
      if (page.next_cursor) params.set("after", page.next_cursor);
      else params.delete("after");
    } while (params.has("after"));
    assert.equal(rows.length, expected.size);
    assert.equal(new Set(rows.map(row => row.price_id)).size, rows.length);
    for (const price of rows) {
      assert.ok(expected.has(price.price_id));
      const row = expected.get(price.price_id);
      assert.deepEqual([price.subject_kind, price.region, price.round_id, price.effective_from,
        price.service_fee_basis, price.unit, price.amount, price.kit_version_id],
      [kind, region, round, effective, "含伴随服务费", "元/套", Number(sheet["G" + row].v).toFixed(2),
        kind === "kit" ? sheet["B" + row].v : null]);
    }
    results.push({ batch, round, region, published: rows.length, amount_and_scope_match: rows.length });
  }
  const withheld = published.filter(row => row.status === "待复核");
  assert.equal(withheld.length, 6);
  for (const row of withheld) {
    await request(app + "/api/v1/prices/" + row.price_id, 404);
    const candidate = await (await request(gov + "candidates/" + row.price_id)).json();
    assert.equal(candidate.status, "待复核");
    assert.ok(candidate.governance.unresolved.includes(chongqingNotice));
  }
  await writeFile(evidence + "/public-price-reconciliation.json", JSON.stringify({ results, withheld }, null, 2));
}

switch (process.argv[2]) {
  case "stage": await stageRows(); break;
  case "publish": await publishRows(); break;
  case "verify": await verifyPublishedRows(); break;
  case "revise-hunan": await reviseHunan(process.argv[3]); break;
  default: throw new Error("Use stage, publish, verify, or revise-hunan <hubei-20241115.xlsx>");
}
