export const feedbackKinds = { missing: "缺失数据", correction: "价格纠错", suggestion: "功能建议" } as const;
export const feedbackStatuses = { open: "待处理", reviewing: "处理中", resolved: "已处理" } as const;
export type FeedbackKind = keyof typeof feedbackKinds;
export type FeedbackStatus = keyof typeof feedbackStatuses;

export const feedbackSearchPaths = {
  catalog: "/catalog/search", systems: "/catalog/systems", products: "/catalog/products", quotes: "/catalog/quotes"
} as const;
export type FeedbackSearchPage = keyof typeof feedbackSearchPaths;
export type FeedbackContext =
  | { page: FeedbackSearchPage; filters: Record<string, string> }
  | { page: "catalog-price" | "price" | "price-code"; price_id: string };

export const feedbackPriceId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const feedbackId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const feedbackMessageLimit = 1000;
export const feedbackEvidenceLimit = 500;
export const feedbackNoteLimit = 500;

export function feedbackCustomerPath(context: FeedbackContext) {
  if ("filters" in context) {
    const query = new URLSearchParams(context.filters).toString();
    return feedbackSearchPaths[context.page] + (query ? "?" + query : "");
  }
  const prefix = context.page === "catalog-price" ? "/catalog/quotes/" : "/prices/";
  return prefix + encodeURIComponent(context.price_id);
}

export function feedbackFormPath(context: FeedbackContext) {
  const query = new URLSearchParams("filters" in context ? context.filters : { price_id: context.price_id });
  query.set("source", context.page);
  return "/feedback?" + query.toString();
}

export function feedbackReviewPath(context: FeedbackContext) {
  return context.page === "price" || context.page === "catalog-price"
    ? "/ops/prices/" + encodeURIComponent(context.price_id) + "/origin" : null;
}

export interface FeedbackSummary {
  id: string;
  kind: FeedbackKind;
  status: FeedbackStatus;
  submitted_at: string;
}

export interface FeedbackAudit {
  revision: number;
  status: FeedbackStatus;
  note: string;
  operator: string;
  recorded_at: string;
}

export interface FeedbackDetail extends FeedbackSummary {
  message: string;
  evidence: string | null;
  context: FeedbackContext;
  customer_path: string;
  review_path: string | null;
  revision: number;
  history: FeedbackAudit[];
}
