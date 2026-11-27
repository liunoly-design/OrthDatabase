import type { CatalogKey, CatalogPrice, CatalogStatus } from "./catalog-v1.d.ts";
import type { EvidenceReference, WorkbookEvidence } from "./price-v1.d.ts";
import type { ProcurementEvent } from "./procurement-v1.d.ts";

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
  association?: WorkbookEvidence;
  award: ProcurementEvent;
}
export interface WebNationalPrices {
  kind: "verified" | "multiple" | "unverified";
  candidates: WebNationalPrice[];
}
export interface WebCatalogRow extends WebObjectKey {
  name: string;
  category: string | null;
  enterprise: string | null;
  enterprise_role: string | null;
  certificate_name: string | null;
  certificate_number: string | null;
  insurance: string[];
  registration: string[];
  match: "direct" | "related" | null;
  national_price: WebNationalPrices;
}

export interface WebCatalogSearch {
  items: WebCatalogRow[];
  categories: string[];
  previous: string | null;
  next: string | null;
}
export interface WebObjectRelation extends WebObjectKey {
  name: string;
  role: string;
  evidence: WorkbookEvidence;
  supporting_evidence?: WorkbookEvidence;
}

export type WebArchiveLevel = "national" | "alliance" | "province" | "city" | "hospital";
export type WebArchiveEvent = ProcurementEvent & { level: WebArchiveLevel };

export interface WebCatalogArchive {
  object: WebCatalogRow;
  scope: { round_id: string; source_region: string | null; source_version: string | null };
  status: CatalogStatus;
  evidence: WorkbookEvidence;
  identity_evidence: WorkbookEvidence[];
  model: string | null;
  specification: string | null;
  identifiers: WebArchiveIdentifier[];
  authority_records: WebAuthorityRecords;
  related_identifiers: WebArchiveLinkedIdentifiers[];
  related_identifiers_limited: boolean;
  manufacturer: WebManufacturerArchive | null;
  hospital_clues: WebHospitalClue[];
  related_matches: WebObjectRelation[];
  matched_identifiers: WebCatalogArchive["identifiers"];
  relations: WebObjectRelation[];
  events: WebArchiveEvent[];
}

export interface WebArchiveIdentifier {
  id: string;
  scheme: string;
  value: string;
  evidence: EvidenceReference[];
  via_component?: string;
  certificate?: { valid_from: string | null; valid_to: string | null };
  packaging?: { description: string; quantity: number | null };
}

export interface WebArchiveLinkedIdentifiers extends WebObjectRelation {
  model: string | null;
  specification: string | null;
  identifiers: WebArchiveIdentifier[];
  authority_records: WebAuthorityRecords;
}

export interface WebManufacturerArchive {
  name: string;
  role: string | null;
  evidence: WorkbookEvidence[];
  links: (WebSource & { kind: "company" | "group" | "regulator" })[];
}

export interface WebHospitalClue {
  name: string;
  region: string;
  official_website: string;
  codes: { scheme: "nhsa_institution" | "social_credit" | "regional_platform"; value: string; source: WebSource }[];
  model: string;
  published_on: string;
  source: WebSource;
  related: WebObjectRelation | null;
}

export interface WebNhsaRecord {
  code: string;
  classification_code: string;
  classification: string;
  insurance_name: string;
  insurance_name_code: string;
  product_name: string;
  company: string;
  registration: string;
  model: string;
  specification: string;
  udi_di: string;
  release_version: string;
  source: WebSource;
}

export interface WebNmpaRecord {
  di: string;
  issuer: string;
  product_name: string;
  model_specification: string;
  registration: string;
  registrant: string;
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
