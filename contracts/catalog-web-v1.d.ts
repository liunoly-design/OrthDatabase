import type { DossierCertificate, DossierHospital, ProductMaterial } from "./product-materials-v1.d.ts";
import type { PriceSource, PublicationOperation } from "./price-v1.d.ts";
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
export interface WebQuote {
  price_id: string;
  amount: string;
  unit: string | null;
  round_id: string | null;
  subject: string;
  subject_kind: CatalogPrice["subject_kind"];
  category_price: boolean;
  tier: "national" | "alliance" | "provincial" | null;
  region: string;
  alliance_name: string | null;
  date_basis: "effective" | "announced" | null;
  date: string | null;
  record_status: "published" | "superseded";
}
export type WebNationalPrice = WebQuote & { unit: string; round_id: string; tier: "national" };
export interface WebNationalPrices {
  kind: "verified" | "multiple" | "unverified";
  candidates: WebNationalPrice[];
}
export interface WebPriceApplication {
  region: string;
  effective_from: string;
  effective_to_exclusive: string | null;
  source: WebSource;
}
export interface WebCurrentQuote extends WebQuote {
  unit: string;
  source: WebSource;
  coverage: string | null;
  service_fee_basis: string;
  pack_quantity: number | null;
  applications: WebPriceApplication[];
}
export interface WebCurrentPrices {
  kind: "verified" | "unverified" | "none";
  national: WebCurrentQuote[];
  regional: WebCurrentQuote[];
}
export type WebPriceValidity = "current" | "historical" | "upcoming" | "unverified";
export interface WebPriceHistoryRecord extends WebQuote {
  status: WebPriceValidity;
  price_type: CatalogPrice["price_type"];
  service_fee_basis: string;
  coverage: string | null;
  pack_quantity: number | null;
  effective_from: string | null;
  effective_to_exclusive: string | null;
  source: WebSource | null;
  periods: WebPriceApplication[];
}
export interface WebCatalogPriceHistory {
  as_of: string;
  records: WebPriceHistoryRecord[];
}
export interface WebPublicIdentifiers {
  insurance: string[];
  historical_insurance: string[];
  udi_di: string[];
  registration: string[];
}

export interface WebHistoricalMatch {
  kind: "insurance" | "registration";
  value: string;
  source: WebSource;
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
  alliance_price: WebQuote | null;
  latest_provincial_price: WebQuote | null;
  highest_provincial_price: WebQuote | null;
  price_notes: Partial<Record<"alliance_price" | "latest_provincial_price" | "highest_provincial_price", "multiple" | "not_comparable">>;
  current_prices?: WebCurrentPrices;
  historical_matches?: WebHistoricalMatch[];
}

export interface WebPriceDetail extends WebQuote {
  price_type: CatalogPrice["price_type"];
  applicant: string | null;
  effective_from: string | null;
  effective_to: string | null;
  effective_date_text: string | null;
  announced_on: string | null;
  service_fee_basis: string;
  pack_quantity: number | null;
  coverage: string | null;
  record_version: number;
  supersedes_price_id: string | null;
  superseded_by_price_id: string | null;
  objects: (WebObjectKey & { name: string })[];
  kit_version_id?: string;
  kit_category?: string;
  spine_award?: NonNullable<PriceSource["spine_award"]>;
  sports_award?: NonNullable<PriceSource["sports_award"]>;
  trauma_award?: NonNullable<PriceSource["trauma_award"]>;
  related_trauma_prices?: {
    price_id: string;
    region: string;
    effective_from: string;
    amount: string;
    unit: string;
  }[];
  attachment_sha256?: string;
  attachment?: WebSource;
  published_versions?: {
    record_version: number;
    operation: PublicationOperation;
    amount: string;
    unit: string;
    published_at: string;
    attachment: WebSource;
    evidence: WebSource[];
  }[];
}
export interface WebCatalogSearch {
  items: WebCatalogRow[];
  categories: string[];
  insurance_archive_code?: string;
  previous: string | null;
  next: string | null;
  guest_limited?: true;
  as_of?: string;
  region?: string | null;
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
  materials: ProductMaterial[];
  certificates: DossierCertificate[];
  related_specifications: (WebObjectKey & { name: string })[];
  related_components: { object: WebObjectKey; name: string; certificates: string[] }[];
  hospital_records: DossierHospital[];
  price_records?: WebPriceDetail[];
  historical_insurance_details?: WebHistoricalInsurance[];
  historical_registration_details?: WebHistoricalMatch[];
}

export interface WebEnterpriseRecord {
  name: string;
  role: string | null;
  source: WebSource | null;
  credit_code?: string | null;
  website?: string | null;
}

export interface WebHistoricalInsurance {
  code: string;
  status: "historical";
  ended_on?: string | null;
  current_codes: string[];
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
  aggregate_code?: string | null;
  category_code?: string | null;
  generic_code?: string | null;
  status?: "observed";
  scope?: string;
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
  packaging_level?: string | null;
  packaging_quantity?: number | null;
  packages: WebUdiPackage[];
  di_publication_date: string | null;
  version: string;
  version_date: string | null;
  version_status: string | null;
  correction?: string | null;
  correction_date?: string | null;
  retirement_date?: string | null;
  device_key?: string;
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
  | { kind: "enterprise"; name: string; enterprise?: WebEnterpriseRecord }
  | { kind: "registration"; number: string; product_name: string | null; registrant: string | null; source: WebSource | null; certificate?: DossierCertificate }
  | { kind: "insurance"; record: WebNhsaRecord | WebHistoricalInsurance; observations?: WebNhsaRecord[] }
);
