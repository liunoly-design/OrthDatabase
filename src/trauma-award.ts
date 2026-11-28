import { sha256 } from "./attachments.ts";
import type { TraumaAward } from "../contracts/price-v1.d.ts";
import type { Candidate, OriginalRow } from "./price-store.ts";

export const traumaAwardParserVersion = "trauma-award/1";
export const traumaSources = {
  henan: {
    round: "trauma-henan-alliance-2021",
    announced: "2022-03-23",
    effective: "2022-04-01",
    publisher: "青海省医疗保障局",
    notice: "关于执行十二省（区、市）骨科创伤类医用耗材集中带量采购中选结果的通知",
    noticeUrl: "https://ybj.qinghai.gov.cn/2022-03/23/c_1211618646.htm",
    attachment: "附件1 十二省骨科创伤联盟中选后供应产品清单",
    url: "https://ybj.qinghai.gov.cn/1211618646_16480037156591n.xlsx",
    digest: "cee7b5ac2278058a46d8caa994e74a91a8caa7c7af23c22fa800d2c8aa0f4569"
  },
  hebei: {
    round: "trauma-henan-alliance-2021",
    announced: "2022-10-10",
    effective: "2021-11-01",
    publisher: "河北省医疗保障局",
    notice: "河北省医疗保障局关于做好十二省（区、市）骨科创伤类医用耗材集中带量采购中选结果落地实施工作的通知",
    noticeUrl: "https://ylbzj.hebei.gov.cn/content/1699",
    attachment: "承德市医疗保障局公开的十二省骨科创伤联盟中选后供应产品清单",
    url: "https://ylbzj.chengde.gov.cn/module/download/downfile.jsp?classid=0&filename=e151b70414d84292a9c420fd673d67ac.xlsx",
    digest: "28d0ca9c6e95db5edc40a7c2ae0dcff61b952fd8358fee5c5609fdf4e5d536e1"
  },
  renewal: {
    round: "LH-HD2023-12",
    announced: "2024-05-30",
    effective: "2024-06-05",
    publisher: "青海省医疗保障局",
    notice: "关于执行通用介入类、神经外科类等31类医用耗材省际联盟集中带量采购中选结果的通知",
    noticeUrl: "https://ybj.qinghai.gov.cn/2024-05/30/c_1130154523.htm",
    attachment: "附件2 骨科创伤类医用耗材中选产品供应清单及协议量明细",
    url: "https://ybj.qinghai.gov.cn/download/202405030/02.xlsx",
    digest: "f721521457b525db8921fbbb94ff827a7bb21da3da595e2679000baa80946c66"
  }
} as const;

type OfficialSource = (typeof traumaSources)[keyof typeof traumaSources];
type TraumaPrice = Pick<Candidate, "amount" | "product_system" | "applicant" | "service_fee_basis">;

function cell(row: OriginalRow, column: string) {
  const index = [...column].reduce((offset, char) => offset * 26 + char.charCodeAt(0) - 64, 0) - 1;
  return row.cells[index]?.trim() ?? "";
}

function amount(raw: string, zeroAllowed = false) {
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(raw) || (!zeroAllowed && Number(raw) <= 0)) {
    throw new Error("原表没有有效的正式中选部件金额");
  }
  return Number(raw).toFixed(2);
}

function candidate(official: OfficialSource, sheet_name: string, priceColumn: string, row: OriginalRow, header: OriginalRow | undefined,
  facts: TraumaPrice, award: TraumaAward): Candidate {
  const price_cell = priceColumn + row.number;
  const region = official === traumaSources.hebei ? "河北省" : "青海省";
  const source = {
    publisher: official.publisher, notice_title: official.notice, notice_url: official.noticeUrl,
    attachment_title: official.attachment, attachment_url: official.url, attachment_format: "xlsx" as const,
    sha256: official.digest, sheet_name, row_number: row.number, price_cell, trauma_award: award,
    procurement_scope: { tier: "provincial" as const, coverage: region + "参与本轮集采的医疗机构",
      round_id: official.round, announced_on: official.announced }
  };
  const price_id = "aj_" + sha256(JSON.stringify([source.notice_url, source.attachment_url, source.sha256,
    sheet_name, price_cell])).slice(0, 32);
  return {
    ...facts, price_id, source_price_id: price_id, source, region, effective_from: official.effective,
    original_rows: header ? [header, row] : [row], governance: null, change: null
  };
}

