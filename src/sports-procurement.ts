import type { SportsPriceBasis } from "../contracts/price-v1.d.ts";

export const sportsRound = "GH-HD2023-1";
export const sportsRenewal = "national-spine-lens-sports-renewal-2026";

export const sportsPriceLabels = {
  national_category: "联采办正式结果 · 申报类别价",
  national_supply: "联采办中选供应清单 · 供应配置价",
  local_component: "地方中选供应清单 · 部件价",
  local_supplement: "原轮次增补 · 型号金额"
} satisfies Record<SportsPriceBasis, string>;
