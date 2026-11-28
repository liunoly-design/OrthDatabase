import type { WebNmpaRecord } from "./catalog-web-v1.d.ts";

export type UdiSourceOutcome = "added" | "changed" | "duplicate" | "older" | "conflict" | "failed";
export interface UdiSourceRowResult {
  ordinal: number;
  record_key: string | null;
  location: string;
  outcome: UdiSourceOutcome;
  review_associations: boolean;
}
export interface UdiSourceReceipt {
  contract_version: 1;
  scope: "sample";
  batch_id: string;
  base_release_id: string | null;
  selected_count: number;
  mapping_version: string;
  counts: Record<UdiSourceOutcome, number>;
  rows: UdiSourceRowResult[];
}
export interface UdiSourcePublication {
  release_id: string;
  receipt: UdiSourceReceipt;
}
export interface UdiSourceItem {
  record_key: string;
  system_id: string;
  matched_di: string;
  matched_kind: "device" | "package";
  device: WebNmpaRecord;
  reported_nhsa_27: string[];
  correction_order: number;
}
export interface UdiSourceLookup {
  contract_version: 1;
  scope: "sample";
  release_id: string | null;
  status: "matched" | "ambiguous" | "not_found";
  items: UdiSourceItem[];
}
export interface UdiSourceAssociationCandidate {
  di: string;
  nhsa_27: string;
  status: "pending_review";
  legacy_price_id: string;
  component_price_id: string;
  price_cell: string;
}
