import type { SportsAward } from "../contracts/price-v1.d.ts";
import { sha256 } from "./attachments.ts";
import type { Candidate, OriginalRow } from "./price-store.ts";

import { sportsRound } from "./sports-procurement.ts";
export const sportsPriceParserVersion = "sports-award/1";

const platform = "https://hc.tjmpc.cn:10128";
const national = {
  publisher: "国家组织高值医用耗材联合采购办公室",
  notice: "关于公布国家组织人工晶体类及运动医学类医用耗材集中带量采购中选结果的通知",
  noticeUrl: platform + "/public/show14424.html",
  announced: "2023-12-13", effective: null, region: "全国", format: "docx"
} as const;

export const sportsSources = {
  award: {
    ...national, basis: "national_category", attachment: "附件1 正式中选结果",
    url: platform + "/upload/202312/13/202312131741021926.docxn",
    digest: "33e6059b52f1577c2c158f30cc456c1c99810e04f004ac623d2ee3f3fcb5aa12"
  },
  supply: {
    ...national, basis: "national_supply", attachment: "附件2 中选产品供应清单",
    url: platform + "/upload/202312/13/202312131741245146.docxn",
    digest: "52cf7d6746fa883eff9501f4b49c47be8e6169f04617f3f56d312cb31d286ff9"
  },
  shenzhen: {
    publisher: "深圳市医疗保障局", region: "广东省深圳市",
    notice: "深圳市医疗保障局关于做好国家组织人工晶体类及运动医学类医用耗材集中带量采购和使用工作的通知",
    noticeUrl: "https://hsa.sz.gov.cn/gkmlpt/content/11/11388/post_11388193.html?jump=true",
    announced: "2024-06-26", effective: "2024-05-31", end: "2026-05-31", format: "xlsx",
    basis: "local_component", attachment: "附件4 中选供应清单",
    url: "https://hsa.sz.gov.cn/attachment/1/1458/1458231/11388193.xlsx",
    digest: "5267bcd8eddb9a3fbbd045f9a6d26fb788acfb9f0e367c4eae900d7988ae7aca"
  },
  qinghai: {
    publisher: "青海省医疗保障局", region: "青海省",
    notice: "青海省医疗保障局关于执行国家组织人工晶体类和运动医学类医用耗材集中带量采购中选结果的通知",
    noticeUrl: "https://ybj.qinghai.gov.cn/2024-04/30/c_1130137361.htm",
    announced: "2024-04-30", effective: "2024-05-15", end: "2026-05-15", format: "xlsx",
    basis: "local_component", attachment: "附件2 中选产品供应清单",
    url: "https://ybj.qinghai.gov.cn/download/20240506/rgjtyyhccgqd.xlsx",
    digest: "20e1f12dcddf9083bcf5d666772d1c20ac66d9f8832b9cdf72060fc4f41f94cd"
  },
  jiangsu: {
    publisher: "江苏省医疗保障局", region: "江苏省",
    notice: "关于新增国家组织集中带量采购中选产品有关事项的通知",
    noticeUrl: "https://ybj.jiangsu.gov.cn/art/2025/1/20/art_73935_11478375.html",
    announced: "2025-01-20", effective: "2025-01-24", format: "pdf",
    basis: "local_supplement", attachment: "附件3 运动医学增补产品清单",
    url: "https://ybj.jiangsu.gov.cn/module/download/downfile.jsp?classid=0&filename=0157cf8ac5d54f93b3cf6267c4a8d3b5.pdf",
    digest: "8c78c9d7949aa23fe8995f846f7c75076d6e07ef5b03c4163768d7e16971ed75"
  }
} as const;

type Source = (typeof sportsSources)[keyof typeof sportsSources];

