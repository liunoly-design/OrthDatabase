import type { CatalogSpecification } from "../../contracts/catalog-v1.d.ts";
import type { WebAuthorityRecords } from "../../contracts/catalog-web-v1.d.ts";

const categoryCode = "C0344011071414501884";
const classification = "骨、软骨及软组织材料/髋关节置换植入材料/股骨柄/人工关节类/合金/初次/骨水泥型/无涂层/一体式";
const company = "天津正天医疗器械有限公司";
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
    nhsaRow: 11, di: "06921814258644", manufacturerReference: "C25810125", nmpaKey: "13cb40c7-1482-48c6-b89d-fc4d92346250" },
  { key: "7d1cd76c-da96-11e9-953f-fa163e0a8baf", specification: "148mm", nhsaCode: "C03440110714145018840000012",
    nhsaRow: 12, di: "06921814258651" },
  { key: "7d1cc992-da96-11e9-953f-fa163e0a8baf", specification: "150mm", nhsaCode: "C03440110714145018840000013",
    nhsaRow: 13, di: "06921814258668" },
  { key: "7d1c918a-da96-11e9-953f-fa163e0a8baf", specification: "152mm", nhsaCode: "C03440110714145018840000014",
    nhsaRow: 14, di: "06921814258675" },
  { key: "7d1c83c1-da96-11e9-953f-fa163e0a8baf", specification: "154mm", nhsaCode: "C03440110714145018840000015",
    nhsaRow: 15, di: "06921814268520", manufacturerReference: "C25810154", nmpaKey: "5fe74b47-ef2d-4fd8-9335-974595d327bf" }
];

const insuranceBinding = (row: typeof rows[number]) =>
  ({ namespace, value: row.key, model, specification: row.specification, registration });

export function findOfficialCompanyProducts(name: string, exact = true) {
  const matches = exact ? name === company : company.toLowerCase().includes(name.toLowerCase());
  return matches ? rows.map(insuranceBinding) : [];
}

export function findOfficialInsuranceCode(code: string) {
  const row = rows.find(entry => entry.nhsaCode === code);
  return row ? insuranceBinding(row) : null;
}

export function officialArchiveRecords(specification: CatalogSpecification | null): WebAuthorityRecords {
  const records: WebAuthorityRecords = { nhsa: [], nmpa: [] };
  if (!specification || specification.key.namespace !== namespace || specification.model !== model ||
      !specification.identifiers.some(id => id.scheme === "registration_number" && id.value === registration &&
        !id.via_component && id.evidence.length > 0)) return records;

  const matched = rows.find(row => row.key === specification.key.value && row.specification === specification.specification);
  if (!matched) return records;
  records.nhsa.push({
    code: matched.nhsaCode, classification_code: categoryCode, classification,
    insurance_name: "股骨柄（初次/一体式）", product_name: "髋关节假体-股骨柄",
    company, registration, model: specification.model, specification: matched.specification,
    release_version: release,
    source: { url: nhsaDetail.href, title: "国家医保局医用耗材库 · 规格型号查看",
      location: `批次 ${release} · 第 1 页第 ${matched.nhsaRow} 行 · ${matched.nhsaCode}` }
  });
  if (!matched.nmpaKey) return records;
  const nmpaDetail = `https://udi.nmpa.gov.cn/showDetailCX.html?deviceRecordKey=${matched.nmpaKey}`;
  if (specification.identifiers.some(id => id.scheme === "udi_di" && id.value === matched.di &&
      id.evidence.some(source => source.url === nmpaDetail))) {
    records.nmpa.push({
      di: matched.di, issuer: "GS1", product_name: "髋关节假体", model_specification: `${matched.specification},GB-6`,
      manufacturer_reference: matched.manufacturerReference ?? null, nmpa_classification_code: "13-04-01",
      registration, registrant: company, registrant_credit_code: "91120110746653833R", package_quantity: 1,
      di_publication_date: "2020-08-20", version: "6", version_date: "2022-10-28",
      source: { url: nmpaDetail, title: "国家药监局 UDI 数据库 · 产品详情",
        location: "产品标识基本信息 · 注册信息 · 版本信息" }
    });
  }
  return records;
}
