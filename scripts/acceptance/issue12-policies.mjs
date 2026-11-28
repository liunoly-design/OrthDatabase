import assert from "node:assert/strict";
import { topicReplay } from "./topic-replay.mjs";
import { readFile, writeFile } from "node:fs/promises";
import { sha256 } from "../../src/attachments.ts";

const replay = topicReplay(12);
const ops = process.env.ORTH_OPERATIONS_ORIGIN;
const gov = process.env.ORTH_GOVERNANCE_API_URL;
const app = process.env.ORTH_APPLICATION_API_ORIGIN;
assert.equal(ops, replay.ops);
assert.equal(gov, replay.governance + "/api/governance/v1/");
assert.equal(app, replay.app);
const authorization = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
const policyRoute = ops + "/ops/policies/data/versions";
const originals = replay.originals + "/";
const firstRound = "GH-HD2021-1";
const extensionRound = "GH-HD2024-1";
const hebei = await readFile("samples/hebei-joint-first-system.json", "utf8").then(JSON.parse);
const hunan = await readFile("samples/hunan-joint-results.json", "utf8").then(JSON.parse);
const fujian = await readFile("samples/fujian-joint-results.json", "utf8").then(JSON.parse);

async function original(name, hash) {
  const bytes = await readFile(originals + name);
  assert.equal(sha256(bytes), hash, name);
  return { name, content: bytes.toString("base64") };
}

async function send(url, body, expected = [200]) {
  const result = await fetch(url, { headers: { authorization, ...(body && { "content-type": "application/json" }) },
    ...(body && { method: "POST", body: JSON.stringify(body) }) });
  assert.ok(expected.includes(result.status), url + " " + result.status + " " +
    (expected.includes(result.status) ? "" : await result.text()));
  return result;
}