export const sportsCategories = /^(?:(?:钛合金|PEEK|可吸收|全缝线)带线锚钉|(?:钛合金|PEEK|可吸收)(?:免打结锚钉|界面固定钉)|软组织固定钉|(?:不)?可调式固定板|修复用缝线|人工韧带|半月板修复(?:缝合耗材|双针耗材)|人工合成骨|异种骨)(?:[（(].*)?$/;
const amountPattern = /^(\d{1,10}(?:\.\d{1,2})?)(?:元\/?\(([0-9]+(?:\.[0-9]+)?)cm³\))?$/;
const feeBasis = "原表未单列伴随服务金额";

function priceAmount(raw: string) {
  const match = raw.match(amountPattern);
  if (!match || Number(match[1]) <= 0 || (match[2] && Number(match[2]) <= 0)) throw new Error("金额列未提供可单独核验的中选价格");
  return { amount: Number(match[1]).toFixed(2), volume: match[2] ?? null, unit: match[2] ? `元/${match[2]} cm³` : "元" };
}

function priceCandidate(source: Source, header: OriginalRow, row: OriginalRow, location: string, column: string,
  product_system: string, applicant: string, raw: string, detail: Partial<SportsAward>): Candidate {
  const { amount, volume, unit } = priceAmount(raw);
  const price_cell = column + row.number;
  const price_id = "aj_" + sha256(JSON.stringify([source.noticeUrl, source.url, source.digest, location, price_cell])).slice(0, 32);
  const coverage = source.region === "全国" ? "全国联采办公告" : source.region + "参与本轮集采的医疗机构";
  const sports_award: SportsAward = {
    basis: source.basis, category: product_system, category_number: null, bidding_group: null,
    registrant: "", registration: null, product_code: null, model: null,
    amount_text: raw, volume_cm3: volume, unit, pack_quantity: null, configurations: [],
    source_version: source.announced, coverage, effective_to: "end" in source ? source.end : null,
    ...detail
  };
  return {
    price_id, source_price_id: price_id, product_system, applicant, amount,
    region: source.region, effective_from: source.effective, service_fee_basis: feeBasis,
    original_rows: [header, row], governance: null, change: null,
    source: {
      publisher: source.publisher, notice_title: source.notice, notice_url: source.noticeUrl,
      attachment_title: source.attachment, attachment_url: source.url, attachment_format: source.format, sha256: source.digest,
      sheet_name: location, row_number: row.number, price_cell, sports_award,
      ...(source.region === "全国" ? {} : {
        procurement_scope: { round_id: sportsRound, tier: "provincial", announced_on: source.announced, coverage }
      })
    }
  };
}

export function readNationalSportsRow(kind: "award" | "supply", header: OriginalRow, row: OriginalRow) {
  const [number, category, group, applicant, registrant, amount] = row.cells;
  const expected = kind === "award" ? ["申报企业", "医疗器械注册人"] : ["申报企业名称", "医疗器械人"];
  if (header.cells.join("|") !== ["产品类别序号", "申报产品类别", "竞价单元", ...expected, "申报产品类别中选价格（元）"].join("|")) {
    throw new Error("原表未提供可验证的正式中选价格表头");
  }
  if (!/^(?:1[2-9]|2\d|3[01])$/.test(number) || !sportsCategories.test(category)) throw new Error("该条不是运动医学条目");
  if (!/^[AB]$/.test(group) || !applicant || !registrant) throw new Error("竞价单元、申报企业或注册人缺失");
  return priceCandidate(sportsSources[kind], header, row, "表 1", "F", category, applicant, amount, {
    category, category_number: number, bidding_group: group, registrant
  });
}

export const sportsSpecSheet = "规格型号信息";

export function readRegionalSportsRow(kind: "shenzhen" | "qinghai", header: OriginalRow, row: OriginalRow, specRows: OriginalRow[]) {
  const priceIndex = kind === "shenzhen" ? 13 : 14;
  if (header.cells[priceIndex] !== "中选部件价格" || header.cells[priceIndex - 1] !== "是否中选部件" ||
      header.cells[priceIndex - 2] !== "毫升/立方厘米") {
    throw new Error("原表未提供可验证的中选部件价格列");
  }
  const [,,applicant, category, code, product] = row.cells;
  const registrant = row.cells[8];
  const registration = row.cells[kind === "shenzhen" ? 9 : 10];
  if (!sportsCategories.test(category)) throw new Error("该条不是运动医学条目");
  if (row.cells[priceIndex - 1] !== "招标范围内-中选") throw new Error("原表未标记为正式中选部件");
  if (![applicant, code, product, registrant, registration].every(Boolean)) throw new Error("部件标识、证号或企业不完整");
  const volume = row.cells[priceIndex - 2] ?? "";
  if (volume && (!["人工合成骨", "异种骨"].includes(category) || !/^\d+(?:\.\d+)?$/.test(volume) || Number(volume) <= 0)) {
    throw new Error("体积栏无法确认是运动医学产品的立方厘米");
  }
  const configurations = specRows.filter(({ cells }) => cells[1] === code && cells[15] === registration)
    .map(({ number, cells }) => ({
      row_number: number, specification_code: cells[4] || null, specification: cells[12] || null, model: cells[13] || null
    }));
  return priceCandidate(sportsSources[kind], header, row, "部件信息", kind === "shenzhen" ? "N" : "O",
    product, applicant, row.cells[priceIndex], {
      category, registrant, registration, product_code: code, configurations,
      volume_cm3: volume || null, unit: volume ? `元/${volume} cm³` : "元"
    });
}

export function readJiangsuSportsRow(header: OriginalRow, row: OriginalRow, page: number) {
  const [, category, product, registration, model, applicant, registrant, amount] = row.cells;
  if (header.cells[7] !== "中选价格（元）" || !sportsCategories.test(category) ||
      ![product, registration, model, applicant, registrant].every(Boolean) || page < 1 || !Number.isInteger(page)) {
    throw new Error("增补清单的页码、价格列或型号证据不完整");
  }
  return priceCandidate(sportsSources.jiangsu, header, row, `PDF 第 ${page} 页`, "H", product, applicant, amount,
    { category, registration, model, registrant, page });
}
