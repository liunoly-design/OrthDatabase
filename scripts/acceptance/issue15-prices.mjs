import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import XLSX from "xlsx";
import { sha256 } from "../../src/attachments.ts";
import { stageAwardBatch } from "../../src/collect-price.ts";
import {
  readJiangsuSportsRow, readNationalSportsRow, readRegionalSportsRow,
  sportsCategories, sportsPriceParserVersion, sportsSources, sportsSpecSheet
} from "../../src/sports-award.ts";
import { sportsRenewal, sportsRound } from "../../src/sports-procurement.ts";

const app = "http://127.0.0.1:45711";
const governance = "http://127.0.0.1:45712/api/governance/v1/";
const directory = ".orth-data/sources/";
const evidence = ".orth-data/evidence/";
const files = { award: "national-results.docx", supply: "national-supply.docx", shenzhen: "shenzhen.xlsx",
  qinghai: "qinghai.xlsx", jiangsu: "jiangsu.pdf" };
const regional = {
  shenzhen: {
    result: "shenzhen-results.docx", resultUrl: "https://hsa.sz.gov.cn/attachment/1/1458/1458228/11388193.docx",
    resultHash: "17de21f14fe04985c3b25689ce58d769a0c7833c5379cc745fd259d909d7893b",
    volume: "shenzhen-volume.xlsx", volumeUrl: "https://hsa.sz.gov.cn/attachment/1/1458/1458230/11388193.xlsx",
    volumeHash: "9d300a6e8f07c939cd08ed62d9b24977a47f29e9f67401c9d0c16c327b0d2994",
    sheet: "运动医学类", productColumn: 3, categoryColumn: 4, priceColumn: 6, qtyColumn: 10, header: 3
  },
  qinghai: {
    result: "qinghai-results.docx", resultUrl: "https://ybj.qinghai.gov.cn/1130137361_17144445100981n.docx",
    resultHash: "970fe24e87b6fc3441bb45a4bde87cff2fd32ec51564f2ae839b668ecdf63afb",
    volume: "qinghai-volume.xlsx", volumeUrl: "https://ybj.qinghai.gov.cn/1130137361_17144445457351n.xlsx",
    volumeHash: "c40834c67a6fae0694fbcceda8c2c72594ed4d97093515857b787159844ec9cd",
    sheet: "运动医学类耗材协议量明细", productColumn: 6, categoryColumn: 7, priceColumn: 9, qtyColumn: 13, header: 1
  }
};
const rowsPath = evidence + "sports-price-candidates.json";
const json = async path => JSON.parse(await readFile(path, "utf8"));
const save = (path, data) => writeFile(evidence + path, JSON.stringify(data, null, 2) + "\n");

async function fetchFile(file, url, digest) {
  const bytes = Buffer.from(await (await fetch(url, { signal: AbortSignal.timeout(60000) })).arrayBuffer());
  assert.equal(sha256(bytes), digest, url);
  await writeFile(directory + file, bytes);
}

async function fetchOriginals() {
  await mkdir(directory, { recursive: true });
  await Promise.all([
    ...Object.entries(files).map(([kind, file]) => fetchFile(file, sportsSources[kind].url, sportsSources[kind].digest)),
    ...Object.values(regional).flatMap(source => [
      fetchFile(source.result, source.resultUrl, source.resultHash),
      fetchFile(source.volume, source.volumeUrl, source.volumeHash)
    ])
  ]);
}

function worksheet(book, name) {
  const sheet = book.Sheets[name];
  assert.ok(sheet, name);
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: true })
    .map((cells, index) => ({ number: index + 1, cells: cells.map(value => String(value ?? "").trim()) }));
  return rows;
}

function summarize(row) {
  const { price_id, amount, region, effective_from, source, product_system, applicant } = row;
  const { configurations, ...award } = source.sports_award;
  return { price_id, amount, region, effective_from, source: { ...source, sports_award: { ...award, configuration_count: configurations.length } },
    product_system, applicant };
}

