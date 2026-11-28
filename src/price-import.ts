import { read, utils, type WorkSheet } from "xlsx";
import { sha256 } from "./attachments.ts";
import { httpsUrl, object, parseChangeRequest, parseDate, parseGovernanceEvidence, positiveInteger, requiredText } from "./governance-input.ts";
import { parseSupplyManifest, extractSupplyEvidence } from "./supply-evidence.ts";
import type { PriceSource } from "../contracts/price-v1.d.ts";
import type { Candidate } from "./price-store.ts";
import { parseProcurementScope } from "./procurement-scope.ts";
import { readFirstJointSystemRow, readFirstJointSystemSheet, validateFirstJointManifest } from "./joint-system-award.ts";
import { isSpineAward, readSpineAwardRow, readSpineAwardSheet, validateSpineManifest } from "./spine-award.ts";

function parseLocalAwardReference(input: unknown): PriceSource["local_award_reference"] {
  if (input === undefined) return undefined;
  const reference = object(input, "local_award_reference");
  const digest = requiredText(reference.sha256, "local_award_reference.sha256");
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("地方中选资格附件须提供 SHA-256");
  const url = new URL(httpsUrl(reference.url, "local_award_reference.url"));
  url.hash = "";
  return {
    title: requiredText(reference.title, "local_award_reference.title"),
    url: url.href,
    sha256: digest,
    page: positiveInteger(reference.page, "local_award_reference.page"),
    serial_number: positiveInteger(reference.serial_number, "local_award_reference.serial_number"),
    applicant: requiredText(reference.applicant, "local_award_reference.applicant"),
    product_system: requiredText(reference.product_system, "local_award_reference.product_system")
  };
}

export function parseImportManifest(input: unknown) {
  const manifest = object(input, "导入清单");
  const text = (key: string) => requiredText(manifest[key], key);
  const officialUrl = (key: string) => httpsUrl(manifest[key], key);

  const effectiveFrom = parseDate(manifest.effective_from, "effective_from");
  const format = manifest.attachment_format;
  if (format !== undefined && format !== "html" && format !== "xlsx") throw new Error("无法识别 attachment_format");
  const spineColumn = manifest.spine_price_column;
  if (spineColumn !== undefined && spineColumn !== "F" && spineColumn !== "H" && spineColumn !== "I" && spineColumn !== "M") {
    throw new Error("无法识别脊柱首轮计价列");
  }
  const rowNumber = manifest.row_number;
  const firstDataRow = spineColumn !== undefined || format === "html" ? 2 : format === "xlsx" ? 3 : 5;
  if (typeof rowNumber !== "number" || !Number.isInteger(rowNumber) ||
      rowNumber < firstDataRow || rowNumber > 65536) {
    throw new Error("row_number 必须是有效的明细行号");
  }

  const localAward = parseLocalAwardReference(manifest.local_award_reference);
  const region = text("region");
  const procurementScope = parseProcurementScope(manifest.procurement_scope, region, null, true);
  const source: PriceSource & { attachment_format?: "html" | "xlsx" } = {
    publisher: text("publisher"),
    notice_title: text("notice_title"),
    notice_url: officialUrl("notice_url"),
    attachment_title: text("attachment_title"),
    attachment_url: officialUrl("attachment_url"),
    ...(format ? { attachment_format: format } : {}),
    ...(localAward ? { local_award_reference: localAward } : {}),
    sha256: text("sha256"),
    sheet_name: text("sheet_name"),
    row_number: rowNumber,
    price_cell: `${spineColumn ?? "G"}${rowNumber}`,
    ...(procurementScope ? { procurement_scope: procurementScope } : {})
  };
  if (!/^[a-f0-9]{64}$/.test(source.sha256)) throw new Error("sha256 必须是 64 位小写十六进制摘要");
  const result = {
    source,
    governance: parseGovernanceEvidence(manifest.governance),
    change: parseChangeRequest(manifest.change),
    supply: parseSupplyManifest(manifest.supply),
    region,
    effective_from: effectiveFrom,
    service_fee_basis: text("service_fee_basis")
  };
  if (spineColumn) validateSpineManifest(result);
  else if (format === "xlsx") validateFirstJointManifest(result);
  return result;
}

export type ImportManifest = ReturnType<typeof parseImportManifest>;

