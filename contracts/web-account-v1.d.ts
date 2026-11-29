export interface WebAccount {
  id: string;
  display_name: string;
}

export interface WebSession {
  enabled: boolean;
  account: WebAccount | null;
}

export type PolicyFavorite = { policy_id: string } & (
  { title: string; state: "published" } | { title: null; state: "unavailable" }
);

export interface PolicyFavoritePage {
  items: PolicyFavorite[];
  total: number;
  page_size: number;
}

export type EmailAuthIntent = "register" | "login";

export interface EmailAuthSession extends WebSession {
  account: WebAccount;
  next: string;
}
