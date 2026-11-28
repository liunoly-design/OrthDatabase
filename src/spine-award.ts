import { read, utils, type WorkSheet } from "xlsx";
import type { PriceSource } from "../contracts/price-v1.d.ts";

export const spineAwardParserVersion = "spine-first-results/1";

const national = "https://hc.tjmpc.cn:10128/public/show14403.html";
const beijing = "https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202304/";
const localNotice = beijing + "t20230424_3065588.html";
const cement = "脊柱用骨水泥";
const included = "含伴随服务费";
const excluded = "不含伴随服务费";
const componentFeeBasis = "不含组套伴随服务费";
const noFee = "骨水泥无伴随服务费";

const sources = {
  national: {
    notice: national, url: national, publisher: "国家组织高值医用耗材联合采购办公室",
    digest: "4667eeb5dbfbba906d48f1ebf726d6337bed0a16e97eae2caee733e1b1869e0f",
    sheet: "国采正式结果附件", format: "html", region: "全国", effective: null, announced: "2022-09-30",
    subject: "kit_category", product: "B", applicant: "D", lastColumn: "F",
    headers: { A1: "序号", B1: "产品系统类别", C1: "竞价单元", D1: "申报企业",
      E1: "医疗器械注册人", F1: "中选价格（元）" }
  },
  systems: {
    notice: localNotice, url: beijing + "P020230424534360026651.xlsx", publisher: "北京市医药集中采购服务中心",
    digest: "a903e744db0081d61be9439da99fb4c1da1561a1f84786ed27bb4f61589a2286",
    sheet: "中选组套", format: "xlsx", region: "北京市", effective: "2023-04-24", announced: "2023-04-24",
    subject: "kit", product: "E", applicant: "G", lastColumn: "K",
    headers: { A1: "产品系统编码", B1: "系统类别", E1: "产品系统名称", G1: "申报企业",
      H1: "中选系统申报价格含伴随服务（竞价产品系统）", I1: "中选系统申报价格（竞价产品系统）",
      K1: "部件不齐全钉棒（板）系统不具备的部件" }
  },
  components: {
    notice: localNotice, url: beijing + "P020230424534360166668.xlsx", publisher: "北京市医药集中采购服务中心",
    digest: "48ede20cc299c750e0aa3167dadcb39513492bc0adc47cf109d2847779cc954a",
    sheet: "中选部件", format: "xlsx", region: "北京市", effective: "2023-04-24", announced: "2023-04-24",
    subject: "component", product: "L", applicant: "H", lastColumn: "AC",
    headers: { B1: "产品系统编码", C1: "系统类别", H1: "申报企业", K1: "部件编号（部件唯一标识）",
      L1: "部件产品名称", M1: "中选部件价格", X1: "脊柱用骨水泥包装规格", AC1: "是否中选部件" }
  }
} as const;

function profile(source: PriceSource) {
  const column = source.price_cell.replace(/\d+$/, "");
  switch (column) {
    case "F": return { ...sources.national, feeBasis: included };
    case "H": return { ...sources.systems, feeBasis: included };
    case "I": return { ...sources.systems, feeBasis: excluded };
    case "M": return { ...sources.components, feeBasis: componentFeeBasis };
    default: return null;
  }
}

export function isSpineAward(source: PriceSource) {
  return profile(source) !== null;
}

export function validateSpineManifest(manifest: {
  source: PriceSource; region: string; effective_from: string | null; service_fee_basis: string;
  supply?: unknown; change?: unknown;
}) {
  const { source, region, effective_from, service_fee_basis, supply, change } = manifest;
  const expected = profile(source);
  if (!expected || source.publisher !== expected.publisher || source.notice_url !== expected.notice ||
      source.attachment_url !== expected.url || source.sha256 !== expected.digest || source.sheet_name !== expected.sheet ||
      source.attachment_format !== expected.format || region !== expected.region || effective_from !== expected.effective ||
      service_fee_basis !== expected.feeBasis || source.procurement_scope || source.local_award_reference || supply || change) {
    throw new Error("脊柱首轮须使用已核验的正式结果、计价列和公布及执行口径");
  }
}

