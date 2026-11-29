import { dossierFields, dossierTabs } from "./catalog-dossier-fields.ts";

export type NhsaKind = "summary" | "history";
export type NhsaFormat = "pdf" | "xlsx";
export type NhsaStatus = "unlinked" | "file_pending" | "failed" | "classification";

interface Rule {
  field: string;
  label: string;
  placement: string;
  headings: string[];
}

const field = (field: string, label: string, placement: string, ...headings: string[]): Rule =>
  ({ field, label, placement, headings });

const classificationField = (key: keyof typeof dossierFields.insuranceClassification) =>
  `发布已核分类后 → ${dossierTabs.insurance} · ${dossierFields.insuranceClassification[key]}`;
const classification = classificationField("path");
const historical = `确认适用品规后 → ${dossierTabs.insurance} · 历史编码 · ${dossierFields.history.code}`;
const evidence = "采集记录详情 · 来源证据";
const categories = [
  field("category_1", "一级分类", classification, "一级分类", "一级分类（学科、品类）"),
  field("category_2", "二级分类", classification, "二级分类", "二级分类（用途、品目）"),
  field("category_3", "三级分类", classification, "三级分类", "三级分类（部位、功能、品种）")
];

export const nhsaMappings = {
  summary: {
    kind: "summary", namespace: "nhsa.public-classification", revision: "nhsa.public-classification/2", format: "pdf",
    supportedFrom: "20261120",
    length: 20, code: "summary_code", name: "generic_name", category: "category_1",
    requiredColumns: ["summary_code", "category_1", "generic_name", "generic_code"],
    target: "医保分类汇总 · 20 位",
    rules: [
      field("summary_code", "医保 20 位汇总码", classificationField("aggregate"), "耗材代码", "耗材编码", "医保20位汇总编码"),
      ...categories,
      field("generic_category", "医保通用名分类", classification, "医保通用名分类", "通用名分类"),
      field("material", "耗材材质", evidence, "耗材材质", "医保材质"),
      field("characteristic", "规格特征", evidence, "规格（特征、参数）", "规格特征"),
      field("generic_code", "医保通用名编号", classificationField("genericCode"), "医保通用名编号", "通用名编号"),
      field("generic_name", "医保通用名", classificationField("name"), "医保通用名", "通用名"),
      field("insurance_company", "医保耗材企业", evidence, "耗材企业", "耗材企业名称")
    ]
  },
  history: {
    kind: "history", namespace: "hubei.supply-historical", revision: "hubei.supply-historical/1", format: "xlsx",
    supportedFrom: "20241115",
    length: 27, code: "historical_code", name: "product_name", category: "category_2",
    requiredColumns: ["historical_code", "product_name", "category_2"],
    target: "历史品规 · 27 位 · 待关联",
    rules: [
      field("historical_code", "历史医保编码", historical, "国家医保编码（27位）", "医保编码（27位）", "历史医保码"),
      field("previous_code", "原历史医保编码", historical, "原国家医保编码（27位）", "原医保编码（27位）"),
      field("product_name", "单件产品名称", evidence, "国家医用耗材代码单件产品名称", "单件产品名称", "部件产品名称"),
      ...categories,
      field("generic_name", "医保通用名", evidence, "医保通用名"),
      field("material", "医保材质", evidence, "医保材质", "耗材材质"),
      field("characteristic", "医保规格特征", evidence, "医保规格"),
      field("specification", "规格", evidence, "规格", "产品规格"),
      field("model", "型号", evidence, "型号", "产品型号"),
      field("source_di", "原表 UDI 线索", "治理核验 · 原表 DI", "药监UDI码", "UDI-DI", "UDI"),
      field("udi_detail_url", "产品标识官方详情链接", evidence, "产品标识官方详情链接", "药监UDI公示详情链接"),
      field("package_scope", "UDI 包装范围", evidence, "UDI包装范围"),
      field("package_quantity", "最小销售单元内使用单元数", evidence, "最小销售单元内使用单元数量", "最小销售单元内使用单元数"),
      field("registration_number", "原表注册证号", "治理核验 · 原表证号", "注册证号", "医疗器械注册证号"),
      field("source_specification", "来源规格型号编号", evidence, "规格型号编号"),
      field("source_component", "来源部件编号", evidence, "部件编号"),
      field("source_goods", "来源商品标识", evidence, "GOODS_ID"),
      field("source_award", "原表中选状态", evidence, "是否中选部件"),
      field("source_processing", "原表数据处理标记", evidence, "数据处理")
    ]
  }
} as const;

type NhsaMapping = (typeof nhsaMappings)[NhsaKind];

export function mappingForRelease(kind: NhsaKind, input: string) {
  if (!/^(?:\d{8}|\d{4}-\d{2}-\d{2})$/.test(input)) return null;
  const version = input.replaceAll("-", "");
  const date = `${version.slice(0, 4)}-${version.slice(4, 6)}-${version.slice(6)}`;
  const instant = new Date(date);
  if (!Number.isFinite(instant.valueOf()) || instant.toISOString().slice(0, 10) !== date) return null;
  const mapping = nhsaMappings[kind];
  return version >= mapping.supportedFrom ? { version, mapping } : null;
}

