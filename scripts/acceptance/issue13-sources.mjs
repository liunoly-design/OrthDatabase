import assert from "node:assert/strict";
import { topicReplay } from "./topic-replay.mjs";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { read, utils } from "xlsx";
import { sha256 } from "../../src/attachments.ts";

const replay = topicReplay(13);
const folder = replay.originals + "/";
const evidence = replay.evidence + "/";
const files = [
  ["tianjin-14397.html", "https://hc.tjmpc.cn:10128/public/show14397.html", "采购公告"],
  ["tianjin-rules.pdf", "https://hc.tjmpc.cn:10128/upload/202209/07/202209072042181898.pdf", "采购文件第 56–58 页与附件 4"],
  ["tianjin-14402.html", "https://hc.tjmpc.cn:10128/public/show14402.html", "拟中选表，仅留档"],
  ["tianjin-14403.html", "https://hc.tjmpc.cn:10128/public/show14403.html", "正式中选表 F2:F521"],
  ["tianjin-14411.html", "https://hc.tjmpc.cn:10128/public/show14411.html", "三方协议签订安排"],
  ["beijing-prepare.html", "https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202304/t20230417_3056934.html", "执行准备及后续调价提示"],
  ["beijing-prepare.xlsx", "https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202304/P020240126636693594203.xlsx", "执行准备附件，版本与最终采购口径待校核"],
  ["beijing-policy.html", "https://ybj.beijing.gov.cn/tzgg2022/202304/t20230424_3065587.html", "正式落地政策"],
  ["beijing-award.doc", "https://ybj.beijing.gov.cn/tzgg2022/202304/P020230424534350727803.doc", "北京市落地政策附件 1，国家结果转列"],
  ["beijing-execution.html", "https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202304/t20230424_3065588.html", "组套采购模块及正式附件"],
  ["beijing-systems.xlsx", "https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202304/P020230424534360026651.xlsx", "中选组套 H/I"],
  ["beijing-components.xlsx", "https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202304/P020230424534360166668.xlsx", "当前中选部件 M"],
  ["tibet-execution.html", "https://ggfw.ylbzj.xizang.gov.cn/webPortal/detail.html?CatalogId=2&infoId=318523", "西藏落地政策"],
  ["tibet-award.xlsx", "https://ggfw.ylbzj.xizang.gov.cn/group24/M00/03/85/rBoV72RbUpOAALiJAACEZA6lpfI71.xlsx", "西藏附件 1 国家结果转列"],
  ["tibet-non-award-systems.xlsx", "https://ggfw.ylbzj.xizang.gov.cn/group24/M00/03/85/rBoV72RbUyqAbwJ7AAAtcdcEcaw11.xlsx", "非中选系统高线"],
  ["tibet-non-award-components.xlsx", "https://ggfw.ylbzj.xizang.gov.cn/group24/M00/03/85/rBoV72RbU0qAdDn5AAAvevuWvng15.xlsx", "非中选部件高线"],
  ["beijing-renewal.html", "https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202509/t20250929_4214139.html", "原轮次年度续签"],
  ["inner-mongolia-transition.html", "https://ylbzj.nmg.gov.cn/yycgw/ycw_tzgg/ycw_hc/202606/t20260625_2920606.html", "原轮次过渡期采购"],
  ["jilin-update.html", "https://www.ggzyzx.jl.gov.cn/jyxx/yxcg/hc/202609/t20260903_3667875.html", "原轮次平台清单更新，明细受限"],
  ["tianjin-14522.html", "https://hc.tjmpc.cn:10128/public/show14522.html", "接续产品信息维护"],
  ["tianjin-14566.html", "https://hc.tjmpc.cn:10128/public/show14566.html", "接续产品及企业间关系确认"],
  ["tianjin-14567.html", "https://hc.tjmpc.cn:10128/public/show14567.html", "接续产品信息公示，企业凭证查看"],
  ["tianjin-public-index.html", "https://hc.tjmpc.cn:10128/public/0-1.html", "公开最新消息索引"],
  ["tianjin-publish-index.html", "https://hc.tjmpc.cn:10128/publish/0-1.html", "公开通知公告索引"]
];
await mkdir(folder, { recursive: true });
await mkdir(evidence, { recursive: true });
if (process.argv.includes("--fetch")) {
  for (const [file, url] of files) execFileSync("curl", ["-fsSL", "--max-time", "90", url, "-o", folder + file]);
}
const ledger = [];
const contents = new Map();
for (const [file, url, role] of files) {
  const bytes = await readFile(folder + file);
  ledger.push({ file, url, role, bytes: bytes.length, sha256: sha256(bytes) });
  if (file !== "beijing-prepare.xlsx") contents.set(file, bytes);
}
const rows = (sheet, start = 1) => utils.sheet_to_json(sheet, { header: 1, blankrows: true })
  .slice(start).map((cells, index) => ({ row: start + index + 1, cells }));