export function readSpineAwardSheet(source: PriceSource, attachment: Buffer) {
  const expected = profile(source)!;
  const workbook = expected.format === "html"
    ? read(attachment.toString("utf8"), { type: "string", cellHTML: false })
    : read(attachment, { type: "buffer", sheets: expected.sheet, cellHTML: false });
  const sheet = workbook.Sheets[workbook.SheetNames.find(name => expected.format === "html" || name === expected.sheet) ?? ""];
  if (!sheet || !Object.entries(expected.headers).every(([cell, label]) =>
    String(sheet[cell]?.v).replace(/\s+/g, "") === label)) {
    throw new Error("无法识别脊柱首轮正式结果表头");
  }
  return { sheet, headerRows: [1], productColumn: expected.product, applicantColumn: expected.applicant,
    lastColumn: utils.decode_col(expected.lastColumn) };
}

export function readSpineAwardRow(sheet: WorkSheet, source: PriceSource) {
  const expected = profile(source)!;
  const row = source.row_number;
  const get = (column: string): unknown => sheet[column + row]?.v;
  const invalid = (reason: string): never => {
    throw new Error(`${source.sheet_name}!${source.price_cell} ${reason}`);
  };
  let amount = get(source.price_cell.replace(/\d+$/, ""));
  const category = get(expected.subject === "component" ? "C" : "B");
  let unit: "元/套" | "元/包" | "元/个" = "元/套";
  let qualification: string | undefined;
  let subject_code: string | undefined;
  let parent_system_code: string | undefined;
  let bidding_group: string | undefined;
  if (expected.subject === "kit_category") {
    const group = get("C");
    if (!Number.isSafeInteger(get("A")) || typeof group !== "string" || !/^[ABC]$/.test(group)) {
      invalid("不是有效的正式中选明细行");
    }
    bidding_group = String(group);
    if (typeof amount === "string") {
      const annotated = /^(\d+)元[（(]([^）)]+)[）)]$/.exec(amount.trim());
      if (!annotated) return invalid("价格原文无法解析");
      amount = Number(annotated[1]);
      qualification = annotated[2];
    }
    if (category === cement) {
      if (!qualification || !/^\d+(?:\.\d+)?g$/.test(qualification)) invalid("缺少骨水泥包装规格");
      unit = "元/包";
    } else if (qualification && !qualification.startsWith("不含")) invalid("无法确认组套缺项");
  } else if (expected.subject === "kit") {
    const code = get("A");
    if (typeof code !== "string" || !/^GH\d{10}$/.test(code)) return invalid("不是有效的中选系统明细行");
    if (category === cement) return invalid("骨水泥包装规格及单价以中选部件目录为准");
    subject_code = code;
    const missing = get("K");
    if (typeof missing === "string" && missing.trim()) qualification = missing.trim();
  } else {
    const code = get("K");
    const parent = get("B");
    if (get("AC") !== "招标范围内-投标-中标" || typeof code !== "string" || !code.trim() ||
        typeof parent !== "string" || !/^GH\d{10}$/.test(parent)) {
      return invalid("该位置不是当前系统的中选部件价");
    }
    subject_code = code;
    parent_system_code = parent;
    unit = "元/个";
    if (category === cement) {
      const pack = get("X");
      if (typeof pack !== "string" || !/^\d+(?:\.\d+)?g\/包$/.test(pack)) return invalid("缺少骨水泥包装规格");
      qualification = pack;
      unit = "元/包";
    }
  }
  if (typeof category !== "string" || !category.trim()) return invalid("缺少产品系统类别");
  const award: NonNullable<PriceSource["spine_award"]> = {
    subject_kind: expected.subject, category, unit, announced_on: expected.announced,
    ...(bidding_group ? { bidding_group } : {}),
    ...(qualification ? { qualification } : {}),
    ...(subject_code ? { subject_code } : {}),
    ...(parent_system_code ? { parent_system_code } : {})
  };
  return { amount, award, feeBasis: category === cement ? noFee : expected.feeBasis };
}