export type NhsaColumn = {
  heading: string;
  position: string;
  target: string | null;
  label: string | null;
  placement: string | null;
  issue?: string;
};
export type NhsaLocation = { sheet?: string; page?: number; row: number };
export type ProductEvidence = { row: number; applicant: string | null; registrant: string | null; applicantCell: string | null; registrantCell: string | null };
export type SourceRow = {
  location: NhsaLocation;
  raw: (string | null)[];
  product?: ProductEvidence;
  issues?: string[];
};

const normalizeHeading = (value: string) => value.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
export const normalizeSearch = (value: string) => value.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();

export function mapColumns({ rules }: NhsaMapping, headings: { title: string; position: string }[]): NhsaColumn[] {
  const columns = headings.map(({ title, position }) => {
    const rule = rules.find(({ headings }) => headings.some((alias) => normalizeHeading(alias) === normalizeHeading(title)));
    return { heading: title, position, target: rule?.field ?? null, label: rule?.label ?? null, placement: rule?.placement ?? null };
  });
  const counts = new Map<string, number>();
  for (const { target } of columns) if (target) counts.set(target, (counts.get(target) ?? 0) + 1);
  return columns.map((column) => column.target && counts.get(column.target)! > 1
    ? { ...column, placement: null, issue: "多个原始列指向同一字段，需人工核验" }
    : column);
}

export function rowProjection(mapping: NhsaMapping, columns: NhsaColumn[], row: SourceRow, checksumIssue: string | null) {
  const { kind } = mapping;
  const values = new Map<string, string>();
  const blanks = new Set<string>();
  const issues = [...(row.issues ?? []), ...columns.filter((column) => column.issue).map((column) => `${column.heading}：${column.issue}`)];
  for (const [index, column] of columns.entries()) {
    if (!column.target || column.issue) continue;
    const raw = row.raw[index];
    if (raw === undefined) continue;
    const value = raw?.trim();
    if (!value) blanks.add(column.target);
    else if (value.startsWith("=")) issues.push(`列「${column.heading}」为公式，请核验原格输入`);
    else values.set(column.target, value);
  }
  const codePattern = kind === "summary" ? /^C\d{19}$/ : /^C\d{26}$/;
  const code = values.get(mapping.code) ?? "";
  const alternate = values.get("previous_code") ?? "";
  if (!codePattern.test(code)) issues.push(`缺失或无效的 ${mapping.length} 位医保编码`);
  if (alternate && !codePattern.test(alternate)) issues.push("原历史医保编码不是 27 位");
  const name = values.get(mapping.name) ?? null;
  const pairedBlank = kind === "summary" && blanks.has("generic_name") && blanks.has("generic_code");
  if (!name && !pairedBlank) issues.push(kind === "summary" ? "医保通用名缺失" : "缺失名称");
  if (!values.get(mapping.category)) issues.push("缺失分类");
  if (kind === "summary" && !pairedBlank) {
    const number = values.get("generic_code");
    if (!number) issues.push("医保通用名编号缺失");
    else if (!/^\d{6}$/.test(number)) issues.push("医保通用名编号格式异常");
  }
  if (kind === "summary" && codePattern.test(code)) {
    const ranges = [[1, 3, "category_1"], [3, 5, "category_2"], [5, 7, "category_3"],
      [7, 10, "generic_category"], [10, 12, "material"], [12, 15, "characteristic"]] as const;
    for (const [start, end, key] of ranges) {
      if (!values.get(key)?.startsWith(code.slice(start, end) + "-")) issues.push(`列「${columns.find((column) => column.target === key)?.heading ?? key}」与汇总码不一致`);
    }
  }
  const status: NhsaStatus = issues.length ? "failed" : checksumIssue ? "file_pending" : kind === "history" ? "unlinked" : "classification";
  if (checksumIssue) issues.push(checksumIssue);
  const company = values.get("insurance_company") ?? (row.product?.registrant || row.product?.applicant || null);
  const category = values.get(mapping.category) ?? null;
  const model = [values.get("model"), values.get("specification"), kind === "summary" ? values.get("characteristic") : null].filter(Boolean).join(" ");
  const search = [...values.values(), row.product?.applicant ?? "", row.product?.registrant ?? ""].map(normalizeSearch).join(" ");
  return {
    code: codePattern.test(code) ? code : null, alternate_code: codePattern.test(alternate) ? alternate : null,
    category, name, company, model, status, issues, search_text: search, location: row.location,
    association_fields: kind === "history" ? Object.fromEntries(
      ["source_di", "model", "specification", "registration_number", "characteristic",
        "source_component", "udi_detail_url", "package_scope", "package_quantity"]
        .flatMap(field => values.has(field) ? [[field, values.get(field)]] : [])
    ) : {},
    raw: row.raw, product_evidence: row.product ?? null
  };
}
