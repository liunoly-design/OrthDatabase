import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import type { CatalogScope } from "../contracts/catalog-v1.d.ts";
import type { WorkbookEvidence } from "../contracts/price-v1.d.ts";
import { sha256 } from "./attachments.ts";
import { extractHtmlAwardCandidates, parseImportManifest } from "./price-import.ts";
import { parseSpecificationProposal } from "./specification-input.ts";

export type CatalogDocument = Pick<WorkbookEvidence, "title" | "url" | "notice_url" | "sha256">;

export const supplyScope: CatalogScope = { round_id: "GH-HD2024-1", source_region: "湖北省", source_version: "20241115" };
export const supplySource: CatalogDocument = {
  title: "人工关节集中带量采购协议期满接续采购供应清单（20241115版）",
  url: "https://hbyxjzcg.cn/upload/202412/24/202412241015272073.xlsx",
  notice_url: "https://hbyxjzcg.cn/work/show25003.html",
  sha256: "b07e64d985de3b0e4436c3cad9cccaf56ba6adf71a45ffb5a4ab76c98baa3d5a"
};
const nationalUrl = "https://hc.tjmpc.cn:10128/public/show14438.html";
export const awardSheet = "附件中选结果表";
export const nationalSource: CatalogDocument = {
  title: "人工关节集中带量采购协议期满接续采购中选结果",
  url: nationalUrl, notice_url: nationalUrl,
  sha256: "196f5cbee0714cbb95d42a7a0538461135b1e88e535f549169d6cc07e06a0a8e"
};

export async function verifiedCatalogSources(workbookPath: string) {
  const [workbook, compressedAwards, traceText] = await Promise.all([
    readFile(workbookPath),
    readFile(new URL("../samples/national-joint-results.html.gz", import.meta.url)),
    readFile(new URL("../samples/joint-specification-trace.official.json", import.meta.url), "utf8")
  ]);
  if (sha256(workbook) !== supplySource.sha256) throw new Error("供应清单与湖北 20241115 版 SHA-256 不一致");
  const awardTable = gunzipSync(compressedAwards);
  const manifest = parseImportManifest({
    publisher: "国家组织高值医用耗材联合采购办公室",
    notice_title: "关于公布人工关节集中带量采购协议期满接续采购中选结果的通知",
    notice_url: nationalSource.notice_url, attachment_title: nationalSource.title, attachment_url: nationalSource.url,
    attachment_format: "html", sha256: nationalSource.sha256, sheet_name: awardSheet, row_number: 2,
    region: "全国", effective_from: null, service_fee_basis: "含伴随服务费"
  });
  const awards = extractHtmlAwardCandidates(manifest, awardTable);
  const officialTrace = (JSON.parse(traceText) as unknown[]).map(parseSpecificationProposal);
  return { workbook, awardTable, awards, officialTrace, evidenceVersion: sha256(traceText) };
}
