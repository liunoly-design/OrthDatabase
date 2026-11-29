import type { PriceSearchResult } from "./price-v1.d.ts";

export type ProcurementEventType =
  "submission" | "official_award" | "annual_renewal" | "local_execution" |
  "product_information_maintenance" | "product_information_confirmation" | "product_information_notice" |
  "provisional_award" | "transition" | "catalog_update" | "historical_data_reporting" | "demand_reporting" | "award_supplement" | "agreement_signing";

export interface ProcurementSource {
  title: string;
  url: string;
  location: string;
  sha256?: string;
}

export interface ProcurementEvent {
  event_id: string;
  round_id: string;
  round_title: string;
  categories: string[];
  region: string | null;
  event_type: ProcurementEventType;
  announced_on: string;
  effective_from: string | null;
  effective_to: string | null;
  summary: string;
  price_disclosure: "not_disclosed" | "disclosed" | "referenced" | "not_stated";
  source: ProcurementSource & { publisher: string };
  evidence: {
    execution_date_location?: string;
    execution_end_basis?: string;
    execution_end_kind?: "until_further_notice";
    continues_execution_event_id?: string;
    replaces_execution_event_id?: string;
    price_rule_location?: string;
    applicable_price_basis?: string;
    object_eligibility?: "local_award_list";
    pricing_unit_source?: ProcurementSource;
    attachments?: ProcurementSource[];
    referenced_award_event_id?: string;
    predecessor_rounds?: { round_id: string; title: string; evidence: ProcurementSource }[];
  };
}

export interface ProcurementResponse {
  contract_version: 1;
  events: ProcurementEvent[];
  prices: (PriceSearchResult & { execution: Omit<ProcurementEvent, "evidence" | "source"> & {
    source: Omit<ProcurementEvent["source"], "location" | "sha256"> };
    applicable_to: string | null })[];
  next_price_cursor: string | null;
}

export interface ProcurementTopicsResponse {
  contract_version: 1;
  topics: {
    category: string;
    rounds: {
      round_id: string;
      title: string;
      coverage: { region: string; granularity: string; price_count: number }[];
    }[];
  }[];
}
