import type { PolicyListItem, PolicyMetadata } from "../contracts/policy-library-v1.d.ts";

export const policyDates = [
  ["published_date", "公开日期"], ["issued_date", "成文日期"],
  ["listing_date", "挂网日期"], ["execution_date", "执行日期"], ["guidance_month", "指导月份"]
] as const satisfies readonly [keyof PolicyMetadata, string][];

export function policyVersionUrl(policy: Pick<PolicyListItem, "policy_id" | "id">) {
  return `/policies/${policy.policy_id}/versions/${policy.id}`;
}
