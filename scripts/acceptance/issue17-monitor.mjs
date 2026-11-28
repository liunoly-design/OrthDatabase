import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { Pool } from "pg";
import { sha256 } from "../../src/attachments.ts";
import { runMonitor } from "../../dist/worker/collection-monitor.js";
import { monitoredSource } from "../../dist/worker/monitor-source.js";
import { requireDemoServices } from "./isolated-services.mjs";
import { topicReplay, verifyTopicReplay } from "./topic-replay.mjs";

const replay = topicReplay(12);
assert.ok(replay.release);
verifyTopicReplay(replay);
await requireDemoServices(true);
const authorization = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");

async function request(path, status, body, origin = process.env.ORTH_GOVERNANCE_API_URL) {
  const result = await fetch(origin + path, {
    headers: { authorization, ...(body && { "content-type": "application/json" }) },
    ...(body && { method: "POST", body: JSON.stringify(body) })
  });
  assert.equal(result.status, status, path + " " + (result.status !== status ? await result.text() : ""));
  return result;
}

const notice = await readFile(replay.originals + "/extension-hunan.html");
const xls = await readFile(replay.originals + "/extension-hunan.xls");
assert.equal(sha256(notice), "e7e1d9647948caaa841563fffca28f15cab9a80f0b203088d06aa16ff10c14d1");
assert.equal(sha256(xls), "b6af63a9ad50d50b05025319225a000065c1b2ffc05505d49fa9e361a87bd7f5");
const worker = new Pool({ connectionString: replay.database("worker") });
const ops = replay.ops + "/ops/";
const share = replay.app + "/api/v1/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc";
const publicBefore = await fetch(share).then(response => response.json());
assert.equal(publicBefore.amount, "5896.00");

async function replayMonitor(fail = false) {
  const path = "monitor/sources/" + monitoredSource.source_id + "/rerun";
  const queued = await (await request(path, 202, {}, ops)).json();
  const result = await runMonitor({
    pool: worker, dataDir: process.env.ORTH_DATA_DIR, due: false,
    readDocument: async url => {
      if (url === monitoredSource.notice_url) return notice;
      assert.equal(url, monitoredSource.attachment_url);
      if (fail) throw new Error("隔离验收：有意模拟附件不可用");
      return xls;
    }
  });
  assert.equal(result.run_id, queued.run_id);
  assert.equal(result.status, fail ? "failed" : "succeeded");
  return result;
}

let first, repeat, failure;
try {
  first = await replayMonitor();
  repeat = await replayMonitor();
  failure = await replayMonitor(true);
} finally {
  await worker.end();
}
assert.equal(repeat.outcome, "unchanged");
assert.equal(repeat.version_id, first.version_id);
assert.deepEqual(await fetch(share).then(response => response.json()), publicBefore);
const failureDetail = await (await request("monitor/runs/" + failure.run_id, 200)).json();
assert.equal(failureDetail.status, "failed");
assert.equal(failureDetail.version_id, null);
assert.equal(await (await request("monitor/runs/" + failure.run_id + "/notice", 200, undefined, ops))
  .arrayBuffer().then(bytes => sha256(Buffer.from(bytes))), sha256(notice));

const version = "monitor/versions/" + first.version_id;
const report = await (await request(version + "/reconciliation", 200, undefined, ops)).json();
assert.deepEqual(report.counts, {
  source_rows: 188, candidate_rows: 167, duplicate_rows: 0, archive_only_rows: 21, anomaly_rows: 0
});
assert.equal(await (await request(version + "/attachment", 200, undefined, ops))
  .arrayBuffer().then(bytes => sha256(Buffer.from(bytes))), sha256(xls));

