import assert from "node:assert/strict";
import { topicReplay } from "./topic-replay.mjs";
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { sha256 } from "../../src/attachments.ts";
import { sportsSources } from "../../src/sports-award.ts";
import { sportsRenewal, sportsRound } from "../../src/sports-procurement.ts";

const replay = topicReplay(15);
const directory = replay.originals + "/";
const endpoint = replay.ops + "/ops/policies/data/versions";
const platform = "https://hc.tjmpc.cn:10128/public/";
const sourceNotice = (id, file, selector, summary, attachments) => {
  const source = sportsSources[id];
  return { file, selector, summary, attachments, source_url: source.noticeUrl, title: source.notice,
    published_date: source.announced, execution_date: source.effective, region: source.region, round: sportsRound };
};
const attachment = (id, file) => ({ name: sportsSources[id].attachment + "." + sportsSources[id].format,
  url: sportsSources[id].url, file, public: true });
const link = (name, url) => ({ name, url, public: true });
const renewalNotice = (number, title, date, summary) => ({ file: "national-" + number + ".html", title,
  selector: ".detailAllcontainer", published_date: date, source_url: platform + "show" + number + ".html",
  region: "全国", round: sportsRenewal, summary });
const jilinNotice = (file, url, date, version) => ({ file,
  title: "关于执行国家组织人工晶体及运动医学类医用耗材集中带量采购相关产品清单（" + version + "版）的通知",
  selector: "#detailCnt", published_date: date, execution_date: date, source_url: url,
  region: "吉林省", round: sportsRound, summary: "吉林招采管理系统提供该供应清单版本。公开通知确认版本与执行日。" });
const beijingNotice = (file, url, date, title, selector, summary) => ({
  file, title, source_url: url, published_date: date, region: "北京市", round: sportsRound, selector, summary
});
const nationalHistory = (number, title, date, summary, attachments = []) => ({
  ...renewalNotice(number, title, date, summary), round: sportsRound, attachments
});
const supplementNotice = (number, date, document, summary) => nationalHistory(number,
  "人工晶体及运动医学类医用耗材集中带量采购增补产品公告", date, summary,
  [link("申请增补产品清单.docx", "https://hc.tjmpc.cn:10128/upload/" + document)]);
const notices = [
  nationalHistory("14420", "国家组织人工晶体类及运动医学类医用耗材集中带量采购公告（第2号）",
    "2023-11-10", "发布首轮采购文件，11月30日接受现场申报。",
    [link("GH-HD2023-1 采购文件.pdf", "https://hc.tjmpc.cn:10128/upload/202311/10/202311102350283260.pdf")]),
  nationalHistory("14423", "国家组织人工晶体类及运动医学类医用耗材集中带量采购拟中选结果公示",
    "2023-11-30", "拟中选公示持续至12月4日。"),
  nationalHistory("14432", "关于开展国家组织人工晶体类及运动医学类医用耗材集中带量采购中选产品三方协议签订工作的通知",
    "2024-03-29", "4月1日至12日组织开展网上三方协议签订。"),
  { ...beijingNotice("jiangsu-2024.html", "https://ybj.jiangsu.gov.cn/art/2024/5/17/art_74038_11248674.html",
    "2024-05-17", "江苏省医疗保障局关于做好第四批国家组织高值医用耗材集中带量采购结果执行工作的通知",
    "#zoom", "苏医保函〔2024〕81号明确2024年6月1日零时开始执行两年。"), region: "江苏省",
    execution_date: "2024-06-01", attachments: [
      link("联采办中选结果.pdf", "https://ybj.jiangsu.gov.cn/module/download/downfile.jsp?classid=0&filename=b6adb4e3bdef4890a8f7efd9529fb617.pdf"),
      link("联采办中选供应清单.pdf", "https://ybj.jiangsu.gov.cn/module/download/downfile.jsp?classid=0&filename=e404e5b449814cf9b734ccbfc720580b.pdf")
    ] },
  supplementNotice("14454", "2024-12-03", "202412/03/202412032211251346.docxn", "首轮运动医学的9条增补证据与江苏执行附件对应。"),
  supplementNotice("14546", "2026-08-04", "202608/04/202608041800517389.docxn", "首轮国家增补，运动医学附件披露2条。"),
  supplementNotice("14557", "2026-09-15", "202609/15/202609152011222307.docxn", "首轮国家增补，运动医学附件披露2条。"),
  sourceNotice("award", "national.html", ".detailAllcontainer", "联采办正式公布首轮中选结果与供应清单。",
    [attachment("award", "national-results.docx"), attachment("supply", "national-supply.docx")]),
  sourceNotice("shenzhen", "shenzhen.html", ".content", "深圳自2024年5月31日执行。附件4为供应清单，附件3为机构协议量。",
    [link("附件1 正式中选结果.docx", "https://hsa.sz.gov.cn/attachment/1/1458/1458228/11388193.docx"),
      link("附件3 运动医学协议采购量.xlsx", "https://hsa.sz.gov.cn/attachment/1/1458/1458230/11388193.xlsx"), attachment("shenzhen", "shenzhen.xlsx")]),
  sourceNotice("qinghai", "qinghai.html", ".main", "青海自2024年5月15日执行。附件2为供应清单，附件3为机构协议量。",
    [link("附件1 正式中选结果.docx", "https://ybj.qinghai.gov.cn/1130137361_17144445100981n.docx"),
      attachment("qinghai", "qinghai.xlsx"), link("附件3 首年协议量分配明细.xlsx", "https://ybj.qinghai.gov.cn/1130137361_17144445457351n.xlsx")]),
  sourceNotice("jiangsu", "jiangsu.html", ".main-txt", "江苏于2025年1月24日执行首轮新增中选产品。",
    [attachment("jiangsu", "jiangsu.pdf")]),
  beijingNotice("beijing-demand.html", "https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202506/t20250627_4129921.html",
    "2025-06-27", "关于开展国家组织人工晶体类及运动医学类医用耗材集中带量采购第二年度协议续签采购需求量填报工作的通知",
    ".TRS_UEDITOR", "2025年6月至7月为第二年度采购需求量填报与审核期。"),
  beijingNotice("beijing-renewal.html", "https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202509/t20250929_4214143.html",
    "2025-09-29", "关于执行国家组织人工晶体类及运动医学类医用耗材集中带量采购第二年度协议续签中选结果有关工作的通知",
    ".TRS_UEDITOR", "第二年度续签把两年采购周期的协议量合并考核。"),
  jilinNotice("jilin91.html", "https://www.ggzyzx.jl.gov.cn/jyxx/yxcg/hc/202609/t20260903_3667871.html", "2026-09-03", "20260804"),
  jilinNotice("jilin10.html", "https://www.ggzyzx.jl.gov.cn/jyxx/yxcg/hc/202610/t20261013_3678434.html", "2026-10-13", "20260915"),
  renewalNotice("14522", "关于开展骨科脊柱类、人工晶体类及运动医学类医用耗材产品信息集中维护工作的通知",
    "2026-04-30", "联采办组织企业开展产品信息集中维护。"),
  renewalNotice("14566", "关于开展骨科脊柱类、人工晶体类及运动医学类医用耗材产品信息确认及企业间关系确认工作的通知",
    "2026-10-16", "联采办组织企业核对产品信息及企业间关系。"),
  renewalNotice("14567", "关于开展骨科脊柱类、人工晶体类及运动医学类医用耗材产品信息公示工作的通知",
    "2026-11-10", "联采办组织申报企业登录平台查看部件公示。")
];

