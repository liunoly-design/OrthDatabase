import type { CatalogKey, CatalogPrice, CatalogStatus } from "./catalog-v1.d.ts";

export type WebObjectKind = "system" | "component" | "product_spec" | "udi";
export type WebSearchField = "system_id" | "insurance" | "di" | "specification" | "manufacturer" |
  "name" | "category" | "registration" | "certificate" | "enterprise";
export type WebSearchFields = Partial<Record<WebSearchField, string>>;
export interface WebObjectKey { kind: WebObjectKind; key: CatalogKey }

export interface WebSource {
  url: string;
  title: string;
  location: string;
}
export interface WebNationalPrice {
  price_id: string;
  amount: string;
  unit: string;
  round_id: string;
  subject: string;
  subject_kind: CatalogPrice["subject_kind"];
  category_price: boolean;
  source: WebSource;
}
export interface WebNationalPrices {
  kind: "verified" | "multiple" | "unverified";
  candidates: WebNationalPrice[];
}
export interface WebPublicIdentifiers {
  insurance: string[];
  historical_insurance: string[];
  udi_di: string[];
  registration: string[];
}

export interface WebCatalogRow extends WebObjectKey, WebPublicIdentifiers {
  system_id: string;
  name: string;
  specification: string | null;
  manufacturer_reference: string | null;
  category: string | null;
  enterprise: string | null;
  enterprise_role: string | null;
  certificate_name: string | null;
  national_price: WebNationalPrices;
  alliance_price: WebNationalPrice | null;
  latest_provincial_price: WebNationalPrice | null;
  highest_provincial_price: WebNationalPrice | null;
}

export interface WebCatalogSearch {
  items: WebCatalogRow[];
  categories: string[];
  previous: string | null;
  next: string | null;
}
export interface WebCatalogArchive {
  object: WebCatalogRow;
  status: CatalogStatus["kind"];
  model: string | null;
  specification: string | null;
  authority_records: WebAuthorityRecords;
  insurance_classification?: WebInsuranceClassification;
  manufacturer: WebEnterpriseRecord | null;
  enterprise_records: WebEnterpriseRecord[];
}

export interface WebEnterpriseRecord {
  name: string;
  role: string | null;
  source: WebSource | null;
}

export interface WebInsuranceClassification {
  aggregate_code: string;
  category_code: string;
  path: string;
  generic_name: string;
  generic_code: string | null;
  version: string;
  source: WebSource;
}

export interface WebNhsaRecord {
  code: string;
  classification_code: string;
  classification: string;
  insurance_name: string;
  product_name: string;
  company: string;
  registration: string;
  model: string;
  specification: string;
  release_version: string;
  source: WebSource;
}

export interface WebUdiPackage {
  di: string;
  level: string | null;
  quantity: number | null;
  child_di: string | null;
}

export interface WebNmpaRecord {
  di: string;
  issuer: string;
  product_name: string;
  trade_name: string | null;
  model_specification: string | null;
  manufacturer_reference: string | null;
  nmpa_classification_code: string | null;
  registration: string | null;
  registrations: string[];
  registrant: string;
  registrant_credit_code: string | null;
  package_quantity: number | null;
  packages: WebUdiPackage[];
  di_publication_date: string | null;
  version: string;
  version_date: string | null;
  version_status: string | null;
  source: WebSource;
}

export interface WebAuthorityRecords {
  nhsa: WebNhsaRecord[];
  nmpa: WebNmpaRecord[];
}

export type WebEntityKind = "enterprise" | "registration" | "insurance";

export interface WebEntityProduct extends WebObjectKey, WebPublicIdentifiers {
  name: string;
  model: string | null;
  specification: string | null;
  enterprise_roles: string[];
}

export interface WebEntityProducts {
  items: WebEntityProduct[];
  previous: string | null;
  next: string | null;
}

export type WebEntityArchive = WebEntityProducts & (
  | { kind: "enterprise"; name: string }
  | { kind: "registration"; number: string; product_name: string | null; registrant: string | null; source: WebSource | null }
  | { kind: "insurance"; record: WebNhsaRecord | { code: string; status: "historical"; current_codes: string[] } }
);
