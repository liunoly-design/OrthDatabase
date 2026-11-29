export type WebFeature = "catalog" | "procurement" | "policies" | "analysis" | "price_history";
export type WebPermissions = Record<WebFeature, boolean>;

export interface WebGuestLimits {
  page_size: number;
  archive_limit: number;
}

export interface WebAccess {
  group: { id: string; name: string } | null;
  permissions: WebPermissions | null;
  admin: boolean;
  guest_limits: WebGuestLimits;
}

export interface WebAccessGroup {
  id: string;
  name: string;
  permissions: WebPermissions;
  is_default: boolean;
}

export interface WebAccessAudit {
  id: string;
  changed_at: string;
  actor_id: string;
  actor_name: string;
  action: "group_create" | "group_update" | "group_member" | "guest_limits";
  target_id: string | null;
  before: WebGuestLimits | WebAccessGroup | { group_id: string; name: string } | null;
  after: NonNullable<WebAccessAudit["before"]>;
}

export interface WebAccessAdminPanel {
  groups: WebAccessGroup[];
  accounts: { id: string; display_name: string; group_id: string; admin: boolean }[];
  guest_limits: WebGuestLimits;
  audit: WebAccessAudit[];
  accounts_total: number;
  audit_total: number;
  page_size: number;
}
