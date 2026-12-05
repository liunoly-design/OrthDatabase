import type { UdiSourceAssociation } from "./udi-source-association-v1.d.ts";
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
  association_status: "verified" | "pending_review" | "unlinked";
  associations: UdiSourceAssociation[];
}
export type UdiSourceScope = "effective" | "sample" | "production";

export interface UdiSourceLookup<Scope extends UdiSourceScope = UdiSourceScope> {
  contract_version: 1;
  scope: Scope;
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

export interface UdiProductionReceipt {
  contract_version: 1;
  scope: "production";
  batch_id: string;
  base_release_id: string | null;
  kind: "full" | "day";
  release_date: string;
  content_sha256: string;
  actual_count: number;
  advertised_count: number;
  advertised_count_source: "notice" | "xml_header";
  xml_advertised_count: number;
  difference: number;
  difference_explained_by_first_publication_date: boolean;
  first_publication_date: { before: number; on: number; after: number; invalid: number };
  expected_parts: number;
  missing_parts: number[];
  repaired_count: number;
  mapping_version: string;
  counts: Record<UdiSourceOutcome, number>;
  blockers: string[];
}

export interface UdiProductionPublication {
  release_id: string;
  receipt: UdiProductionReceipt;
}

export interface UdiProductionRowRef {
  batch_id: string;
  part: number;
  ordinal: number;
}

export interface UdiProductionAssociationTransition {
  contract_version: 1;
  scope: "production";
  action: "publish" | "rollback" | "republish";
  from_release_id: string | null;
  to_release_id: string;
  changes: {
    record_key: string;
    review_associations: boolean;
    before: UdiProductionRowRef | null;
    after: UdiProductionRowRef | null;
  }[];
}