function confirmNationalRows(rows, key) {
  const candidates = [], outOfScope = [], pending = [], duplicates = [];
  for (const row of rows.slice(1)) {
    if (Number(row.cells[0]) >= 1 && Number(row.cells[0]) <= 11) {
      outOfScope.push(row.number);
      continue;
    }
    try {
      candidates.push(readNationalSportsRow(key, rows[0], row));
    } catch (error) {
      pending.push({ row: row.number, reason: error.message });
    }
  }
  const distinct = [];
  const groups = Map.groupBy(candidates, row => {
    const facts = row.source.sports_award;
    return JSON.stringify([facts.category_number, facts.category, facts.bidding_group, row.applicant, facts.registrant, facts.unit]);
  });
  for (const members of groups.values()) {
    const [first, ...rest] = members;
    if (members.some(row => row.amount !== first.amount)) {
      pending.push(...members.map(row => ({ row: row.source.row_number, reason: "相同已公开身份和计价配置有不同金额，原表缺少可判别产品码",
        value: row.source.sports_award.amount_text, related_rows: members.filter(other => other !== row).map(other => other.source.row_number) })));
      continue;
    }
    distinct.push(first);
    duplicates.push(...rest.map(row => ({ row: row.source.row_number, reason: "已公开身份、配置和金额与首见行一致", kept: first.source.row_number })));
  }
  return { candidates: distinct, audit: { rows: rows.length - 1, excluded_eye: outOfScope, pending, duplicates } };
}

function confirmRegionalRows(bytes, volumeBytes, key) {
  const book = XLSX.read(bytes);
  const specRows = worksheet(book, sportsSpecSheet);
  assert.deepEqual([specRows[regional[key].header - 1].cells[1], specRows[regional[key].header - 1].cells[4],
    ...specRows[regional[key].header - 1].cells.slice(12, 16)],
  ["部件编号", "国家医保编码（27位）", "规格", "型号", "药监UDI码", "注册证号"]);
  const specByPart = Map.groupBy(specRows.slice(regional[key].header), row => row.cells[1]);
  const parts = worksheet(book, "部件信息");
  const header = parts[regional[key].header - 1];
  const candidates = [], outOfScope = [], pending = [], unmatchedConfigurations = [];
  const body = parts.slice(header.number);
  const byCode = Map.groupBy(body, row => row.cells[4]);
  for (const row of body) {
    if (/^(?:人工晶体|粘弹剂)/.test(row.cells[3])) {
      outOfScope.push(row.number);
      continue;
    }
    try {
      if (byCode.get(row.cells[4]).length !== 1) throw new Error("部件标识重复，需要核对原始配置");
      const specs = specByPart.get(row.cells[4]) ?? [];
      const candidate = readRegionalSportsRow(key, header, row, specs);
      const linked = new Set(candidate.source.sports_award.configurations.map(row => row.row_number));
      if (!linked.size || linked.size !== specs.length) unmatchedConfigurations.push({ component_row: row.number,
        unmatched_rows: specs.filter(spec => !linked.has(spec.number)).map(spec => spec.number),
        reason: "部件信息及规格型号信息的注册证不完全一致或无规格型号行，只保留可核验部件金额" });
      candidates.push(candidate);
    } catch (error) {
      pending.push({ row: row.number, reason: error.message });
    }
  }
  const volumeSource = regional[key];
  const volume = worksheet(XLSX.read(volumeBytes), volumeSource.sheet);
  const volumeHeader = volume[2];
  assert.equal(volumeHeader.cells[volumeSource.priceColumn], "申报价格");
  assert.match(volumeHeader.cells[volumeSource.qtyColumn], /^协议采购量/);
  const pricesByCode = new Map(candidates.map(row => [row.source.sports_award.product_code, row]));
  const protocolReconciliation = volume.slice(3).flatMap(({ number, cells }) => {
    const candidate = pricesByCode.get(cells[volumeSource.productColumn]);
    return candidate && Number(cells[volumeSource.priceColumn]) === Number(candidate.amount) ? [] : [{
      row: number, product_code: cells[volumeSource.productColumn], declared_amount: cells[volumeSource.priceColumn],
      agreement_quantity: cells[volumeSource.qtyColumn], public_component_amount: candidate?.amount ?? null,
      reason: candidate ? "协议表申报口径和部件金额不同，执行价按部件表" : "协议表编号无独立可核验部件价"
    }];
  });
  return { candidates, audit: { rows: body.length, specification_rows: specRows.length - header.number,
    excluded_eye: outOfScope, pending, unmatched_configurations: unmatchedConfigurations,
    protocol_rows: volume.length - 3, protocol_reconciliation: protocolReconciliation } };
}