const checks = [
  ["43", "GH-HD2024-1", "found", monitoredSource.notice_url, monitoredSource.notice_title, "湖南正式 XLS 167 个有价行，3 项资格差异待复核。",
    { title: monitoredSource.attachment_title, url: monitoredSource.attachment_url, locator: "Sheet1 · G5", sha256: sha256(xls) }, repeat.run_id],
  ["13", "national-joint-2021", "found", "https://ylbzj.hebei.gov.cn/content/2047", "河北人工关节中选供应清单",
    "已核官方执行公告与人工关节工作表，具体系统套价见已发布投影。",
    { title: "河北正式供应清单", url: "https://ylbzj.hebei.gov.cn/cms/upload/9274f303-3e50-4c22-be4a-c55d89c17119.xlsx",
      locator: "人工关节工作表 · G3:G723", sha256: sha256(await readFile(replay.originals + "/first-hebei.xlsx")) }],
  ["43", "national-joint-2021", "found", "https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202204/t20220424_22745060.html",
    "湖南人工关节首轮执行", "已核附件 1 序号 1–115 与执行起日，名单无逐项金额。"],
  ["63", "national-joint-2021", "found", "https://ybj.qinghai.gov.cn/2022-04/12/c_1211635695.htm",
    "青海人工关节首轮执行", "已核附件 1 序号 1–115 与执行起日，名单无逐项金额。"],
  ["35", "GH-HD2024-1", "found", "https://ybj.fujian.gov.cn/zfxxgkzl/fdzdgknr/qtyzdgkzfxx/202409/t20240918_6523431.htm", "福建人工关节接续执行",
    "资格表已核验。公开范围为国家表联证的福建地方样例。",
    { title: "福建资格表", url: "https://ybj.fujian.gov.cn/zfxxgkzl/fdzdgknr/qtyzdgkzfxx/202409/P020240918628974592265.pdf",
      locator: "第 1 至 13 页", sha256: sha256(await readFile(replay.originals + "/extension-fujian.pdf")) }],
  ["65", "GH-HD2024-1", "needs_follow_up", "https://ylbzj.xinjiang.gov.cn/ylbzj/yphczc/202410/31acfcf497de4910afcec8bf895387e9.shtml",
    "新疆人工关节接续执行", "有价附件用于地区对照，独立执行价未核发。"],
  ["50", "GH-HD2024-1", "needs_follow_up", "https://ylbzj.cq.gov.cn/zwgk_535/gstz/202411/t20241125_13830709_wap.html",
    "重庆人工关节接续执行", "备注列标注序号 23、62、166 取消资格，全国和湖南资格变更依据待核。"],
  ["11", "national-spine-2022", "found", "https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202304/t20230424_3065588.html",
    "北京脊柱组套与部件正式清单", "已核组套 H/I 和部件 M 的原表字段及执行起日。"],
  ["22", "national-spine-2022", "access_restricted", "https://www.ggzyzx.jl.gov.cn/jyxx/yxcg/hc/202609/t20260903_3667875.html",
    "吉林骨科脊柱产品清单更新", "公开通知可核，逐项清单须地方平台权限。"],
  ["63", "trauma-henan-alliance-2021", "found", "https://ybj.qinghai.gov.cn/2022-03/23/c_1211618646.htm",
    "青海创伤首轮执行", "已核首轮 8 个普通接骨螺钉及中空螺钉样例，详情保留原表位置。"],
  ["13", "trauma-henan-alliance-2021", "found", "https://ylbzj.hebei.gov.cn/content/1699",
    "河北创伤首轮执行", "8 个首轮样例同时核对省级公告及承德市正式工作簿。"],
  ["63", "trauma-interprovincial-renewal-2024", "found", "https://ybj.qinghai.gov.cn/2024-05/30/c_1130154523.htm",
    "青海创伤接续部件清单", "已核部分同部件和注册证关联行，其余待复核。"],
  ["32", "national-sports-2023", "needs_follow_up", "https://ybj.jiangsu.gov.cn/art/2025/1/20/art_73935_11478375.html",
    "江苏运动医学原轮次增补", "江苏增补 9 项已核，苏州市公开引用之外的市级独立执行或医院价格仍待查。"],
  ["44", "national-sports-2023", "needs_follow_up", "https://hsa.sz.gov.cn/gkmlpt/content/11/11388/post_11388193.html?jump=true",
    "深圳运动医学供货清单", "仅核验深圳市子范围。广东省其余地区仍待查。"]
];

for (const [province, round, outcome, url, title, summary, evidence, run] of checks) {
  const path = "survey/tasks/" + province + "/" + round;
  const previous = await (await request(path, 200)).json();
  if (previous.latest_check?.source_url === url) continue;
  await request(path + "/checks", 201, {
    checked_at: new Date().toISOString(), outcome, source_url: url, source_title: title, summary,
    evidence: [evidence ?? { title, url, locator: "公开公告正文" }], ...(run && { monitor_run_id: run })
  });
}
const suzhou = JSON.parse(await readFile("samples/suzhou-sports-city-lead.json", "utf8"));
const jiangsu = "survey/tasks/" + suzhou.province_code + "/" + suzhou.round_id;
const { latest_check, leads } = await (await request(jiangsu, 200)).json();
if (!leads.some(lead => lead.evidence.url === suzhou.lead.evidence.url)) {
  await request(jiangsu + "/leads", 201, { ...suzhou.lead, check_id: latest_check.check_id });
}

const ledger = await (await request("survey/tasks", 200)).json();
assert.equal(ledger.length, 272);
for (const [province, round, outcome] of checks) {
  const item = ledger.find(entry => entry.province_code === province && entry.round_id === round);
  assert.equal(item.status, outcome === "found" ? "verified" : "gap");
}
const expectedScope = ledger.find(item => item.province_code === "43" && item.round_id === "GH-HD2024-1");
assert.equal(expectedScope.latest_check.monitor_version_id, first.version_id);
await writeFile(".orth-data/evidence/monitor-survey.json", JSON.stringify({ first, repeat, failure, failureDetail, report, ledger }, null, 2));
