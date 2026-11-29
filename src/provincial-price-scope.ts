export const provincialPriceTypes = {
  award: "正式中选价",
  listing: "挂网价",
  reference: "联动参考价",
  payment_limit: "医保支付限额",
  bid_ceiling: "最高申报价",
  payment_standard: "医保支付标准"
} as const;

export const provincialEffects = {
  effective: "有正式执行依据",
  observed: "公开目录快照",
  notice: "公示",
  unverified: "效力待核",
  withdrawn: "已撤回"
} as const;

export const provincialServiceFees = { included: "含伴随服务费", excluded: "不含伴随服务费", unknown: "是否含伴随服务费未披露" };

export type ProvincialScope = ReturnType<typeof provincialScope>;

export function provincialScope(value: unknown, hasNotice: boolean) {
  function invalid(): never { throw new Error("省级价格清单的价格口径或执行依据无效"); }
  function object(input: unknown): Record<string, unknown> {
    if (!input || typeof input !== "object" || Array.isArray(input)) return invalid();
    return input as Record<string, unknown>;
  }
  function string(input: unknown, max = 160) {
    if (typeof input !== "string" || !input.trim() || input.length > max || /[\x00-\x1f]/.test(input)) return invalid();
    return input.trim();
  }
  function date(input: unknown) {
    if (input == null) return null;
    const literal = string(input, 10);
    const parsed = new Date(literal + "T00:00:00Z");
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(literal) || Number.isNaN(+parsed) ||
      parsed.toISOString().slice(0, 10) !== literal) return invalid();
    return literal;
  }
  const input = object(value);
  const kind = string(input.kind);
  const effect = string(input.effect);
  const serviceFee = string(input.serviceFee);
  if (!Object.hasOwn(provincialPriceTypes, kind) || !Object.hasOwn(provincialEffects, effect) ||
    !Object.hasOwn(provincialServiceFees, serviceFee) || input.currency !== "CNY") return invalid();
  const effectiveFrom = date(input.effectiveFrom);
  const effectiveThrough = date(input.effectiveThrough);
  const observedOn = date(input.observedOn);
  const basis = input.basis == null ? null : string(input.basis, 1_000);
  if ((effect === "effective" && (!hasNotice || !basis || !effectiveFrom)) ||
    (effect === "observed" && !observedOn) ||
    (effectiveThrough && (!effectiveFrom || effectiveThrough < effectiveFrom))) return invalid();
  const fields = input.amountFields;
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > 8) return invalid();
  const amountFields = fields.map(field => string(field));
  if (new Set(amountFields).size !== amountFields.length) return invalid();
  const fieldsForLabel = input.labelFields;
  if (!Array.isArray(fieldsForLabel) || !fieldsForLabel.length || fieldsForLabel.length > 8) return invalid();
  const labelFields = fieldsForLabel.map(field => string(field));
  if (new Set(labelFields).size !== labelFields.length) return invalid();
  const unit = input.unit == null ? null : string(input.unit, 40);
  const unitField = input.unitField == null ? null : string(input.unitField);
  if (unit && unitField) return invalid();
  return {
    region: string(input.region, 40), series: string(input.series),
    kind: kind as keyof typeof provincialPriceTypes, effect: effect as keyof typeof provincialEffects,
    currency: input.currency, serviceFee: serviceFee as keyof typeof provincialServiceFees,
    effectiveFrom, effectiveThrough, observedOn, basis, amountFields, labelFields, unit, unitField
  };
}

export function positionLabel(position: Record<string, string | number> | null) {
  if (!position) return null;
  const { member, sheet, page, row, record, cell } = position;
  return [member ?? sheet ?? (page ? `第 ${page} 页` : null),
    record ? `第 ${record} 条` : row ? `第 ${row} 行` : null, cell].filter(Boolean).join(" · ");
}