if (process.argv[2] === "fetch") {
  await mkdir(directory, { recursive: true });
  const curl = promisify(execFile);
  for (const { file, source_url } of notices) {
    await curl("curl", ["--fail", "--silent", "--show-error", "--location", "--retry", "3", "--retry-all-errors", "--max-time", "35",
      "--output", directory + file + ".part", source_url]);
    await rename(directory + file + ".part", directory + file);
  }
} else if (process.argv[2] === "publish") {
  assert.equal(process.env.ORTH_OPERATIONS_ORIGIN, replay.ops);
  const authorization = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
  async function request(path, status, body) {
    const response = await fetch(endpoint + path, {
      headers: { authorization, ...(body && { "content-type": "application/json" }) },
      ...(body && { method: "POST", body: JSON.stringify(body) })
    });
    assert.equal(response.status, status, path + (response.status === status ? "" : " " + await response.text()));
    return response.json();
  }
  const published = [];
  for (const { file, attachments = [], ...metadata } of notices) {
    const html = await readFile(directory + file);
    const linked = await Promise.all(attachments.map(async ({ file, ...reference }) => ({
      ...reference, ...(file && { content: (await readFile(directory + file)).toString("base64") })
    })));
    const version_label = "官方归档 " + metadata.published_date;
    const { items } = await request("?q=" + encodeURIComponent(metadata.title), 200);
    const draft = items.find(row => row.title === metadata.title && row.version_label === version_label && row.state !== "withdrawn")
      ?? await request("", 201, { ...metadata, category: "运动医学", version_label,
        original: { name: file, content: html.toString("base64") }, attachments: linked });
    if (draft.state !== "published") {
      const path = "/" + draft.id;
      const converted = await request(path + "/convert", 200, { selector: metadata.selector });
      assert.equal(converted.state, "ready", metadata.title + ": " + converted.error);
      await request(path + "/publish", 200, { attempt: converted.attempt, confirmed: true, note: "已核对官方原文与采购阶段。" });
    }
    published.push({ title: metadata.title, source_url: metadata.source_url, policy_id: draft.policy_id,
      version_id: draft.id, sha256: sha256(html), round: metadata.round });
    console.log("已发布", file, draft.policy_id);
  }
  await writeFile(replay.evidence + "/sports-policies.json", JSON.stringify(published, null, 2) + "\n");
} else throw new Error("Use fetch or publish");
