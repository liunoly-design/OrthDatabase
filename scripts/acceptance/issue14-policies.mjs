import assert from "node:assert/strict";
import { topicReplay } from "./topic-replay.mjs";
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { sha256 } from "../../src/attachments.ts";
import { traumaSources } from "../../src/trauma-award.ts";

const replay = topicReplay(14);
const legacy = "trauma-henan-alliance-2021";
const renewal = "LH-HD2023-12";
const next = "trauma-jjj-renewal-2026";
const hunanUrl = "https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202408/";
const hunanAward = hunanUrl + "33421657/files/77ca9e85d6094dbba86e03438a326d7e.doc";
const hunanVolume = hunanUrl + "33421657/files/ae1ec6d0de1848a48ee0e6a75751e4a6.doc";
const hubeiPdf = "https://hbyxjzcg.cn/upload/202407/17/202407170933265384.pdf";
const hentPdf = "https://ylbzj.hebei.gov.cn/cms/upload/751b3787-5afb-4671-ae70-48a2e81e0c50.pdf";
const reference = (name, url, file) => ({ name, url, public: true, file });
const sources = [
  ["qinghai.html", traumaSources.henan.noticeUrl, ".main", "青海省", legacy, "2022-03-23", "2022-04-01",
    traumaSources.henan.notice, [reference("中选后供应产品清单.xlsx", traumaSources.henan.url, "qinghai1.xlsx")]],
  ["hebei-execution.html", traumaSources.hebei.noticeUrl, ".news-con", "河北省", legacy, "2021-09-30", "2021-11-01",
    traumaSources.hebei.notice, [reference("中选后供应产品清单.xlsx", traumaSources.hebei.url, "chengde.xlsx"),
      reference("十二省骨科创伤联合带量采购文件.pdf", hentPdf, "henan-rules.pdf")]],
  ["qinghai-renewal.html", traumaSources.renewal.noticeUrl, ".main", "青海省", renewal, "2024-05-30", "2024-06-05",
    traumaSources.renewal.notice, [reference("创伤中选供应及协议量明细（官方大表）.xlsx", traumaSources.renewal.url)]],
  ["hubei.html", "https://hbyxjzcg.cn/work/show24920.html", ".entry", "湖北省", renewal, "2024-07-17", "2024-08-01",
    "湖北转发省际联盟骨科创伤类医用耗材中选结果执行通知", [reference("鄂药采联办〔2024〕10号.pdf", hubeiPdf, "hubei-notice.pdf")]],
  ["hunan.html", hunanUrl + "t20240805_33421657.html", "#zw", "湖南省", renewal, "2024-08-05", "2024-08-25",
    "关于做好省际联盟骨科创伤类医用耗材集中带量采购中选结果执行工作的通知", [
      reference("附件1 中选清单.doc", hunanAward), reference("附件2 约定采购量汇总表.doc", hunanVolume)]],
  ["beijing26.html", "https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202606/t20260611_4695864.html", ".TRS_UEDITOR", "北京市",
    next, "2026-06-11", null, "北京开展京津冀「3+N」创伤接续历史采购数据填报", []],
  ["sichuan26.html", "https://www.scyxzbcg.cn/detail.html?CatalogId=2&infoId=219743", ".contentCon", "四川省",
    next, "2026-11-09", null, "四川开展京津冀「3+N」创伤接续采购需求量填报", []],
  ["nmg26.html", "https://ylbzj.nmg.gov.cn/yycgw/ycw_tzgg/ycw_hc/202611/t20261109_2975444.html", "#pare",
    "内蒙古自治区", next, "2026-11-09", null, "内蒙古开展京津冀「3+N」创伤接续采购需求量填报", []]
];
const directory = replay.originals;
const output = replay.evidence;
const pinned = {
  "qinghai1.xlsx": traumaSources.henan.digest,
  "chengde.xlsx": traumaSources.hebei.digest,
  "qinghai-renewal2.xlsx": traumaSources.renewal.digest,
  "hubei-notice.pdf": "a5e5811df7c7caf69e1a99732e1903f29dbf8a68274cd012c46ef0d9b3a91524",
  "henan-rules.pdf": "583665a95e1e364a89ac732bedb14b4f49dded0ac9ba37bcd9962c692a934d3e",
  "hunan1.doc": "51908b959245f70a1b45c2a0af33ce39b24e3c9b9d422e9101592e3ad2c7af92",
  "hunan2.doc": "f513c74b9a7943d11567e16613530b9890c8efa1ccdf02e7bc9eea9c7c213a9f",
  "yantai.pdf": "2c2f0c5138ce6759d0aab92cf77b1a4324834fb06b3e513ee28f74e8680d6c37"
};
await mkdir(directory, { recursive: true });
await mkdir(output, { recursive: true });

