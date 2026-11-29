// Use the existing price parsers and candidate lifecycle after task-14 evidence intake.
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { read, utils } from "xlsx";
import { sha256 } from "../src/attachments.ts";
import { stageAwardBatchFile } from "../src/collect-price.ts";
import { attachmentRoot, connect } from "../src/database.ts";
import { parserVersion } from "../src/governance-input.ts";
import { awardTableBytes, extractCandidate, extractHtmlAwardCandidates, htmlResultsParserVersion,
  parseImportManifest, preflightSpineAward } from "../src/price-import.ts";
import { readRegionalSportsRow, sportsPriceParserVersion, sportsSources, sportsSpecSheet } from "../src/sports-award.ts";
import { spineAwardParserVersion } from "../src/spine-award.ts";
import { readStreamManifest } from "../src/stream-intake-input.ts";
import { importStreamIntake } from "../src/stream-intake-worker.ts";
import { readTraumaRenewalRow, traumaAwardParserVersion } from "../src/trauma-award.ts";

const workerDatabase = "ORTH_WORKER_DATABASE_URL";
const json = (path) => readFile(path, "utf8").then(JSON.parse);
const sample = (file) => json(new URL("../samples/" + file, import.meta.url));
const cancelledJointSerials = new Set([23, 62, 166]);
const jointCancellation = {
  kind: "award_cancellation", date: "2024-07-23", serials: [...cancelledJointSerials],
  url: "https://ylbzj.nmg.gov.cn/yycgw/ycw_tzgg/ycw_hc/202407/P020240726419484847586.pdf",
  sha256: "c277ec40192c01154cf2a3897f99f16424f3b512af7fd13ff34ed56cbb893d59",
  reason: "取消南京飞渡三条产品系统类别资格，保留正式结果原格"
};
const spineCancellation = {
  kind: "award_cancellation", date: "2026-07-29",
  url: "https://hc.tjmpc.cn:10128/public/show14543.html",
  attachment: "https://hc.tjmpc.cn:10128/upload/202607/29/202607291840389072.docxn",
  sha256: "beb779346b8638696eab98ceaf01f0be053bd343bf3862c94a3e93bfb6dbdf0a",
  applicant: "四川阿尔泰医疗器械有限公司",
  systems: ["胸腰椎后路开放钉棒固定融合系统", "胸腰椎后路微创钉棒固定融合系统", "椎体后凸成形系统", "椎体成形系统"],
  reason: "联采办 2026-07-29 公告取消四川阿尔泰所列系统中选资格，保留正式结果原格"
};
const sportCancellationRegistration = "国械注进20163132525";

