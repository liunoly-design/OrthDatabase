import { requireDemoServices } from "./isolated-services.mjs";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createReadStream } from "node:fs";

const release = process.env.ORTH17_REPLAY === "1";
const [originals, nmpa, policies, out] = process.argv.slice(2);
assert.ok(out, "usage: seed-mixed-demo.mjs <原件> <#29公开原件留档> <#35政策留档> <证据目录>");
const api = process.env.ORTH_GOVERNANCE_API_URL;
const app = process.env.ORTH_APPLICATION_API_ORIGIN;
assert.equal(new URL(api).hostname, "127.0.0.1");
assert.equal(new URL(app).hostname, "127.0.0.1");
await requireDemoServices();
const auth = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
async function ask(path, body) {
  const response = await fetch(api + path, {
    headers: { authorization: auth, "content-type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) })
  });
  const bytes = await response.text();
  assert.ok(response.ok, path + " " + response.status + " " + bytes.slice(0, 800));
  return bytes ? JSON.parse(bytes) : undefined;
}
const replay = "catalog-replays/b07e64d985de3b0e4436c3cad9cccaf56ba6adf71a45ffb5a4ab76c98baa3d5a";
const national = "aj_f627116755ca95eb79f372547034d66a";
const historical = ["7d1c8d5a-da96-11e9-953f-fa163e0a8baf", "7d1c83c1-da96-11e9-953f-fa163e0a8baf"];
const { review_id } = await ask(replay + "/reviews", {
  specifications: historical, systems: ["GH0101003129"], prices: [national, "cp_hb_gh_hd2024_1_9734"]
});
await ask(replay + "/reviews/" + review_id + "/review", {});
await ask(replay + "/reviews/" + review_id + "/publish", {});
if (!release) {
  const hunan = "aj_8ccf6bc8657afcaaa14a3a3e901056fc";
  await ask("candidates/" + hunan + "/review", {});
  await ask("candidates/" + hunan + "/publish", {});
}
console.log("已通过正式接口发布原目录");

const bytes = await readFile(join(originals, "hubei-20241115.xlsx"));
const nhsa = await ask("nhsa/preflight", {
  kind: "history", version: "20241115", title: "人工关节集中带量采购协议期满接续采购供应清单（20241115版）",
  publisher: "湖北省公共资源交易中心（省政府采购中心）", noticeUrl: "https://hbyxjzcg.cn/work/show25003.html",
  originalUrl: "https://hbyxjzcg.cn/upload/202412/24/202412241015272073.xlsx",
  fileName: "hubei-20241115.xlsx", bytes: bytes.toString("base64")
});
if (nhsa.status === "preview") await ask("nhsa/batches/" + nhsa.id + "/confirm", {});

if (!release) {
  const packageManifest = await readFile(join(nmpa, "nmpa-998.json"));
  const packageInfo = JSON.parse(packageManifest);
  const source = (await readFile(join(originals, "udi_full.url"), "utf8")).trim();
  const upload = await fetch(api + "udi/originals/" + packageInfo.archiveSha256, {
    method: "PUT", duplex: "half", headers: { authorization: auth, "content-type": "application/zip" },
    body: createReadStream(join(originals, "udi_full.zip"))
  });
  assert.equal(upload.status, 204, await upload.text());
  const packageBatch = await ask("udi/preflight", {
    kind: "package", originalUrl: source, fileName: "nmpa-998.json", bytes: packageManifest.toString("base64")
  });
  assert.equal(packageBatch.total, 998);
  assert.equal(packageBatch.failed, 0);
}
const detail = [];
for (const fileName of ["udi.nmpa.gov.cn.json", "udi-154.json"]) {
  const content = await readFile(join(nmpa, fileName));
  const device = JSON.parse(content);
  const batch = await ask("udi/preflight", { kind: "detail", fileName, bytes: content.toString("base64"),
    originalUrl: "https://udi.nmpa.gov.cn/showDetailCX.html?deviceRecordKey=" + device.deviceRecordKey });
  const pub = await ask("udi/records/" + batch.id + ".1/confirm", {
    version: device.versionNumber, evidenceChecked: true, note: "核对留档公开详情的版本、标识、注册证、品规和包装。"
  });
  detail.push({ di: device.zxxsdycpbs, version: device.versionNumber, record: batch.id + ".1", systemId: pub.systemId });
}
console.log("两个独立药监详情已核验发布", JSON.stringify(detail));

if (release) {
  await writeFile(join(out, "catalog-reference.json"), JSON.stringify({ review_id, nhsa, detail }, null, 2));
  process.exit(0);
}

const policyManifest = JSON.parse(await readFile(join(policies, "manifest.json"), "utf8"));
const specs = {
  award: ["关于公布人工关节集中带量采购协议期满接续采购中选结果的通知", "国家", "#zoom", { guidance_month: "2024-06" }],
  hunan: ["关于做好人工关节集中带量采购协议期满接续中选结果执行工作的通知", "湖南省", "#zw",
    { document_number: "湘医保函〔2024〕48号", execution_date: "2024-10-15" }],
  fujian: ["福建省医疗保障局关于落实国家组织人工关节集中带量采购协议期满接续采购有关工作的通知", "福建省", ".article_content",
    { document_number: "闽医保〔2024〕73号", listing_date: "2024-10-10", execution_date: "2024-10-12" }]
};
const publishedPolicies = {};
const version_label = "2024 年官网公告归档";
for (const [key, [title, region, selector, dates]] of Object.entries(specs)) {
  const reference = policyManifest[key];
  const content = await readFile(join(policies, reference.rawFile));
  await writeFile(join(out, reference.rawFile.replace(".html.raw", ".html")), content);
  reference.title = title;
  const old = await ask("policies/versions?q=" + encodeURIComponent(title));
  let version = old.items.find(item => item.title === title && item.version_label === version_label);
  if (!version) {
    const attachments = key === "hunan" ? [{
      name: "国家组织人工关节集中带量采购协议期满接续中选结果.xls", public: true,
      content: (await readFile(join(policies, "hn1.xls"))).toString("base64")
    }] : [];
    version = await ask("policies/versions", {
      title, summary: title, region, selector, ...dates, version_label, round: "GH-HD2024-1", category: "人工关节",
      published_date: reference.publicDate, source_url: reference.source,
      original: { name: reference.rawFile, content: content.toString("base64") }, attachments
    });
  }
  if (version.state !== "published") {
    version = await ask("policies/versions/" + version.id + "/convert", {});
    assert.equal(version.state, "ready", version.error);
    version = await ask("policies/versions/" + version.id + "/publish", {
      confirmed: true, attempt: version.attempt, note: "核对官方留档原文和执行日期。"
    });
  }
  publishedPolicies[key] = { policy: version.policy_id, version: version.id };
}
await writeFile(join(out, "policy-manifest.json"), JSON.stringify(policyManifest));
await writeFile(join(out, "published.json"), JSON.stringify({ detail, policies: publishedPolicies }, null, 2));