export const htmlResultsParserVersion = "joint-results-html/1";

export function awardTableBytes(source: PriceSource, document: Buffer) {
  if (source.attachment_format !== "html") return document;
  // The official table sits inside a page with per-request navigation and form state.
  const tables = [...document.toString("utf8").matchAll(/<table\b[^>]*>[\s\S]*?<\/table\s*>/gi)]
    .filter(([table]) => table.includes("竞价单元") && table.includes("中选价格"));
  if (tables.length !== 1) throw new Error("无法唯一识别网页中的正式中选结果表");
  return Buffer.from(tables[0][0], "utf8");
}

type ResultSheet = { sheet: WorkSheet; headerRows: number[]; productColumn?: string; applicantColumn?: string; lastColumn?: number };

function readResults(source: PriceSource, attachment: Buffer): ResultSheet {
  if (isSpineAward(source)) return readSpineAwardSheet(source, attachment);
  if (source.attachment_format === "xlsx") return readFirstJointSystemSheet(attachment);
  if (source.attachment_format === "html") {
    const workbook = read(attachment.toString("utf8"), { type: "string", cellHTML: false });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    if (sheet?.A1?.v === "序号" && sheet.B1?.v === "产品系统类别" &&
        sheet.C1?.v === "竞价单元" && sheet.E1?.v === "申报企业" &&
        String(sheet.G1?.v).replace(/\s+/g, "") === "申报产品系统类别中选价格") {
      return { sheet, headerRows: [1] };
    }
  } else {
    const sheet = read(attachment, { type: "buffer", sheets: source.sheet_name, cellHTML: false }).Sheets[source.sheet_name];
    if ((sheet?.A2?.v === "国家组织人工关节集中带量采购协议期满接续中选结果" || source.procurement_scope) &&
        sheet?.B3?.v === "产品系统类别" && sheet.E3?.v === "申报企业" &&
        sheet.G3?.v === "申报产品系统类别" && sheet.G4?.v === "中选价格") {
      return { sheet, headerRows: [2, 3, 4] };
    }
  }
  throw new Error("无法识别产品系统中选价格表头");
}

export function extractCandidate(manifest: ImportManifest, workbook: Buffer, supplyWorkbook?: Buffer): Candidate {
  if (sha256(workbook) !== manifest.source.sha256) throw new Error("原表与导入清单的 SHA-256 不一致");
  return candidateFromResults(manifest, readResults(manifest.source, workbook), supplyWorkbook);
}

export function extractHtmlAwardCandidates(manifest: ImportManifest, table: Buffer) {
  const { source } = manifest;
  if (source.attachment_format !== "html" || manifest.supply || manifest.change) {
    throw new Error("整表导入须使用正式中选结果网页");
  }
  if (sha256(table) !== source.sha256) throw new Error("原表与导入清单的 SHA-256 不一致");
  const results = readResults(source, table);
  const column = source.price_cell.replace(/\d+$/, "");
  const lastRow = utils.decode_range(results.sheet["!ref"]!).e.r + 1;
  return Array.from({ length: lastRow - 1 }, (_, index) => {
    const rowNumber = index + 2;
    return candidateFromResults({ ...manifest, source: { ...source, row_number: rowNumber, price_cell: `${column}${rowNumber}` } }, results);
  });
}

// Preflight one pinned original once, preserving both accepted and rejected coordinates.
export function preflightSpineAward(manifest: ImportManifest, document: Buffer) {
  const { source } = manifest;
  if (!isSpineAward(source)) throw new Error("预检须使用脊柱首轮正式结果清单");
  const attachment = awardTableBytes(source, document);
  if (sha256(attachment) !== source.sha256) throw new Error("原表与导入清单的 SHA-256 不一致");
  const results = readSpineAwardSheet(source, attachment);
  const column = source.price_cell.replace(/\d+$/, "");
  const end = utils.decode_range(results.sheet["!ref"]!).e.r + 1;
  const candidates: Candidate[] = [];
  const excluded: { row: number; cell: string; reason: string }[] = [];
  let emptyRows = 0;
  for (let row = 2; row <= end; ++row) {
    const sourceRow = { ...source, row_number: row, price_cell: column + row };
    if (!results.sheet["A" + row]?.v && !results.sheet[sourceRow.price_cell]?.v) {
      ++emptyRows;
      continue;
    }
    try {
      candidates.push(candidateFromResults({ ...manifest, source: sourceRow }, results));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      excluded.push({ row, cell: sourceRow.price_cell, reason: error.message });
    }
  }
  return { attachment, candidates, excluded, emptyRows };
}

