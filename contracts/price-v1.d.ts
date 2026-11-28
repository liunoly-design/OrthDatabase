export interface LocalAwardReference {
  title: string;
  url: string;
  sha256: string;
  page: number;
  serial_number: number;
  applicant: string;
  product_system: string;
}

export interface TraumaAward {
  component_code: string;
  specification_code: string | null;
  registration: string;
  specification: string;
  model: string;
  material: string;
  manufacturer: string;
  category: string;
  unit: "元/个";
  bundled_amount: string | null;
  service_amount: string | null;
  other_fee_basis: string | null;
  product_row: number | null;
}

export type SportsPriceBasis = "national_category" | "national_supply" | "local_component" | "local_supplement";

export interface SportsAward {
  basis: SportsPriceBasis;
  category: string;
  category_number: string | null;
  bidding_group: string | null;
  registrant: string;
  registration: string | null;
  product_code: string | null;
  model: string | null;
  amount_text: string;
  volume_cm3: string | null;
  unit: string;
  pack_quantity: number | null;
  source_version: string;
  coverage: string;
  effective_to: string | null;
  page?: number;
  configurations: {
    row_number: number;
    specification_code: string | null;
    specification: string | null;
    model: string | null;
  }[];
}

export interface PriceSource {
  publisher: string;
  notice_title: string;
  notice_url: string;
  attachment_title: string;
  attachment_url: string;
  attachment_format?: "html" | "xlsx" | "pdf" | "docx";
  local_award_reference?: LocalAwardReference;
  sha256: string;
  sheet_name: string;
  row_number: number;
  price_cell: string;
  procurement_scope?: VerifiedProcurementScope;
  trauma_award?: TraumaAward;
  sports_award?: SportsAward;
  spine_award?: {
    subject_kind: "kit_category" | "kit" | "component";
    category: string;
    unit: "元/套" | "元/包" | "元/个";
    announced_on: string;
    bidding_group?: string;
    qualification?: string;
    subject_code?: string;
    parent_system_code?: string;
  };
  system_award?: {
    round_id: "GH-HD2021-1";
    system_code: string;
    system_type: string;
    category: string;
  };
}

export interface VerifiedProcurementScope {
  tier: "alliance" | "provincial";
  // Reviewed scope of the amount, independent of the jurisdiction name.
  coverage: string;
  announced_on: string | null;
  alliance_name?: string;
  round_id?: string;
  category_anchor_id?: string;
  category_system?: { namespace: string; value: string };
  basis_evidence?: EvidenceReference[];
}

type PricedSubject =
  | { subject_kind: "product_spec"; product_spec_id: string; kit_version_id: null }
  | { subject_kind: "kit"; product_spec_id: null; kit_version_id: string }
  | { subject_kind: "kit_category"; product_spec_id: null; kit_version_id: null }
  | { subject_kind: "component"; product_spec_id: null; kit_version_id: null };

export type PublishedPriceSnapshot = PricedSubject & {
  contract_version: 1;
  price_id: string;
  record_version: number;
  record_status: "published";
  supersedes_price_id: string | null;
  round_id: string | null;
  amount: string;
  currency: "CNY";
  unit: string;
  price_type: "正式中选价" | "挂网价" | "限价" | "医院公开单价";
  product_system: string;
  applicant: string;
  pack_quantity: number | null;
  region: string;
  hospital_id: string | null;
  effective_from: string | null;
  effective_to: string | null;
  service_fee_basis: string;
  source: PriceSource;
};

export type PublicPrice = PricedSubject & Omit<PublishedPriceSnapshot, "source" | keyof PricedSubject> & {
  source: Pick<PriceSource, "publisher" | "notice_title" | "notice_url">;
  published_at: string;
};

export interface SheetLocation {
  sheet_name: string;
  row_number: number;
  cells: string[];
  price_cell?: string;
}

export type EvidenceLocation =
  | { section: string }
  | { page: number }
  | SheetLocation;

export type EvidenceReference = EvidenceLocation & {
  title: string;
  url: string;
  sha256?: string;
};

export type WorkbookEvidence = SheetLocation & {
  title: string;
  url: string;
  notice_url: string;
  sha256: string;
};

export interface RelatedSupplySystem {
  relationship: "category_award_example";
  system_code: string;
  name: string;
  evidence: WorkbookEvidence;
  members: {
    component_code: string;
    name: string;
    role: string;
    accessory: boolean;
    award_status: string;
    evidence: WorkbookEvidence;
  }[];
}

export interface ComponentQuantity {
  name: string;
  quantity: number;
  unit: string;
}

export interface IdentifierLink {
  scheme: "platform_system_code" | "platform_component_code" | "registration_number" | "former_registration_number";
  value: string;
  system_code: string;
  component?: string;
  evidence: EvidenceReference[];
}

export interface GovernanceEvidence {
  related_system: RelatedSupplySystem | null;
  category_composition: {
    product_system: string;
    members: ComponentQuantity[];
    note?: string;
    evidence: EvidenceReference[];
  } | null;
  identifier_links: IdentifierLink[];
  unresolved: string[];
}

export type PublicationOperation = "initial" | "additional_evidence" | "official_correction" | "platform_correction";

export interface PriceOriginHistory {
  contract_version: 1;
  price_id: string;
  superseded_by_price_id: string | null;
  current_governance: GovernanceEvidence[];
  revisions: {
    record_version: number;
    operation: PublicationOperation;
    reason: string | null;
    source: PriceSource;
    governance: GovernanceEvidence | null;
    price: PublishedPriceSnapshot;
    published_at: string;
  }[];
}

export type PublicPriceWithCorrection = PublicPrice & {
  superseded_by_price_id: string | null;
};

export type PriceSearchResult = PublicPriceWithCorrection & {
  published_group: string | null;
  sports_basis?: SportsPriceBasis;
  sports_configuration?: string | null;
};

export interface PriceSearchFilters {
  round_id: string[];
  published_group: string[];
  price_type: PublicPrice["price_type"][];
  pack_quantity: (number | null)[];
  unit: string[];
}

export interface PriceSearchResponse {
  prices: PriceSearchResult[];
  filters: PriceSearchFilters;
  next_cursor: string | null;
}
