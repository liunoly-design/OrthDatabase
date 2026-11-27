import { assertAwardWorkbook } from "./award-reconciliation.ts";
import { extractCandidate, parseImportManifest } from "./price-import.ts";

export const monitoredSource = {
  source_id: "hunan-joint-renewal-2024",
  round_id: "GH-HD2024-1",
  province_code: "43",
  notice_title: "湖南省医疗保障局关于做好人工关节集中带量采购协议期满接续中选结果执行工作的通知",
  publisher: "湖南省医疗保障局",
  notice_url: "https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html",
  attachment_title: "附件1 国家组织人工关节集中带量采购协议期满接续中选结果",
  attachment_url: "https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/33458275/files/0ac80457057341528553dae98aee88b0.xls",
  sheet_name: "Sheet1",
  row_number: 5,
  region: "湖南省",
  effective_from: "2024-10-15",
  service_fee_basis: "含伴随服务费"
};

export function discoverResultsAttachment(notice: Buffer) {
  const expected = new URL(monitoredSource.attachment_url);
  const directory = expected.pathname.slice(0, expected.pathname.lastIndexOf("/") + 1);
  const title = monitoredSource.attachment_title.replace(/^附件1 /, "");
  const matches = new Set<string>();

  for (const [, quoted, apostrophe, label] of notice.toString("utf8")
    .matchAll(/<a\b[^>]*\shref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/gi)) {
    if (label.replace(/<[^>]*>|\s/g, "") !== title) continue;
    const url = URL.parse(quoted ?? apostrophe, monitoredSource.notice_url);
    if (url?.origin !== expected.origin || url.username || url.password || url.search ||
        !url.pathname.startsWith(directory) || !/^[\w.-]+\.xls$/i.test(url.pathname.slice(directory.length))) continue;
    url.hash = "";
    matches.add(url.href);
  }
  if (matches.size !== 1) throw new Error("无法在公告的已核验目录内唯一定位正式中选结果 XLS");
  return [...matches][0];
}

export function monitoredCandidate(attachmentUrl: string, digest: string, bytes: Buffer,
                                   location: { sheet_name: string; row_number: number }, change?: unknown) {
  assertAwardWorkbook(bytes);
  return extractCandidate(parseImportManifest({
    ...monitoredSource, ...location, attachment_url: attachmentUrl, sha256: digest, change
  }), bytes);
}