async function retainFile(path, bytes) {
  try {
    await writeFile(path, bytes, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST" || !(await readFile(path)).equals(Buffer.from(bytes))) throw error;
  }
}

function worksheetRows(sheet) {
  const range = utils.decode_range(sheet["!ref"]);
  return Array.from({ length: range.e.r + 1 }, (_, row) => ({
    number: row + 1,
    cells: Array.from({ length: range.e.c + 1 }, (_, c) => {
      const value = sheet[utils.encode_cell({ r: row, c })];
      return value?.w ?? String(value?.v ?? "");
    })
  }));
}

async function hunan(document) {
  const input = await sample("hunan-joint-results.json");
  if (sha256(document) !== input.sha256) throw new Error("湖南原表 SHA-256 不符");
  const sheet = read(document, { sheets: input.sheet_name }).Sheets[input.sheet_name];
  const rows = worksheetRows(sheet);
  const labels = rows[2].cells.slice();
  labels[6] += rows[3].cells[6];
  const candidates = [];
  const excluded = [];
  const records = [];
  for (const row of rows.slice(4)) {
    const { number, cells } = row;
    if (!cells.some(cell => cell.trim())) continue;
    const serial = sheet[`A${number}`]?.v;
    let issue;
    if (!Number.isInteger(serial)) {
      issue = "附注或注册人续行，须随主行核对";
    } else if (cancelledJointSerials.has(serial)) {
      issue = "联采办 2024-07-23 公告取消南京飞渡中选资格，保留历史原格，请复核湖南执行记录";
    } else {
      candidates.push(extractCandidate(parseImportManifest({ ...input, row_number: number }), document));
    }
    const position = { sheet: input.sheet_name, row: number, ...(Number.isInteger(serial) && { cell: "G" + number }) };
    if (issue) excluded.push({ ...position, reason: issue });
    records.push({ position, fields: labels.map((label, index) => [label, cells[index]]),
      ...(Number.isInteger(serial) && { key: "joint-award:" + serial }), ...(issue && { issue }) });
  }
  if (candidates.length !== 164 || records.filter(record => record.key).length !== 167) {
    throw new Error("湖南执行原表与已核定的中选及撤销条数不一致");
  }
  return { input, candidates, excluded, records, attachment: document, parser: parserVersion, round: "GH-HD2024-1",
    version: "2024-09-19", effectiveOn: input.effective_from, region: input.region, event: "local_execution",
    changeEvidence: jointCancellation };
}

function priceRecord({ source, original_rows: [header, row] }) {
  return {
    position: { sheet: source.sheet_name, cell: source.price_cell, row: source.row_number },
    fields: header.cells.map((label, index) => [label.trim() || utils.encode_col(index), row.cells[index] ?? ""])
  };
}

async function joint(document) {
  const input = await sample("national-joint-extension.json");
  const manifest = parseImportManifest(input);
  const attachment = awardTableBytes(manifest.source, document);
  const results = extractHtmlAwardCandidates(manifest, attachment);
  const records = [], candidates = [], excluded = [];
  for (const candidate of results) {
    const serial = Number(candidate.original_rows.at(-1).cells[0]);
    const record = { ...priceRecord(candidate), key: "joint-award:" + serial };
    if (cancelledJointSerials.has(serial)) {
      record.issue = jointCancellation.reason;
      excluded.push({ ...record.position, reason: record.issue });
    } else {
      candidates.push(candidate);
    }
    records.push(record);
  }
  if (records.length !== 167 || excluded.length !== 3) throw new Error("国家接续正式原表与已核定条数不同");
  return { input, attachment, candidates, excluded, records, parser: htmlResultsParserVersion, round: "GH-HD2024-1",
    version: "2024-05-24", effectiveOn: null, region: "全国", event: "award_result", changeEvidence: jointCancellation };
}

async function spine(document) {
  const input = await sample("spine-national-award.json");
  const checked = preflightSpineAward(parseImportManifest(input), document);
  if (checked.candidates.length !== 520 || checked.excluded.length) throw new Error("国家脊柱正式金额条数与核定结果不同");
  const records = [], candidates = [], excluded = [];
  for (const candidate of checked.candidates) {
    const record = priceRecord(candidate);
    if (candidate.applicant === spineCancellation.applicant && spineCancellation.systems.includes(candidate.product_system)) {
      record.issue = spineCancellation.reason;
      excluded.push({ ...record.position, reason: record.issue });
    } else {
      candidates.push(candidate);
    }
    records.push(record);
  }
  if (excluded.length !== spineCancellation.systems.length) throw new Error("脊柱撤销原件与国家结果需再次核对");
  return { input, attachment: checked.attachment, candidates, excluded, records, parser: spineAwardParserVersion, round: "GH-HD2022-1",
    version: "2022-09-30", effectiveOn: null, region: "全国", event: "award_result", changeEvidence: spineCancellation };
}

async function stageAwards(kind, original, output) {
  if ((await stat(original)).size > 8 * 1024 * 1024) throw new Error("正式结果原件大小超出 8 MiB");
  const document = await readFile(original);
  const batch = await awardReaders[kind](document);
  await mkdir(output, { recursive: true });
  const originalName = kind === "hunan" ? "original.xls" : "award-table.html";
  const batchSource = join(output, originalName);
  await retainFile(batchSource, batch.attachment);
  if (!batch.attachment.equals(document)) {
    await retainFile(join(output, "original-notice.html"), document);
  }
  const recordsName = "awards.ndjson";
  const stream = batch.records.map(row => JSON.stringify(row) + "\n").join("");
  await retainFile(join(output, recordsName), stream);
  const manifestPath = join(output, "awards.json");
  await retainFile(manifestPath, JSON.stringify({
    format: "orth-stream-intake/1",
    source: { name: originalName, sha256: batch.input.sha256, publisher: batch.input.publisher, version: batch.version,
      url: batch.input.attachment_url, notice: batch.input.notice_url },
    parserVersion: "national-orthopedic/1+" + batch.parser,
    shard: { id: "award-results", first: 1, last: batch.records.length },
    records: { name: recordsName, sha256: sha256(stream) },
    nationalProcurement: { round: batch.round, region: batch.region, effectiveOn: batch.effectiveOn,
      event: batch.event, rowRole: "award_result", changeEvidence: batch.changeEvidence }
  }) + "\n");
  const pool = connect(workerDatabase);
  let streamReceipt;
  try {
    streamReceipt = await importStreamIntake(pool, attachmentRoot(), manifestPath, output);
  } finally {
    await pool.end();
  }
  if (streamReceipt.state !== "complete" || streamReceipt.imported !== batch.candidates.length ||
      streamReceipt.missing !== batch.excluded.length || streamReceipt.duplicate || streamReceipt.conflict) {
    throw new Error("正式中选候选与流式暂存结果未对账");
  }
  const receipts = await stageAwardBatchFile(batch.candidates, batchSource, workerDatabase, batch.parser);
  return { stream: streamReceipt, excluded: batch.excluded, receipts };
}

async function checkStaged(directory, candidates) {
  const manifests = (await readdir(directory)).filter(name => /^sheet-\d+-row-\d+\.json$/.test(name)).sort();
  const batches = await Promise.all(manifests.map(name => readStreamManifest(join(directory, name))));
  const expected = candidates.map(({ source }) => ({ sheet: source.sheet_name, row: source.row_number,
    cell: source.price_cell, sha: source.sha256 }));
  const wanted = new Set(expected.map(({ sheet, row, cell }) => JSON.stringify([sheet, row, cell])));
  const pool = connect(workerDatabase);
  try {
    const { rows } = await pool.query(`
      SELECT DISTINCT wanted.sheet, wanted.row, wanted.cell
      FROM jsonb_to_recordset($1::jsonb) AS wanted(sheet text, row int, cell text, sha text)
      JOIN orth_governance.stream_intake_status batch
        ON batch.id = ANY($2::text[]) AND batch.state = 'complete' AND batch.source->>'sha256' = wanted.sha
      JOIN orth_governance.stream_intake_row source ON source.batch_id = batch.id AND source.disposition = 'imported'
      WHERE source.position = jsonb_build_object('sheet', wanted.sheet, 'row', wanted.row, 'cell', wanted.cell)
    `, [JSON.stringify(expected), batches.map(batch => batch.id)]);
    for (const { sheet, row, cell } of rows) wanted.delete(JSON.stringify([sheet, row, cell]));
    if (wanted.size) throw new Error("下列原格尚无完整的流式入库证据：" + Array.from(wanted).join("、"));
  } finally {
    await pool.end();
  }
}

async function trauma(path, locations) {
  const script = new URL("prepare-national-intake.py", import.meta.url);
  const { stdout } = await promisify(execFile)("python3", [fileURLToPath(script), "--trauma-price-rows", path, ...locations],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  const lines = JSON.parse(stdout);
  return locations.map(position => {
    const { row, product, header } = lines[position];
    if (!product) throw new Error("缺少唯一正式中选产品表行：" + position);
    return readTraumaRenewalRow(row, product, position.split("!")[0], header);
  });
}

async function sports(path, locations) {
  if ((await stat(path)).size > 8 * 1024 * 1024) throw new Error("运动医学供应原件大小超出 8 MiB");
  const document = await readFile(path);
  if (sha256(document) !== sportsSources.qinghai.digest) throw new Error("青海运动医学原表 SHA-256 不符");
  const book = read(document);
  const [header, ...products] = worksheetRows(book.Sheets["部件信息"]);
  const [specHeader, ...specifications] = worksheetRows(book.Sheets[sportsSpecSheet]);
  if (specHeader.cells[1] !== "部件编号" || specHeader.cells[4] !== "国家医保编码（27位）" ||
      specHeader.cells[15] !== "注册证号") throw new Error("无法确认运动医学原表品规列");
  const groups = Map.groupBy(products, row => row.cells[4]);
  const byPart = Map.groupBy(specifications, row => row.cells[1]);
  return locations.map(position => {
    const [sheet, number] = position.split("!");
    const row = products[Number(number) - 2];
    if (sheet !== "部件信息" || !row || groups.get(row.cells[4]).length !== 1) {
      throw new Error("部件表位置缺失或部件号重复：" + position);
    }
    if ([row.cells[10], row.cells[11]].includes(sportCancellationRegistration)) {
      throw new Error("联采办 2026-07-28 公告取消日本豪雅人工合成骨中选资格，保留供应历史原格：" + position);
    }
    return readRegionalSportsRow("qinghai", header, row, byPart.get(row.cells[4]) ?? []);
  });
}

async function stageSelected(kind, input, coordinates) {
  if (!coordinates.length || coordinates.length > 100 || new Set(coordinates).size !== coordinates.length ||
      coordinates.some(position => !/^[^!]+![1-9]\d{0,6}$/.test(position))) {
    throw new Error("须提供 1 至 100 个不重复的工作表!原行号");
  }
  const path = join(input, "original.xlsx");
  const candidates = await (kind === "trauma" ? trauma(path, coordinates) : sports(path, coordinates));
  await checkStaged(input, candidates);
  return { receipts: await stageAwardBatchFile(candidates, path, workerDatabase,
    kind === "trauma" ? traumaAwardParserVersion : sportsPriceParserVersion) };
}

const awardReaders = { hunan, joint, spine };
const [kind, path, ...args] = process.argv.slice(2);
if (!path || (!Object.hasOwn(awardReaders, kind) && !["trauma", "sports"].includes(kind))) {
  throw new Error("用法：hunan|joint|spine <原件> <隔离输出目录> 或 trauma|sports <已暂存的分片目录> <工作表!原行号>...");
}
if (Object.hasOwn(awardReaders, kind)) {
  if (args.length !== 1 || resolve(path) === join(resolve(args[0]), kind === "hunan" ? "original.xls" : "award-table.html")) {
    throw new Error("须提供独立输出目录");
  }
  console.log(JSON.stringify(await stageAwards(kind, resolve(path), resolve(args[0]))));
} else {
  console.log(JSON.stringify(await stageSelected(kind, resolve(path), args)));
}
