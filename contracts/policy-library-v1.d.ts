export interface PolicyMetadata {
  title: string;
  summary: string;
  region: string;
  category: string;
  document_number: string | null;
  round: string;
  published_date: string;
  issued_date: string | null;
  listing_date: string | null;
  execution_date: string | null;
  guidance_month: string | null;
  source_url: string;
  version_label: string;
}

export interface PolicyListItem extends PolicyMetadata {
  policy_id: string;
  id: string;
  applicable_categories?: string[];
}

export interface PolicyParagraph {
  id: string;
  heading: boolean;
  text: string;
}

export interface PolicyAttachment {
  id: string;
  name: string;
  url: string | null;
  downloadable: boolean;
}

export interface PolicyDetail extends PolicyListItem {
  paragraphs: PolicyParagraph[];
  attachments: PolicyAttachment[];
  versions: { id: string; version_label: string; published_date: string }[];
}

export interface PolicySearch {
  items: PolicyListItem[];
  regions: string[];
  categories: string[];
  total: number;
  page_size: number;
}

export interface PolicyDraft extends PolicyListItem {
  state: "draft" | "failed" | "ready" | "published" | "withdrawn";
  attempt: number;
  selector: string;
  error: string | null;
  withdrawal_note: string | null;
  original_name: string;
  original_sha256: string;
  converter: string | null;
  paragraphs: (PolicyParagraph & { source_position: string })[] | null;
  attachments: (PolicyAttachment & { public: boolean; sha256: string | null })[];
}
