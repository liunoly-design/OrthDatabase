import type { WebSource } from "./catalog-web-v1.d.ts";
import type { PolicyAgentAnswer } from "./policy-analysis-v1.d.ts";
import type { ProcurementReductionResponse } from "./procurement-reduction-v1.d.ts";

export type PriceOperation = "compare_prices" | "count_prices" | "compare_and_count";

export interface PriceIntent {
  operation: PriceOperation | "reduction";
  regions: string[];
  round_id: string;
  baseline_round_id?: string;
  subject_code: string | null;
  date: string | null;
}

export interface VerifiedPrice {
  path: string;
  source: WebSource;
  execution_source: WebSource | null;
  region: string;
  subject: string;
  subject_kind: "kit" | "kit_category" | "component" | "product_spec";
  amount: string;
  price_type: "正式中选价";
  currency: string;
  unit: string;
  service_fee_basis: string;
  pack_quantity: number | null;
  effective_from: string;
  effective_to_exclusive: string | null;
}

export interface VerifiedPrices {
  operation: PriceOperation;
  round_id: string;
  subject_code: string;
  date: string | null;
  regions: { region: string; count: number; quotes: VerifiedPrice[] }[];
  comparison: { ordered_regions: [string, string]; difference: string } | null;
}

export interface VerifiedReductions {
  operation: "reduction";
  results: (ProcurementReductionResponse & { path: string })[];
}

export type VerifiedAnalysisAnswer = PolicyAgentAnswer & { analysis?: VerifiedPrices | VerifiedReductions };