async function preflight(persist) {
  await mkdir(evidence, { recursive: true });
  const originals = Object.fromEntries(await Promise.all(Object.entries(files).map(async ([kind, file]) => {
    const bytes = await readFile(directory + file);
    assert.equal(sha256(bytes), sportsSources[kind].digest, file);
    return [kind, bytes];
  })));
  for (const value of Object.values(regional)) {
    assert.equal(sha256(await readFile(directory + value.result)), value.resultHash);
    assert.equal(sha256(await readFile(directory + value.volume)), value.volumeHash);
  }
  const wordPaths = [files.award, files.supply, ...Object.values(regional).map(row => row.result)].map(file => directory + file);
  const word = JSON.parse(execFileSync("python3", ["scripts/acceptance/issue15-docx.py", ...wordPaths], { encoding: "utf8" }));
  const award = word[wordPaths[0]];
  for (const path of wordPaths.slice(2)) assert.deepEqual(word[path], award, path + "逐格对应联采办正式结果");
  const batches = { award: confirmNationalRows(award, "award"), supply: confirmNationalRows(word[wordPaths[1]], "supply") };
  for (const key of Object.keys(regional)) {
    batches[key] = confirmRegionalRows(originals[key], await readFile(directory + regional[key].volume), key);
  }
  const audited = await json("samples/sports-jiangsu-2025-reviewed.json");
  const pdfHeader = { number: 0, cells: ["序号", "产品类别", "产品名称", "注册证编号", "型号", "申报企业", "医疗器械注册人", "中选价格（元）"] };
  batches.jiangsu = { candidates: audited.map(row => readJiangsuSportsRow(pdfHeader, row, row.page)),
    audit: { rows: audited.length, pending: [], source_verification: "逐页目视核验扫描件" } };

  function compared(left, right, key, facts) {
    const rightRows = Map.groupBy(right, key);
    return left.map(a => {
      const matching = rightRows.get(key(a)) ?? [];
      return { source: a.source.price_cell, matching: matching.map(b => ({ cell: b.source.price_cell,
        exact_fields: JSON.stringify(facts(a)) === JSON.stringify(facts(b)) })) };
    });
  }
  const sourceKey = row => row.source.sports_award.product_code;
  const regionalComparison = compared(batches.shenzhen.candidates, batches.qinghai.candidates, sourceKey, row => {
    const { configurations, effective_to, source_version, coverage, ...facts } = row.source.sports_award;
    return [row.applicant, row.product_system, facts, configurations.map(({ row_number, ...config }) => config)];
  });
  const nationalComparison = compared(batches.award.candidates, batches.supply.candidates, row => {
    const info = row.source.sports_award;
    return JSON.stringify([row.applicant, info.registrant, info.bidding_group, info.category_number]);
  }, row => [row.product_system, row.source.sports_award.unit, row.amount]);
  const audits = Object.fromEntries(Object.entries(batches).map(([kind, batch]) => [kind, {
    ...batch.audit, sha256: sportsSources[kind].digest, candidates: batch.candidates.length
  }]));
  const candidates = Object.values(batches).flatMap(batch => batch.candidates);
  assert.equal(new Set(candidates.map(row => row.price_id)).size, candidates.length);
  await save("sports-audit.json", { sources: audits, regional_comparison: regionalComparison,
    national_comparison: nationalComparison, regional_results_match_national_cells: true });
  await save("sports-price-candidates.json", candidates.map(summarize));
  console.log(Object.fromEntries(Object.entries(audits).map(([kind, audit]) => [kind, {
    rows: audit.rows, candidates: audit.candidates, pending: audit.pending.length,
    excluded_eye: audit.excluded_eye?.length ?? 0, duplicates: audit.duplicates?.length ?? 0
  }])));
  if (persist) {
    assert.equal(process.env.ORTH_WORKER_DATABASE_URL, "postgresql://orth15_worker@127.0.0.1:45710/orth15");
    assert.equal(process.env.ORTH_DATA_DIR, resolve(".orth-data/attachments"));
    for (const [kind, batch] of Object.entries(batches)) {
      await stageAwardBatch(batch.candidates, originals[kind], "ORTH_WORKER_DATABASE_URL", sportsPriceParserVersion);
      console.log(kind, "已导入", batch.candidates.length);
    }
  }
}

