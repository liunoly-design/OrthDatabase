import { dossierFields, dossierTabs } from "./catalog-dossier-fields.ts";
import type { WebNmpaRecord, WebSource } from "../contracts/catalog-web-v1.d.ts";

export const udiMapping = "nmpa-udi-json/1";
export const udiIdentifier = /^[A-Za-z0-9+./%$-]{1,100}$/;
export const udiArchiveIdentifier = /^[A-Za-z0-9+./%$*-]{1,100}$/;
export const deviceKeyPattern = /^[A-Za-z0-9.-]{1,100}$/;

type Device = Record<string, unknown>;
const asRecord = (value: unknown): Device | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Device : null;

const field = (device: Device, name: string) => {
  const value = device[name];
  return typeof value === "string" && value.trim() && !/[\x00-\x1f]/.test(value.trim()) ? value.trim() : null;
};
const integer = (value: string | null) => value && /^\d{1,9}$/.test(value) ? Number(value) : null;
const present = (value: unknown) => value != null && value !== "";
const identifier = (device: Device, name: string, pattern = udiIdentifier) => {
  const value = field(device, name);
  return value && pattern.test(value) ? value : null;
};

const udiPlacement = (field: keyof typeof dossierFields.udi) => `${dossierTabs.udi} · ${dossierFields.udi[field]}`;
export const udiFieldPlacement: Record<string, string> = {
  zxxsdycpbs: `UDI-DI 列、${udiPlacement("di")}`,
  cpbsbmtxmc: udiPlacement("issuer"),
  cpmctymc: `产品名称列、${udiPlacement("name")}`,
  ggxh: `品规列、${udiPlacement("model")}`,
  cphhhbh: `厂家编码列、${udiPlacement("reference")}`,
  zczbhhzbapzbh: `注册证号列、${udiPlacement("registration")}`,
  ylqxzcrbarmc: `企业名称列、${udiPlacement("registrant")}`,
  tyshxydm: udiPlacement("credit"),
  flbm: udiPlacement("classification"),
  cpbsfbrq: udiPlacement("publication"),
  zxxsdyzsydydsl: udiPlacement("uses"),
  versionNumber: udiPlacement("version"),
  versionTime: udiPlacement("versionDate"),
  versionStauts: udiPlacement("versionStatus"),
  spmc: udiPlacement("tradeName"),
  packingInfoList: "UDI 档案 · 上级包装",
  packingList: "UDI 档案 · 上级包装"
};

export interface UdiPreflight {
  raw: unknown;
  location: string;
  business: WebNmpaRecord | null;
  issues: string[];
  versionOrder: number | null;
  correctionOrder: number | null;
}

function packaging(device: Device, issues: string[], pattern: RegExp): NonNullable<WebNmpaRecord["packages"]> {
  // Public JSON uses packingInfoList. A selected export from the full ZIP retains the XML element names.
  const fromXml = asRecord(device.packingList)?.packing;
  const values = device.packingInfoList ?? (fromXml ? (Array.isArray(fromXml) ? fromXml : [fromXml]) : []);
  if (!Array.isArray(values)) {
    issues.push("包装字段应为登记数组");
    return [];
  }
  const seen = new Set<string>();
  return values.flatMap((value, index) => {
    const row = asRecord(value);
    const di = row && identifier(row, "bzcpbs", pattern);
    const quantity = row && integer(field(row, "bznhxyjcpbssl"));
    const child_di = row && identifier(row, "bznhxyjbzcpbs", pattern);
    if (!row || !di || seen.has(di) || (present(row.bznhxyjcpbssl) && quantity === null) ||
        (present(row.bznhxyjbzcpbs) && !child_di)) {
      issues.push(`包装第 ${index + 1} 项的 DI、数量或下一级标识无效`);
      return [];
    }
    seen.add(di);
    return [{ di, level: field(row, "cpbzjb"), quantity, child_di }];
  });
}

export function mapUdiDevice(raw: unknown, location: string, source: WebSource,
  deviceKey?: string, archive = false): UdiPreflight {
  const issues: string[] = [];
  const device = asRecord(raw) ?? {};
  const descriptiveField = (name: string) => {
    const value = device[name];
    if (!archive || typeof value !== "string") return field(device, name);
    const text = value.trim();
    return text && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) ? text : null;
  };
  const pattern = archive ? udiArchiveIdentifier : udiIdentifier;
  const di = identifier(device, "zxxsdycpbs", pattern);
  const issuer = field(device, "cpbsbmtxmc");
  const product_name = descriptiveField("cpmctymc");
  const registrant = descriptiveField("ylqxzcrbarmc");
  const version = field(device, "versionNumber");
  const versionOrder = integer(version);
  const correction = field(device, "correctionNumber");
  const correctionOrder = correction === null ? 0 : integer(correction);
  const registration = field(device, "zczbhhzbapzbh");
  const registeredKey = field(device, "deviceRecordKey");
  if (!di) issues.push("最小销售单元 DI 必须为有效文本，无法从数字恢复前导零");
  if (!issuer || !product_name || !registrant) issues.push("缺少码制、产品名称或注册人");
  if (versionOrder === null || correctionOrder === null) issues.push("登记版本或更正序号无效");
  if (!registeredKey || !(archive ? udiArchiveIdentifier : deviceKeyPattern).test(registeredKey) || (deviceKey && deviceKey !== registeredKey)) {
    issues.push("登记版本主键缺失或与官方详情链接不一致");
  }
  const packages = packaging(device, issues, pattern);
  const package_quantity = integer(field(device, "zxxsdyzsydydsl"));
  if (present(device.zxxsdyzsydydsl) && package_quantity === null) issues.push("最小销售单元内使用单元数无效");
  if (di && packages.some(entry => entry.di === di || entry.di === entry.child_di)) {
    issues.push("上级包装标识与最小销售单元或下一级标识冲突");
  }
  const business: WebNmpaRecord | null = di && issuer && product_name && registrant && version ? {
    di, issuer, product_name, registrant, version, registration, package_quantity, packages,
    registrations: [...new Set(registration?.split(/[,，;；、]/u).map(value => value.trim()).filter(Boolean) ?? [])],
    trade_name: descriptiveField("spmc"), model_specification: descriptiveField("ggxh"),
    manufacturer_reference: field(device, "cphhhbh"), nmpa_classification_code: field(device, "flbm"),
    registrant_credit_code: field(device, "tyshxydm"), di_publication_date: field(device, "cpbsfbrq"),
    version_date: field(device, "versionTime"), version_status: field(device, "versionStauts"),
    ...(archive ? { correction, correction_date: field(device, "correctionTime"),
      retirement_date: field(device, "tsrq") } : {}),
    source
  } : null;
  return { raw, location, business, issues, versionOrder, correctionOrder };
}

// Contact information stays in the byte-preserved original.
export function udiBusinessFields(raw: unknown): unknown {
  if (Array.isArray(raw)) return raw.map(udiBusinessFields);
  const object = asRecord(raw);
  return object ? Object.fromEntries(Object.entries(object)
    .filter(([key]) => !/^(?:companyContactList|contactList|qylxr.*)$/i.test(key))
    .map(([key, value]) => [key, udiBusinessFields(value)])) : raw;
}
