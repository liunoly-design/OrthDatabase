import assert from "node:assert/strict";
import { topicReplay } from "./topic-replay.mjs";
import { readFile, writeFile } from "node:fs/promises";
import { sha256 } from "../../src/attachments.ts";

const replay = topicReplay(13);
const ops = replay.ops;
assert.equal(process.env.ORTH_OPERATIONS_ORIGIN, ops);
const auth = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
const endpoint = ops + "/ops/policies/data/versions";
const round = "GH-HD2022-1";
const continuation = "national-spine-lens-sports-renewal-2026";
const [systems, components] = await Promise.all(["systems", "components"].map(async file =>
  JSON.parse(await readFile("samples/spine-beijing-" + file + ".json", "utf8"))));
const official = (name, url) => ({ name, url, public: true });
const tianjin = number => "https://hc.tjmpc.cn:10128/public/show" + number + ".html";
const records = [
  {
    title: "关于公布国家组织骨科脊柱类耗材集中带量采购中选结果的通知",
    summary: "联采办公布首轮正式结果。各地确定执行日期。",
    file: "tianjin-14403.html", source_url: tianjin(14403), selector: ".detailAllcontainer",
    region: "全国", round, published_date: "2022-09-30",
    attachments: [official("国家联采办正式结果原表.html", tianjin(14403)),
      official("国家组织骨科脊柱类耗材集中带量采购文件.pdf", "https://hc.tjmpc.cn:10128/upload/202209/07/202209072042181898.pdf")]
  },
  {
    title: systems.notice_title, file: "beijing-execution.html",
    summary: "北京公开 H/I 两种组套报价与 M 列部件报价，组套采购模块于 2023 年 4 月 24 日开通。",
    source_url: systems.notice_url, selector: ".TRS_UEDITOR",
    region: "北京市", round, published_date: "2023-04-24", execution_date: "2023-04-24",
    attachments: await Promise.all([systems, components].map(async (manifest, i) => {
      const original = await readFile("samples/spine-beijing-" + (i === 0 ? "systems" : "components") + ".xlsx");
      assert.equal(sha256(original), manifest.sha256);
      return { ...official(manifest.attachment_title + ".xlsx", manifest.attachment_url), content: original.toString("base64") };
    }))
  },
  ...[
    [14522, "2026-04-30", "关于开展骨科脊柱类、人工晶体类及运动医学类医用耗材产品信息集中维护工作的通知", "组织企业维护产品信息。"],
    [14566, "2026-10-16", "关于开展骨科脊柱类、人工晶体类及运动医学类医用耗材产品信息确认及企业间关系确认工作的通知", "开展产品信息及企业关系确认。"],
    [14567, "2026-11-10", "关于开展骨科脊柱类、人工晶体类及运动医学类医用耗材产品信息公示工作的通知", "企业凭数字证书查看接续部件公示。"]
  ].map(([id, published_date, title, summary]) => ({
    title, summary, file: "tianjin-" + id + ".html", source_url: tianjin(id),
    selector: ".detailAllcontainer", region: "全国", round: continuation, published_date
  }))
];

async function request(url, status, body) {
  const res = await fetch(url, { headers: { authorization: auth, ...(body && { "content-type": "application/json" }) },
    ...(body && { method: "POST", body: JSON.stringify(body) }) });
  assert.equal(res.status, status, url + (res.status === status ? "" : " " + await res.text()));
  return res.json();
}

const published = [];
for (const { file, ...record } of records) {
  const bytes = await readFile(replay.originals + "/" + file);
  assert.ok(bytes.toString("utf8").includes(record.title));
  const version_label = "官方归档 " + record.published_date;
  const { items } = await request(endpoint + "?q=" + encodeURIComponent(record.title), 200);
  const version = items.find(item => item.title === record.title && item.version_label === version_label && item.state !== "withdrawn") ??
    await request(endpoint, 201, { ...record, version_label, category: "骨科脊柱",
      original: { name: file, content: bytes.toString("base64") } });
  const path = endpoint + "/" + version.id;
  if (version.state !== "published") {
    const convert = await request(path + "/convert", 200, { selector: record.selector });
    assert.equal(convert.state, "ready", convert.error);
    await request(path + "/publish", 200, { attempt: convert.attempt, confirmed: true, note: "已逐份核对政府公开原件。" });
  }
  published.push({ title: record.title, policy_id: version.policy_id, version_id: version.id,
    source_url: record.source_url, sha256: sha256(bytes), round: record.round });
}
await writeFile(replay.evidence + "/policies.json", JSON.stringify(published, null, 2));
