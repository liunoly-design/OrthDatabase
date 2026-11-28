import type { WebObjectKey, WebSource } from "./catalog-web-v1.d.ts";
export type FileKind = "instructions" | "manual" | "certificate-photo";
export type DossierKind = FileKind | "registration" | "enterprise" | "hospital";
export type HospitalEvent = "purchase" | "execution";
export type HospitalAmount = "package" | "unit";

export type DossierTarget = WebObjectKey & {
  system_id: string;
  revision: string;
  name: string;
  model: string | null;
  specification: string | null;
};

export interface ProductMaterial {
  id: string;
  kind: FileKind;
  name: string;
  version: string;
  certificate_number?: string;
  certificate_version?: string;
}

export interface DossierCertificate {
  number: string;
  product_name: string | null;
  registrant: string | null;
  version: string | null;
  status: "current" | "historical" | "unverified";
  valid_from: string | null;
  valid_to: string | null;
  source: WebSource | null;
}

export interface DossierHospital {
  name: string;
  subject_code: string | null;
  event: HospitalEvent;
  date: string;
  amount: string | null;
  amount_kind: HospitalAmount | null;
  unit: string | null;
  nhsa_hospital_code?: string | null;
  platform_hospital_code?: string | null;
  credit_code?: string | null;
  scope?: string | null;
  publisher?: string | null;
  source?: WebSource;
}

export interface DossierSubmission {
  id: string;
  kind: DossierKind;
  status: "draft" | "rejected" | "published" | "superseded";
  business: Record<string, string | null>;
  evidence: { url: string; reference: string; scope: string; object_key?: string; hospital?: string; record_reference?: string } | null;
  public_source: { url: string; title: string } | null;
  mime: string | null;
  previous_id: string | null;
  target_revision: string;
  submitted_at: string;
  review_note: string | null;
  visible?: boolean;
}
