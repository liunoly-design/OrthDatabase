import type { PolicyListItem } from "./policy-library-v1.d.ts";

export interface PolicyCitation {
  policy_id: string;
  version_id: string;
  version_label: string;
  published_date: string;
  region: string;
  title: string;
  section: string;
  paragraph_id: string;
  path: string;
  excerpt: string;
  aspect: "time" | "institutions" | "related";
  round?: string;
  date?: { kind: "execution" | "guidance" | "listing"; value: string };
}

export interface PolicyAnswer {
  mode: "local_extractive";
  status: "answered" | "no_matches" | "insufficient";
  message: string;
  citations: PolicyCitation[];
}

export interface PolicyAgentAnswer {
  mode: "agent";
  status: PolicyAnswer["status"] | "agent_timeout" | "agent_unavailable" | "agent_error";
  message: string;
  citations: PolicyCitation[];
}

export type IndexedPolicy = Pick<PolicyListItem, "id" | "policy_id" | "title" | "region" | "version_label" | "published_date"> & {
  index_version: string;
  run_id: string;
  current_version: boolean;
};

export interface PolicyIndexDirectory extends IndexedPolicy {
  segments: { paragraph_id: string; heading: boolean; section_title: string; body: string }[];
}

export interface FileIndexSummary {
  id: string;
  title: string;
  version_label: string;
  source: string;
  kind: "policy" | "collected";
  scope: "public" | "internal";
  state: "draft" | "failed" | "ready" | "withdrawn" | "pending" | "indexed";
  index_version: string | null;
}

export type FileIndexPage = { items: FileIndexSummary[]; next_cursor: string | null };

export interface FileIndexSegment {
  paragraph_id: string;
  heading: boolean;
  section_title: string;
  body: string;
  source_position: string;
}

export interface FileIndexRun {
  id: string;
  algorithm: string;
  processed_by: string;
  processed_at: string;
  converter: string | null;
  conversion_attempt: number | null;
  selector: string;
  error: string | null;
}

export interface FileIndexDetail extends FileIndexSummary {
  original_name: string;
  original_sha256: string;
  original_path: string;
  origin_path: string | null;
  source_url: string | null;
  selector: string;
  conversion_error: string | null;
  converter: string | null;
  conversion_attempt: number | null;
  review_path: string | null;
  policy_id: string | null;
  approved_by: string | null;
  approved_at: string | null;
  active_run: string | null;
  latest_run: string | null;
  runs: FileIndexRun[];
  next_run_cursor: string | null;
  run: (FileIndexRun & { segments: FileIndexSegment[] }) | null;
}
