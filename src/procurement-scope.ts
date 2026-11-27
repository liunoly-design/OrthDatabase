import type { VerifiedProcurementScope } from "../contracts/price-v1.d.ts";
import { object, parseDate, parseEvidenceReferences, requiredText } from "./governance-input.ts";

export function parseProcurementScope(input: unknown, region: string, hospital: string | null,
  category = false): VerifiedProcurementScope | undefined {
  if (input === undefined) return;
  const scope = object(input, "procurement_scope");
  const { tier, alliance_name, category_anchor_id, category_system } = scope;
  if ((tier !== "alliance" && tier !== "provincial") || region === "全国" || hospital) {
    throw new Error("公开采购层级与地区或医院范围不一致");
  }
  const alliance = tier === "alliance" ? requiredText(alliance_name, "alliance_name") : null;
  if (tier === "provincial" && alliance_name !== undefined) throw new Error("省级价格不填写联盟名称");
  if (category && Boolean(category_anchor_id) === Boolean(category_system)) {
    throw new Error("类别价格须指明已核关联的目录系统或国采类别价格编码");
  }
  if (category_anchor_id !== undefined && (typeof category_anchor_id !== "string" || !/^aj_[a-f0-9]{32}$/.test(category_anchor_id))) {
    throw new Error("对应国采类别价格编码无效");
  }
  if (!category && (category_anchor_id !== undefined || category_system !== undefined || scope.round_id !== undefined)) {
    throw new Error("独立品规或部件须按原对象及原轮次发布");
  }
  const system = category_system === undefined ? null : object(category_system, "category_system");
  const basis = category ? parseEvidenceReferences(scope.basis_evidence) : [];
  if (category && (scope.unit !== "元/套" || !basis.length)) {
    throw new Error("类别结果须复核原单位为元/套，并提供计价与适用证据");
  }
  return {
    tier, coverage: requiredText(scope.coverage, "coverage"),
    announced_on: parseDate(scope.announced_on ?? null, "announced_on"),
    ...(alliance ? { alliance_name: alliance } : {}),
    ...(category ? { round_id: requiredText(scope.round_id, "procurement_scope.round_id") } : {}),
    ...(basis.length ? { basis_evidence: basis } : {}),
    ...(system ? { category_system: { namespace: requiredText(system.namespace, "category_system.namespace"),
      value: requiredText(system.value, "category_system.value") } } : {}),
    ...(typeof category_anchor_id === "string" ? { category_anchor_id } : {})
  };
}
