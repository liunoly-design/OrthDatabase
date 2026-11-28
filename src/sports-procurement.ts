import type { SportsPriceBasis } from "../contracts/price-v1.d.ts";

export const sportsRound = "GH-HD2023-1";
export const sportsRenewal = "national-spine-lens-sports-renewal-2026";
export const sportsRulesUrl = "https://hc.tjmpc.cn:10128/upload/202311/10/202311102350283260.pdf";

export const sportsPriceLabels = {
  national_category: "联采办正式结果 · 申报类别价",
  national_supply: "联采办中选供应清单 · 原表金额",
  local_component: "地方中选供应清单 · 部件价",
  local_supplement: "原轮次增补 · 型号金额"
} satisfies Record<SportsPriceBasis, string>;

export const sportsPriceSubjects = {
  national_category: "申报类别",
  national_supply: "供应清单条目",
  local_component: "部件",
  local_supplement: "型号"
} satisfies Record<SportsPriceBasis, string>;

export function sportsConfigurationPackage(specification: string | null) {
  const matches = [...(specification ?? "").matchAll(/(?<![\d.])([1-9]\d*\s*(?:个|件|支|根|枚|套|片))\s*[/／]\s*(盒|袋|包)/g)];
  return matches.length === 1 ? matches[0][1] + "/" + matches[0][2] : null;
}

export function sportsPricingRule(category: string) {
  if (/^修复用缝线（(?:超高分子量聚乙烯|可吸收|聚酯)）$/.test(category)) return { unit: "元/根", page: 68 };
  if (category === "半月板修复缝合耗材（一体式）") return { unit: "元/个", page: 69 };
  return null;
}