const officialCopy = (name, url) => ({ name, url, public: true });
const records = [
  {
    title: "关于公布国家组织人工关节集中带量采购中选结果的通知",
    summary: "国家联采办于 2021 年 9 月 18 日公布 115 条中选名单。名单列产品系统类别、竞价单元、企业和注册人。",
    file: ["first-tianjin.html", "efdab25d682fc153652c548670cc71fc873cb78e393695a4d74486cc316fa57a"],
    source_url: "https://hc.tjmpc.cn:10128/public/show14378.html", selector: ".detailAllcontainer",
    region: "全国", round: firstRound, published_date: "2021-09-18",
    attachments: [officialCopy("国家组织人工关节集中带量采购中选结果（公告内嵌表）.html",
      "https://hc.tjmpc.cn:10128/public/show14378.html")]
  },
  {
    title: "国家医保局办公室 国家卫生健康委办公厅关于国家组织高值医用耗材（人工关节）集中带量采购和使用配套措施的意见",
    summary: "首轮人工关节按含伴随服务费和不含伴随服务费两种中选价格挂网，配套意见说明执行、医保支付与供应口径。",
    file: ["first-nhsa-policy.html", "e14a657cd7f7565aff0c5293fb6502c72270127c628c90db68edd4b9760abbcf"],
    source_url: "https://www.nhsa.gov.cn/art/2022/3/31/art_37_8042.html", selector: "#zoom",
    region: "全国", round: firstRound, document_number: "医保办发〔2022〕4号",
    published_date: "2022-03-31", issued_date: "2022-03-29"
  },
  {
    title: hebei.notice_title,
    summary: "河北官方供应清单人工关节页按具体系统编码公布首轮中选套价。配套准备通知第三节明确 2022 年 4 月 30 日起执行。",
    file: ["first-hebei.html", "b8a73752c051476dcfa735487ae0ca5e5317d59aaf09ded270f0634d1d2cbdfc"],
    source_url: hebei.notice_url, selector: ".detail", region: hebei.region,
    round: firstRound, published_date: "2022-06-01", execution_date: hebei.effective_from,
    attachments: [
      { ...officialCopy(hebei.attachment_title + ".xlsx", hebei.attachment_url),
        content: (await original("first-hebei.xlsx", hebei.sha256)).content },
      officialCopy("河北落地实施准备通知.html", "https://ylbzj.hebei.gov.cn/content/1958")
    ]
  },
  {
    title: "关于做好国家组织人工关节集中带量采购中选结果第二采购年执行工作的通知",
    summary: "湖南首轮第二采购年协议采购期为 2023 年 5 月 1 日至 2024 年 4 月 30 日。中选结果于 2023 年 5 月 30 日统一执行。",
    file: ["first-hunan-renewal.html", "a7abdcbb8f54ec9b9f1c5c2a2aecad206bbd104f9a8c500d1cdd7bfbaa9366e0"],
    source_url: "https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202305/t20230522_29355026.html",
    selector: "#zw", region: "湖南省", round: firstRound, document_number: "湘医保招采函〔2023〕44号",
    published_date: "2023-05-22", execution_date: "2023-05-30"
  },
  {
    title: "关于开展国家组织人工关节集中带量采购第二年采购协议签订工作的通知",
    summary: "深圳第二年协议沿用首轮中选价格。附件 1 为 1.13 版目录，另有附件 2 协议采购量。",
    file: ["first-shenzhen.html", "e1b138d872cf6495e2fc26adc6a9420c029d3e8c21ce308f73e34d05a7082537"],
    source_url: "https://hsa.sz.gov.cn/gkmlpt/content/10/10729/post_10729511.html", selector: ".content",
    region: "深圳市", round: firstRound, published_date: "2023-07-20", issued_date: "2023-07-01", execution_date: "2023-08-01",
    attachments: [officialCopy("国家组织人工关节采购目录及编码汇总表1.13.xlsx",
      "https://hsa.sz.gov.cn/attachment/1/1337/1337924/10729511.xlsx")]
  },
  {
    title: "关于公布人工关节集中带量采购协议期满接续采购中选结果的通知",
    summary: "国家联采办公布 167 条接续类别中选套价。国家通知给出指导月份，具体执行日由各地确定。",
    file: ["extension-nhsa.html", "10bcda99e903d02641574a87fad68451fd6b8fc0a85c4ff8c6a34a4b21eb6e24"],
    source_url: "https://www.nhsa.gov.cn/art/2024/5/24/art_187_12786.html", selector: "#zoom",
    region: "全国", round: extensionRound, published_date: "2024-05-24", guidance_month: "2024-06",
    attachments: [{
      ...officialCopy("天津联采办正式中选结果.html", "https://hc.tjmpc.cn:10128/public/show14438.html"),
      content: (await original("extension-tianjin.html", "f63ef50077a5cd65a52089b5d18d488b360354db77cc634b4ef840619f9779e7")).content
    }]
  },
  {
    title: hunan.notice_title,
    summary: "湖南于 2024 年 10 月 15 日起执行接续中选结果，附件 1 公布类别中选套价。",
    file: ["extension-hunan.html", "e7e1d9647948caaa841563fffca28f15cab9a80f0b203088d06aa16ff10c14d1"],
    source_url: hunan.notice_url, selector: "#zw", region: hunan.region, round: extensionRound,
    published_date: "2024-09-19", issued_date: "2024-09-18", execution_date: hunan.effective_from, document_number: "湘医保函〔2024〕48号",
    attachments: [{ ...officialCopy(hunan.attachment_title + ".xls", hunan.attachment_url),
      content: (await original("extension-hunan.xls", hunan.sha256)).content }]
  },
  {
    title: fujian.notice_title,
    summary: "福建省 2024 年 10 月 10 日挂网，10 月 12 日执行。附件 PDF 为福建适用的 164 条资格名单，金额依据见国家接续结果表。",
    file: ["extension-fujian.html", "97f5f48979333f36c9f69b32028cad379485b09b6e46c9a5a7ec79f39dc964d3"],
    source_url: fujian.notice_url, selector: ".article_content", region: fujian.region, round: extensionRound,
    published_date: "2024-09-18", issued_date: "2024-09-14", execution_date: fujian.effective_from,
    document_number: "闽医保〔2024〕73号", attachments: [{
      ...officialCopy("福建附件1 国家组织人工关节集中带量采购协议期满接续采购中选结果.pdf", fujian.local_award_reference.url),
      content: (await original("extension-fujian.pdf", fujian.local_award_reference.sha256)).content
    }]
  },
  {
    title: "重庆市医疗保障局办公室关于做好国家组织人工关节集中带量采购协议期满接续采购中选结果执行工作的通知",
    summary: "重庆 2024 年 12 月 30 日起执行。附件在国家表对应的序号 23、62、166 标注取消中选资格。",
    file: ["extension-chongqing.html", "1f02082b4e8451866ba0d710bad155b2c4af851841b30676994c936d430aa49b"],
    source_url: "https://ylbzj.cq.gov.cn/zwgk_535/gstz/202411/t20241125_13830709_wap.html",
    selector: ".trs_editor_view", region: "重庆市", round: extensionRound,
    published_date: "2024-11-25", issued_date: "2024-11-20", execution_date: "2024-12-30",
    attachments: [officialCopy("重庆执行通知内嵌附件.html",
      "https://ylbzj.cq.gov.cn/zwgk_535/gstz/202411/t20241125_13830709_wap.html")]
  }
];

const policies = [];
for (const { file, ...record } of records) {
  const versionLabel = "官方归档 " + record.published_date;
  const list = await (await send(policyRoute + "?q=" + encodeURIComponent(record.title))).json();
  let version = list.items.find(item => item.title === record.title && item.version_label === versionLabel && item.state !== "withdrawn");
  if (!version) {
    version = await (await send(policyRoute, {
      ...record, original: await original(...file), category: "人工关节", version_label: versionLabel
    }, [201])).json();
  }
  if (version.state !== "published") {
    const converted = await (await send(policyRoute + "/" + version.id + "/convert", { selector: record.selector })).json();
    assert.equal(converted.state, "ready", record.title + " " + (converted.error ?? ""));
    const { attempt } = converted;
    await send(policyRoute + "/" + version.id + "/publish", { attempt, confirmed: true, note: "按公告正文、正式出处与原件核对。" });
  }
  const publicRecord = await (await send(app + "/api/v1/policies/" + version.policy_id + "/versions/" + version.id)).json();
  assert.equal(publicRecord.title ?? publicRecord.metadata?.title, record.title);
  policies.push({ title: record.title, round: record.round, version_id: version.id, policy_id: version.policy_id,
    source_url: record.source_url, original_sha256: file[1] });
}
await writeFile(replay.evidence + "/policies.json", JSON.stringify(policies, null, 2));