function table(file) {
  const matching = contents.get(file).toString("utf8").match(/<table\b[^>]*>[\s\S]*?<\/table\s*>/gi)
    .filter(content => content.includes("竞价单元") && content.includes("中选价格"));
  assert.equal(matching.length, 1);
  const raw = matching[0];
  const parsed = read(raw, { type: "string", cellHTML: false });
  return { parsed: rows(parsed.Sheets[parsed.SheetNames[0]]), sha256: sha256(raw) };
}
function book(file, start) {
  const data = read(contents.get(file), { type: "buffer", cellHTML: false });
  return rows(data.Sheets[data.SheetNames[0]], start);
}
const national = table("tianjin-14403.html");
const provisional = table("tianjin-14402.html");
assert.deepEqual(national.parsed, provisional.parsed);
function compareMirror(sourceRows) {
  const numbered = [];
  const layouts = [];
  for (const row of sourceRows) {
    if (Number.isInteger(row.cells[0])) {
      numbered.push({ ...row, cells: [...row.cells] });
    } else if (row.cells[4]) {
      const owner = numbered.at(-1);
      layouts.push({ serial: owner.cells[0], continuationRow: row.row, registration: row.cells[4] });
      owner.cells[4] += "\n" + row.cells[4];
    }
  }
  assert.equal(numbered.length, national.parsed.length);
  const compact = value => typeof value === "string" ? value.replace(/\s+/g, "") : value;
  const differences = [];
  for (let i = 0; i < numbered.length; ++i) {
    const local = numbered[i];
    const central = national.parsed[i];
    for (let j = 0; j < 6; ++j) if (compact(local.cells[j]) !== compact(central.cells[j])) {
      differences.push({ serial: local.cells[0], national: [central.row, central.cells[j]],
        mirror: [local.row, local.cells[j]], column: "ABCDEF"[j] });
    }
  }
  assert.ok(differences.every(row => row.column === "E"), JSON.stringify(differences));
  return { numberedRows: numbered.length, continuedRegistrants: layouts, differences };
}
const tibet = compareMirror(book("tibet-award.xlsx", 3));
const converted = execFileSync("textutil", ["-convert", "html", "-stdout", folder + "beijing-award.doc"],
  { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
const doc = read(converted, { type: "string", cellHTML: false });
const beijingMirror = compareMirror(rows(doc.Sheets[doc.SheetNames[0]]));
const applicantGroups = [...Map.groupBy(national.parsed,
  ({ cells }) => JSON.stringify(cells.slice(1, 4)))].filter(([, matching]) => matching.length > 1);
const systems = book("beijing-systems.xlsx").filter(row => row.cells[0]);
const components = book("beijing-components.xlsx");
const awarded = components.filter(row => row.cells[28] === "招标范围内-投标-中标");
const noncurrent = components.filter(row => row.cells[28] === "非当前系统类别招标范围部件");
const outside = components.filter(row => row.cells[28] === "非招标范围部件");
assert.deepEqual([systems.length, awarded.length, noncurrent.length, outside.length], [757, 7302, 60, 1182]);
assert.equal(new Set(systems.map(row => row.cells[0])).size, systems.length);
const systemsByCode = new Map(systems.map(row => [row.cells[0], row]));
assert.ok(components.every(({ cells }) => systemsByCode.has(cells[1])));
assert.equal(new Set(awarded.map(({ cells }) => JSON.stringify([cells[1], cells[10]]))).size, awarded.length);
const componentGroups = Map.groupBy(awarded, row => row.cells[10]);
const repeated = [...componentGroups].filter(([, matching]) => matching.length > 1);
const differences = repeated.filter(([, matching]) => new Set(matching.map(({ cells }) =>
  JSON.stringify([cells[7], cells[11], cells[12], cells[23]]))).size > 1);
assert.equal(differences.length, 0, "同一中选部件重复行有金额、对象或包装差异");
const cement = awarded.filter(({ cells }) => cells[2] === "脊柱用骨水泥");
const cementDifferences = cement.flatMap(({ row, cells }) => {
  const system = systemsByCode.get(cells[1]);
  return system.cells[7] === cells[12] && system.cells[8] === cells[12] ? [] : [{
    system: cells[1], systemRow: system.row, componentRow: row, H: system.cells[7], I: system.cells[8], M: cells[12], X: cells[23]
  }];
});
const limits = ["tibet-non-award-systems.xlsx", "tibet-non-award-components.xlsx"].map(file => {
  const workbook = read(contents.get(file), { type: "buffer" });
  return { file, sheets: workbook.SheetNames.map(name => ({ name,
    range: workbook.Sheets[name]["!ref"], header: rows(workbook.Sheets[name], 0).slice(0, 4) })) };
});
await writeFile(evidence + "source-ledger.json", JSON.stringify({
  files: ledger, national: { rows: national.parsed.length, digest: national.sha256, provisionalDigest: provisional.sha256,
    provisionalDifferences: 0, repeatedApplicantGroup: applicantGroups,
    breakdown: Object.fromEntries([...Map.groupBy(national.parsed, ({ cells }) => cells[1])]
      .map(([category, records]) => [category, records.length])),
    withMissingComponents: national.parsed.filter(({ cells }) => typeof cells[5] === "string" && cells[5].includes("不含")).length },
  mirrors: { tibet, beijing: beijingMirror },
  beijing: { systems: systems.length, publishedComponentRows: awarded.length, distinctComponentIDs: componentGroups.size,
    repeatedComponentIDs: repeated.length, repeatedLocations: repeated.map(([id, group]) => [id, group.map(({ row, cells }) => [row, cells[1]])]),
    noncurrentPriceRows: noncurrent.map(row => row.row), outsideRows: outside.length, cementRows: cement.length,
    cementDifferences }, limits
}, null, 2));
