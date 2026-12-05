import type { ProcurementSource } from "./procurement-v1.d.ts";

export type ReductionPriceType = "official_award" | "official_transaction" | "listing" | "linkage" | "provisional" | "reference";
export type ReductionSubjectKind = "kit" | "kit_category" | "component" | "product_spec";
export type ReductionServiceFee = "included" | "excluded" | "not_applicable" | "unknown";

export interface ReductionPrice {
  round_id: string;
  region: string;
  subject_kind: ReductionSubjectKind;
  subject_key: string;
  pricing_basis: string;
  amount: string;
  currency: string;
  unit: string;
  service_fee: ReductionServiceFee;
  price_type: ReductionPriceType;
  announced_on: string;
  publication: ProcurementSource & { publisher: string };
  source: ProcurementSource & { sha256: string };
  pricing_rule: ProcurementSource;
  decision: ProcurementSource | null;
  execution_source: ProcurementSource | null;
}

export interface ReductionPair {
  subject: string;
  match_basis: string;
  reduction_pct: string;
  baseline: ReductionPrice;
  award: ReductionPrice;
}

export type ReductionGap =
  "award_evidence_missing" | "baseline_evidence_missing" | "non_comparable_price_type" |
  "incompatible_basis" | "invalid_amount" | "conflicting_prices";

export interface ProcurementReductionScope {
  category: string;
  round_id: string;
  region: string;
  date: string;
}

export interface ProcurementReductionResponse extends ProcurementReductionScope {
  contract_version: 1;
  formula: "(baseline - award) / baseline * 100";
  gaps: ReductionGap[];
  groups: {
    baseline_round_id: string;
    baseline_price_type: "official_award" | "official_transaction";
    subject_kind: ReductionSubjectKind;
    pricing_basis: string;
    currency: string;
    unit: string;
    service_fee: Exclude<ReductionServiceFee, "unknown">;
    sample_count: number;
    statistics: { median_pct: string; min_pct: string; max_pct: string } | null;
    pairs: ReductionPair[];
  }[];
}