export function readTraumaHenanRow(row: OriginalRow, header: OriginalRow, sheet = "中选后供应产品清单",
  official: typeof traumaSources.henan | typeof traumaSources.hebei = traumaSources.henan) {
  const category = cell(row, "B");
  if (!["普通接骨螺钉", "中空（空心）螺钉（非锁定）"].includes(category)) {
    throw new Error("成套中选价格无法拆作部件价");
  }
  const code = cell(row, "A");
  const name = cell(row, "H");
  const registration = cell(row, "F");
  const specification = cell(row, "I");
  const model = cell(row, "J");
  const material = cell(row, "E");
  const manufacturer = cell(row, "K");
  const applicant = cell(row, "L");
  if (![code, name, registration, specification, model, material, manufacturer, applicant].every(Boolean)) {
    throw new Error("原表未提供完整品规、生产企业或产品编码");
  }
  return candidate(official, sheet, "M", row, header, {
    amount: amount(cell(row, "M")), product_system: name, applicant, service_fee_basis: "单独使用螺钉，含伴随服务费"
  }, {
    component_code: code, specification_code: null, registration, specification, model, material, manufacturer,
    category, unit: "元/个", bundled_amount: null, service_amount: null, product_row: null,
    other_fee_basis: "手术消毒费已包含在医疗服务价格中"
  });
}

export function readTraumaRenewalRow(row: OriginalRow, product: OriginalRow, sheet = "规格型号表1", header?: OriginalRow) {
  if (!/^规格型号表[123]$/.test(sheet) || cell(row, "W") !== "招标范围内-中选" ||
      cell(product, "Y") !== "招标范围内-中选") throw new Error("该行未明确标为正式中选部件");
  const code = cell(row, "B");
  const specificationCode = cell(row, "C");
  const registration = cell(row, "M");
  const name = cell(row, "A");
  const specification = cell(row, "J");
  const model = cell(row, "K");
  const material = cell(row, "H");
  const applicant = cell(product, "B");
  const manufacturer = cell(product, "C");
  const category = cell(product, "F");
  if (!code || !/^C\d{26}$/.test(specificationCode) ||
      ![registration, name, specification, model, material, applicant, manufacturer, category].every(Boolean) ||
      code !== cell(product, "D") || registration !== cell(product, "L")) {
    throw new Error("部件编号、医保品规编码及注册证须对应同一原表产品");
  }
  const componentPrice = amount(cell(row, "Y"));
  const total = cell(row, "X") ? amount(cell(row, "X")) : null;
  const service = cell(row, "Z") ? amount(cell(row, "Z"), true) : null;
  if (componentPrice !== amount(cell(product, "AA")) ||
      total !== (cell(product, "Z") ? amount(cell(product, "Z")) : null) ||
      service !== (cell(product, "AB") ? amount(cell(product, "AB"), true) : null)) {
    throw new Error("产品表和规格型号表计价口径有差异");
  }
  return candidate(traumaSources.renewal, sheet, "Y", row, header, {
    amount: componentPrice, product_system: name, applicant,
    service_fee_basis: service === null ? "中选部件价，原表未单列伴随服务金额" : "仅部件价，伴随服务另列"
  }, {
    component_code: code, specification_code: specificationCode, registration, specification, model, material, manufacturer,
    category, unit: "元/个", bundled_amount: total, service_amount: service, other_fee_basis: null, product_row: product.number
  });
}
