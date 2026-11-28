import type { CatalogSpecification } from "../../contracts/catalog-v1.d.ts";
import type { WebAuthorityRecords, WebInsuranceClassification } from "../../contracts/catalog-web-v1.d.ts";

const categoryCode = "C0344011071414501884";
const classification = "骨、软骨及软组织材料/髋关节置换植入材料/股骨柄/人工关节类/合金/初次/骨水泥型/无涂层/一体式";
const genericName = "股骨柄（初次/一体式）";
const company = "天津正天医疗器械有限公司";
// This published procurement release identifies historical NHSA codes at the specification row.
export const historicalInsuranceSource = "https://hbyxjzcg.cn/upload/202412/24/202412241015272073.xlsx";
const registration = "国械注准20173130995";
const release = "20261120";
const namespace = "gh-hd2024-1";
const model = "GB-6";
const nhsaDetail = new URL("https://code.nhsa.gov.cn/hc/stdYgbData/toHcList2.html");
nhsaDetail.search = new URLSearchParams({
  specificationCode: categoryCode, releaseVersion: release, catalogname: classification, companyName: company
}).toString();

// Crosswalk verified against the NHSA versioned product rows and the published
// supply specifications. A model name or the former supply code alone is insufficient.
const rows = [
  { key: "7d1c8d5a-da96-11e9-953f-fa163e0a8baf", specification: "125mm", nhsaCode: "C03440110714145018840000011",
    nhsaRow: 11 },
  { key: "7d1cd76c-da96-11e9-953f-fa163e0a8baf", specification: "148mm", nhsaCode: "C03440110714145018840000012",
    nhsaRow: 12 },
  { key: "7d1cc992-da96-11e9-953f-fa163e0a8baf", specification: "150mm", nhsaCode: "C03440110714145018840000013",
    nhsaRow: 13 },
  { key: "7d1c918a-da96-11e9-953f-fa163e0a8baf", specification: "152mm", nhsaCode: "C03440110714145018840000014",
    nhsaRow: 14 },
  { key: "7d1c83c1-da96-11e9-953f-fa163e0a8baf", specification: "154mm", nhsaCode: "C03440110714145018840000015",
    nhsaRow: 15 }
];

const insuranceBinding = (row: typeof rows[number]) =>
  ({ namespace, value: row.key, model, specification: row.specification, registration, company });

export function findOfficialCompanyProducts(name: string, exact = true) {
  const matches = exact ? name === company : company.toLowerCase().includes(name.toLowerCase());
  return matches ? rows.map(insuranceBinding) : [];
}

export const officialInsuranceBindings = rows.map(row => ({ ...insuranceBinding(row), code: row.nhsaCode }));

export function findOfficialInsuranceCode(code: string) {
  const row = rows.find(entry => entry.nhsaCode === code);
  return row ? insuranceBinding(row) : null;
}

const recordSource = (row: typeof rows[number]) => ({
  url: nhsaDetail.href, title: "国家医保局医用耗材库 · 规格型号查看",
  location: `批次 ${release} · 第 1 页第 ${row.nhsaRow} 行 · ${row.nhsaCode}`
});

export const officialClassificationBindings = rows.map(row => ({
  ...insuranceBinding(row), code: row.nhsaCode,
  classification: {
    aggregate_code: categoryCode, category_code: categoryCode.slice(0, 7), path: classification,
    generic_name: genericName, generic_code: null, version: release, source: recordSource(row)
  } satisfies WebInsuranceClassification
}));

export function officialArchiveRecords(specification: CatalogSpecification | null): WebAuthorityRecords {
  const records: WebAuthorityRecords = { nhsa: [], nmpa: [] };
  if (!specification || specification.key.namespace !== namespace || specification.model !== model ||
      !specification.identifiers.some(id => id.scheme === "registration_number" && id.value === registration &&
        !id.via_component && id.evidence.length > 0)) return records;

  const matched = rows.find(row => row.key === specification.key.value && row.specification === specification.specification);
  if (!matched) return records;
  records.nhsa.push({
    code: matched.nhsaCode, classification_code: categoryCode, classification,
    aggregate_code: categoryCode, category_code: categoryCode.slice(0, 7),
    insurance_name: genericName, product_name: "髋关节假体-股骨柄",
    company, registration, model: specification.model, specification: matched.specification,
    release_version: release,
    source: recordSource(matched)
  });
  return records;
}
