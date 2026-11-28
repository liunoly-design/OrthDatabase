import type { EvidenceReference, PublicPrice, PublishedPriceSnapshot, WorkbookEvidence } from "./price-v1.d.ts";
import type { PublicTracePriceDetail, SpecificationIdentifier, TracePriceDetail, WithoutEvidence } from "./specification-v1.d.ts";

export interface CatalogKey {
  namespace: string;
  value: string;
}

export interface CatalogStatus {
  kind: "awarded" | "not_awarded" | "not_bid" | "outside_scope" | "revoked" | "unknown";
  source_text: string | null;
}

export interface CatalogScope {
  round_id: string;
  source_region: string | null;
  source_version: string | null;
}

export interface CatalogSystemSummary {
  key: CatalogKey;
  name: string;
  applicant: string;
  category: string;
  scope: CatalogScope;
  status: CatalogStatus;
  evidence: WorkbookEvidence;
}

export interface CatalogMember {
  component: CatalogKey;
  role: string;
  accessory: boolean | null;
  status: CatalogStatus;
  evidence: WorkbookEvidence;
}

export interface CatalogSystem extends CatalogSystemSummary {
  members: CatalogMember[];
  price_links: { price_id: string; evidence: WorkbookEvidence }[];
}

export interface CatalogComponent {
  kind: "component";
  key: CatalogKey;
  name: string;
  scope: CatalogScope;
  status: CatalogStatus;
  evidence: WorkbookEvidence;
  identifiers: ComponentRegistration[];
  price_ids: string[];
}

export interface CatalogSpecification {
  kind: "product_spec";
  key: CatalogKey;
  name: string;
  model: string | null;
  specification: string | null;
  scope: CatalogScope;
  status: CatalogStatus;
  component: CatalogKey | null;
  identifiers: SpecificationIdentifier[];
  evidence: WorkbookEvidence;
  price_ids: string[];
}

type ComponentRegistration = Omit<Extract<SpecificationIdentifier, { scheme: "registration_number" }>, "evidence"> & {
  evidence: WorkbookEvidence[];
};

type CatalogSpecificationPrice = Omit<Extract<TracePriceDetail, { subject_kind: "product_spec" }>, "unit"> & {
  unit: string | null;
};

type AwardComponentPrice = Extract<PublishedPriceSnapshot, { subject_kind: "component" }> & {
  component: CatalogKey;
  evidence: EvidenceReference[];
};

export type CatalogPrice = Exclude<PublishedPriceSnapshot, { subject_kind: "component" }> | AwardComponentPrice | CatalogSpecificationPrice |
  Extract<TracePriceDetail, { subject_kind: "component" }>;
type PublicCatalogCategoryPrice = Omit<PublicPrice, "published_at">;
type PublicCatalogSpecificationPrice = Omit<Extract<PublicTracePriceDetail, { subject_kind: "product_spec" }>, "unit"> & {
  unit: string | null;
};
type PublicCatalogComponentPrice = Extract<PublicTracePriceDetail, { subject_kind: "component" }>;
export type PublicCatalogPrice = PublicCatalogCategoryPrice | PublicCatalogSpecificationPrice | PublicCatalogComponentPrice;
export type CatalogProduct = CatalogComponent | CatalogSpecification;
type PublicProduct<T extends CatalogProduct> = T extends CatalogProduct
  ? Omit<T, "evidence" | "identifiers"> & { identifiers: WithoutEvidence<T["identifiers"][number]>[] } : never;
export type PublicCatalogProduct = PublicProduct<CatalogProduct>;
export type PublicCatalogSystemSummary = WithoutEvidence<CatalogSystemSummary>;
export type PublicCatalogMember = WithoutEvidence<CatalogMember>;
export type CatalogProductMatch =
  | { kind: "name" | "catalog_code" }
  | { kind: "identifier"; identifier: SpecificationIdentifier };

export interface CatalogProductSearchHit {
  product: CatalogProduct;
  matches: CatalogProductMatch[];
}

export interface CatalogList<Item> {
  contract_version: 1;
  items: Item[];
  next_cursor: string | null;
}

export interface PublicCatalogProductSearchHit {
  product: PublicCatalogProduct;
  matches: ({ kind: "name" | "catalog_code" } |
    { kind: "identifier"; identifier: WithoutEvidence<SpecificationIdentifier> })[];
}

export interface CatalogSystemResponse {
  contract_version: 1;
  system: PublicCatalogSystemSummary & { members: PublicCatalogMember[]; price_links: { price_id: string }[] };
  prices: PublicCatalogPrice[];
}

export interface CatalogProductResponse {
  contract_version: 1;
  product: PublicCatalogProduct;
  systems: { system: PublicCatalogSystemSummary; members: PublicCatalogMember[] }[];
  prices: PublicCatalogPrice[];
  component_prices: PublicCatalogComponentPrice[];
}

export interface CatalogPublishedData {
  contract_version: 1;
  systems: CatalogSystem[];
  components: CatalogComponent[];
  specifications: CatalogSpecification[];
  prices: CatalogPrice[];
}

export interface CatalogReconciliationRow {
  kind: "system" | "component" | "product_spec" | "price";
  key: CatalogKey | null;
  evidence: WorkbookEvidence;
  disposition: "pending_review" | "reviewed" | "published" | "duplicate" | "unmatched" | "conflict" | "invalid";
  reason: string | null;
}

export interface CatalogFixture extends CatalogPublishedData {
  legacy_price_path: string;
}
