import type { WebFeature } from "../contracts/web-access-v1.d.ts";

export const webFeatureLabels = {
  catalog: "耗材查询", procurement: "集采专题", policies: "政策文件", analysis: "AI 分析", price_history: "价格沿革"
} as const satisfies Record<WebFeature, string>;

export const webFeaturePages = {
  catalog: "/catalog/search", procurement: "/topics", policies: "/policies", analysis: "/analysis"
} as const;
