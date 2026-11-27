import type { CatalogKey, CatalogPrice, CatalogStatus } from "./catalog-v1.d.ts";

export type WebObjectKind = "system" | "component" | "product_spec";
export type WebSearchField = "insurance" | "name" | "category" | "registration" | "certificate" | "enterprise";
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
  udi_di: string[];
  registration: string[];
}

export interface WebCatalogRow extends WebObjectKey, WebPublicIdentifiers {
  name: string;
  category: string | null;
  enterprise: string | null;
  enterprise_role: string | null;
  certificate_name: string | null;
  national_price: WebNationalPrices;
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
  manufacturer: WebEnterpriseRecord | null;
  enterprise_records: WebEnterpriseRecord[];
}

export interface WebEnterpriseRecord {
  name: string;
  role: string | null;
  source: WebSource | null;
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

export interface WebNmpaRecord {
  di: string;
  issuer: string;
  product_name: string;
  model_specification: string;
  manufacturer_reference: string | null;
  nmpa_classification_code: string | null;
  registration: string;
  registrant: string;
  registrant_credit_code: string | null;
  package_quantity: number;
  di_publication_date: string;
  version: string;
  version_date: string;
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
  | { kind: "insurance"; record: WebNhsaRecord }
);