async function fetchOriginals() {
  const official = sources.flatMap(([file, url, , , , , , , attachments]) =>
    [[file, url], ...attachments.filter(attachment => attachment.file).map(attachment => [attachment.file, attachment.url])]);
  official.push(
    ["qinghai-renewal2.xlsx", traumaSources.renewal.url],
    ["hunan1.doc", hunanAward],
    ["hunan2.doc", hunanVolume],
    ["yantai.pdf", "https://www.yantai.gov.cn/cms_files/jcms1/web1/site/attach/0/78d03848c2c348bd93848a5b14568da9.pdf"],
    ["chongqing.html", "https://ylbzj.cq.gov.cn/zwgk_535/gstz/202407/t20240723_13395212.html"]
  );
  const curl = promisify(execFile);
  for (const [file, url] of new Map(official)) {
    const path = directory + "/" + file;
    const existing = await stat(path).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
    if (existing?.size && (!pinned[file] || sha256(await readFile(path)) === pinned[file])) continue;
    await curl("curl", ["--fail", "--silent", "--show-error", "--location", "--retry", "2", "--max-time", "240",
      "--output", path + ".part", url]);
    if (pinned[file]) assert.equal(sha256(await readFile(path + ".part")), pinned[file], file);
    await rename(path + ".part", path);
  }
}

async function publishPolicies() {
  const ops = replay.ops;
  assert.equal(process.env.ORTH_OPERATIONS_ORIGIN, ops);
  const auth = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
  const endpoint = ops + "/ops/policies/data/versions";
  async function request(url, status, body) {
    const headers = { authorization: auth, ...(body && { "content-type": "application/json" }) };
    const res = await fetch(url, { headers, ...(body && { method: "POST", body: JSON.stringify(body) }) });
    assert.equal(res.status, status, url + (res.status === status ? "" : " " + await res.text()));
    return res.json();
  }
  const results = [];
  const summaries = {
    "qinghai.html": "青海自 2022 年 4 月 1 日执行河南等十二省轮次。可单独使用的螺钉含伴随服务费。",
    "hebei-execution.html": "河北自 2021 年 11 月 1 日全面执行河南等十二省轮次。承德医保局另公开供应清单。",
    "qinghai-renewal.html": "青海自 2024 年 6 月 5 日执行创伤接续采购。附件分列中选价、部件价、服务费和采购量。",
    "hubei.html": "原通知列明两个联盟共同项目 LH-HD2023-12，并确定湖北执行范围及日期。",
    "hunan.html": "湖南自 2024 年 8 月 25 日执行两年。公开附件分别列目录级中选价和约定采购量。",
    "beijing26.html": "北京组织医疗机构填报 2025 年历史采购单价和数量。",
    "sichuan26.html": "四川组织填报未来一年创伤耗材需求量，医疗机构填报至 2026 年 11 月 16 日 12 时。",
    "nmg26.html": "内蒙古组织填报未来一年创伤耗材需求量，填报至 2026 年 11 月 16 日 17 时。"
  };
  for (const [file, source_url, selector, region, round, published_date, execution_date, title, linked] of sources) {
    const bytes = await readFile(directory + "/" + file);
    const attachments = await Promise.all(linked.map(async ({ file, ...attachment }) => ({
      ...attachment, ...(file && { content: (await readFile(directory + "/" + file)).toString("base64") })
    })));
    const version_label = "官方归档 " + published_date;
    const { items } = await request(endpoint + "?q=" + encodeURIComponent(title), 200);
    const version = items.find(item => item.title === title && item.version_label === version_label && item.state !== "withdrawn") ??
      await request(endpoint, 201, { title, source_url, selector, region, round, published_date, execution_date,
        category: "骨科创伤", summary: summaries[file], version_label, original: { name: file, content: bytes.toString("base64") }, attachments });
    const path = endpoint + "/" + version.id;
    if (version.state !== "published") {
      const convert = await request(path + "/convert", 200, { selector });
      assert.equal(convert.state, "ready", convert.error);
      await request(path + "/publish", 200, { attempt: convert.attempt, confirmed: true, note: "已核对官方原文和适用轮次。" });
    }
    results.push({ title, policy_id: version.policy_id, version_id: version.id, source_url, sha256: sha256(bytes), round });
  }
  await writeFile(output + "/trauma-policies.json", JSON.stringify(results, null, 2));
  console.log("政策已发布", results.length);
}

switch (process.argv[2]) {
  case "fetch": await fetchOriginals(); break;
  case "publish": await publishPolicies(); break;
  default: throw new Error("Use fetch or publish");
}