const authorization = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
async function request(url, status = 200, method = "GET") {
  const headers = { ...(url.startsWith(governance) && { authorization }),
    ...(method === "POST" && { "content-type": "application/json" }) };
  const response = await fetch(url, { method, headers, ...(method === "POST" && { body: "{}" }) });
  assert.equal(response.status, status, url + (response.status === status ? "" : " " + await response.text()));
  return status === 200 ? response.json() : null;
}

async function publish() {
  const candidates = await json(rowsPath);
  const statuses = new Map((await request(governance + "candidates")).map(row => [row.price_id, row.status]));
  let cursor = 0;
  await Promise.all(Array.from({ length: 5 }, async () => {
    while (cursor < candidates.length) {
      const { price_id } = candidates[cursor++];
      const status = statuses.get(price_id);
      assert.ok(status, price_id);
      const url = governance + "candidates/" + price_id;
      if (status === "待复核") await request(url + "/review", 204, "POST");
      if (status !== "已发布") await request(url + "/publish", 204, "POST");
    }
  }));
  console.log("已发布", candidates.length);
}

async function verify() {
  const expected = new Map((await json(rowsPath)).map(row => [row.price_id, row]));
  const query = new URLSearchParams({ round_id: sportsRound });
  const coverage = {};
  let pages = 0;
  let returned = 0;
  do {
    const { prices, next_cursor } = await request(app + "/api/v1/prices?" + query);
    for (const price of prices) {
      const candidate = expected.get(price.price_id);
      assert.ok(candidate, price.price_id);
      const original = candidate.source.sports_award;
      assert.deepEqual([price.amount, price.region, price.effective_from, price.effective_to, price.unit, price.pack_quantity],
        [candidate.amount, candidate.region, candidate.effective_from, original.effective_to, original.unit, original.pack_quantity]);
      assert.doesNotMatch(price.product_system, /人工晶体|粘弹剂/);
      expected.delete(price.price_id);
      coverage[price.region] = (coverage[price.region] ?? 0) + 1;
      returned++;
    }
    pages++;
    if (next_cursor) query.set("after", next_cursor);
    else query.delete("after");
  } while (query.has("after"));
  assert.equal(expected.size, 0);
  assert.deepEqual((await request(app + "/api/v1/prices?round_id=" + sportsRenewal)).prices, []);
  await save("sports-published.json", { rows: returned, pages, coverage });
  console.log({ rows: returned, pages, coverage });
}

switch (process.argv[2]) {
  case "fetch": await fetchOriginals(); break;
  case "preflight": await preflight(false); break;
  case "stage": await preflight(true); break;
  case "publish": await publish(); break;
  case "verify": await verify(); break;
  default: throw new Error("Use fetch, preflight, stage, publish, or verify");
}