function candidateFromResults(
  manifest: ImportManifest,
  { sheet, headerRows, productColumn = "B", applicantColumn = "E", lastColumn = 7 }: ResultSheet,
  supplyWorkbook?: Buffer
): Candidate {
  const { supply, change, governance, region, effective_from, service_fee_basis } = manifest;
  const { sheet_name: sheetName, row_number: rowNumber, price_cell: priceCell } = manifest.source;
  const spine = isSpineAward(manifest.source) ? readSpineAwardRow(sheet, manifest.source) : null;
  const concrete = !spine && manifest.source.attachment_format === "xlsx" ? readFirstJointSystemRow(sheet, rowNumber) : null;
  const source = { ...manifest.source, ...(concrete && { system_award: concrete.award }),
    ...(spine && { spine_award: spine.award }) };

  const productSystem = sheet[`${productColumn}${rowNumber}`]?.v;
  const applicant = sheet[`${applicantColumn}${rowNumber}`]?.v;
  const parsedAmount = spine ? spine.amount : concrete ? concrete.amount : sheet[priceCell]?.v;
  const amountText = typeof parsedAmount === "number" ? parsedAmount.toFixed(2) : "";
  const validAmount = typeof parsedAmount === "number" && /^\d{1,10}\.\d{2}$/.test(amountText) &&
    parsedAmount > 0 && Number(amountText) === parsedAmount;
  if ((!spine && !Number.isSafeInteger(sheet[`A${rowNumber}`]?.v)) ||
      typeof productSystem !== "string" || !productSystem.trim() ||
      typeof applicant !== "string" || !applicant.trim() ||
      !validAmount ||
      sheet[priceCell]?.f) {
    throw new Error(`所选位置 ${sheetName}!${priceCell} 不是有效的产品系统中选价`);
  }

  const localAward = source.local_award_reference;
  if (localAward && (localAward.applicant !== applicant.trim() || localAward.product_system !== productSystem.trim())) {
    throw new Error("地方中选资格证据与中选原表的企业或产品系统类别不一致");
  }

  if (manifest.governance?.category_composition &&
      manifest.governance.category_composition.product_system !== productSystem.trim()) {
    throw new Error("类别组成与原表产品系统类别不一致");
  }
  const identity = [source.notice_url, source.attachment_url, source.sha256, sheetName, rowNumber, ...(spine ? [priceCell] : [])];
  const originalRows = [...headerRows, rowNumber].map((number) => ({
    number,
    cells: Array.from({ length: lastColumn + 1 }, (_, column) => {
      const cell = sheet[utils.encode_cell({ r: number - 1, c: column })];
      return cell?.w ?? String(cell?.v ?? "");
    })
  }));
  if (Boolean(supply) !== Boolean(supplyWorkbook)) {
    throw new Error("供应清单须同时提供清单信息和原始工作簿");
  }
  const supporting = supply && supplyWorkbook ? extractSupplyEvidence(supply, supplyWorkbook, {
    product_system: productSystem.trim(), applicant: applicant.trim(), amount: parsedAmount
  }) : undefined;
  const details = supporting ? {
    category_composition: governance?.category_composition ?? null,
    unresolved: governance?.unresolved ?? [],
    ...supporting
  } : governance;
  const sourcePriceId = "aj_" + sha256(JSON.stringify(identity)).slice(0, 32);
  const candidateId = change
    ? "aj_" + sha256(JSON.stringify([sourcePriceId, change.operation, change.target_price_id,
      change.target_record_version, details, region, effective_from, service_fee_basis,
      ...(source.procurement_scope ? [source.procurement_scope] : [])])).slice(0, 32)
    : sourcePriceId;
  return {
    price_id: candidateId, source_price_id: sourcePriceId,
    amount: amountText,
    product_system: productSystem.trim(),
    applicant: applicant.trim(),
    source, change, governance: details, region, effective_from, service_fee_basis: spine?.feeBasis ?? service_fee_basis,
    original_rows: originalRows
  };
}
