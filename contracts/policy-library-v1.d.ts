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

export type PolicyIssuerLevel = "national" | "alliance" | "provincial" | "local";
export type PolicyEffect = "active" | "expired" | "pending" | "unverified";

export interface PolicyEvidence {
  text: string;
  source_url: string;
}

export interface PolicyReference {
  title: string;
  source_url: string;
  version_id: string | null;
}

export interface PolicyArchiveReference extends PolicyReference {
  path: string | null;
}

export interface PolicyPartialExpiry<Reference = PolicyReference> {
  clause: string;
  paragraph_id: string | null;
  region: string;
  expires_on: string;
  basis: PolicyEvidence;
  subsequent: Reference;
}

export interface PolicyAssessment<Reference = PolicyReference> {
  issuer_level: PolicyIssuerLevel | null;
  issuer: string | null;
  forwarded_from: Reference | null;
  effective_from: string | null;
  open_ended: boolean;
  effective_basis: PolicyEvidence | null;
  expires_on: string | null;
  expiry_basis: PolicyEvidence | null;
  partial_expiries: PolicyPartialExpiry<Reference>[];
}

export interface PolicyReview {
  revision: number;
  facts: PolicyAssessment;
  note: string;
}

export interface PolicyListItem extends PolicyMetadata {
  policy_id: string;
  id: string;
  applicable_categories?: string[];
  issuer_level: PolicyIssuerLevel | null;
  effect: PolicyEffect;
  provincial_forwarding: boolean;
  partially_expired: boolean;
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
  assessment: PolicyAssessment<PolicyArchiveReference> | null;
  as_of: string;
}

export interface PolicySearch {
  items: PolicyListItem[];
  regions: string[];
  categories: string[];
  total: number;
  page_size: number;
}

export interface PolicyDraft extends PolicyMetadata {
  policy_id: string;
  id: string;
  review?: PolicyReview | null;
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
