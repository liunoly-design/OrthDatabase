import { read, utils, type WorkSheet } from "xlsx";
import type { PriceSource } from "../contracts/price-v1.d.ts";

const issuer = "河北省医用药品器械集中采购中心";
const notice = "https://ylbzj.hebei.gov.cn/content/2047";
const attachment = "https://ylbzj.hebei.gov.cn/cms/upload/9274f303-3e50-4c22-be4a-c55d89c17119.xlsx";
const digest = "1cef094c66286fcb1a247a08ec9912f571dab824435e287208e286883fedcd7b";
const sheetName = "人工关节";
const headers = ["序号", "产品系统编码", "产品系统类型", "关节系统类别", "产品名称", "申报企业", "中选价格"];

export const firstJointSystemParserVersion = "joint-first-system-xlsx/1";

export function validateFirstJointManifest(manifest: {
  source: PriceSource; region: string; effective_from: string | null; service_fee_basis: string; supply?: unknown;
}) {
  const { source, region, effective_from, service_fee_basis, supply } = manifest;
  if (source.publisher !== issuer || source.notice_url !== notice || source.attachment_url !== attachment ||
      source.sha256 !== digest || source.sheet_name !== sheetName || region !== "河北省" || effective_from !== "2022-04-30" ||
      service_fee_basis !== "含伴随服务费" || source.procurement_scope || source.local_award_reference || supply) {
    throw new Error("首轮系统价须使用已核验的河北供应清单、执行日期和计价口径");
  }
}

export function readFirstJointSystemSheet(attachment: Buffer) {
  if (attachment.length < 4 || attachment.readUInt32LE(0) !== 0x04034b50) throw new Error("首轮供应清单须为 XLSX");
  const sheet = read(attachment, { type: "buffer", sheets: sheetName, cellHTML: false }).Sheets[sheetName];
  if (sheet?.A1?.v !== "国家组织人工关节类中选供应品种清单" ||
      !headers.every((label, column) => sheet[utils.encode_cell({ r: 1, c: column })]?.v === label)) {
    throw new Error("无法识别首轮供应清单的系统价表头");
  }
  return { sheet, headerRows: [1, 2], productColumn: "E", applicantColumn: "F" };
}

export function readFirstJointSystemRow(sheet: WorkSheet, row: number) {
  const systemCode = sheet[`B${row}`]?.v;
  const systemType = sheet[`C${row}`]?.v;
  const category = sheet[`D${row}`]?.v;
  if (typeof systemCode !== "string" || !/^GH\d{10}$/.test(systemCode) ||
      typeof category !== "string" || !(
        systemType === "初次全膝" && category === "膝关节" ||
        systemType === "初次全髋" && ["合金-聚乙烯类", "陶瓷-聚乙烯类", "陶瓷-陶瓷类"].includes(category)
      )) {
    throw new Error(`所选位置 ${sheetName}!G${row} 缺少有效的首轮系统编码或类别`);
  }
  const award: NonNullable<PriceSource["system_award"]> = {
    round_id: "GH-HD2021-1", system_code: systemCode, system_type: systemType, category
  };
  const rawAmount = sheet[`G${row}`]?.v;
  const amount = typeof rawAmount === "string" && /^\d{1,10}(?:\.\d{1,2})?$/.test(rawAmount)
    ? Number(rawAmount) : rawAmount;
  return { award, amount };
}
