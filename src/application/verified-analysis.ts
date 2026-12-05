import type { Pool, PoolClient } from "pg";
import type { CatalogPrice } from "../../contracts/catalog-v1.d.ts";
import type { ProcurementReductionResponse } from "../../contracts/procurement-reduction-v1.d.ts";
import type {
  VerifiedAnalysisAnswer, VerifiedPrice, VerifiedPrices
} from "../../contracts/verified-analysis-v1.d.ts";
import { beijingQueryDay, loadCatalogApplicability, priceEnd, validDay } from "./catalog-applicability.ts";
import { catalogAwards, localPricePeriods, priceSource, traumaPriceIdentity } from "./catalog-web-prices.ts";
import { requestAgent, type PolicyAgentConfig } from "./policy-agent.ts";
import { readPriceSnapshot } from "./procurement-query.ts";
import { canReadProcurementReductions, queryProcurementReductions } from "./procurement-reduction.ts";
import { parsePriceIntent, priceIntentPayload, priceQuestionScope } from "./verified-analysis-intent.ts";
import type { CurrentWebAccess } from "./web-access.ts";

type Operation = NonNullable<ReturnType<typeof priceQuestionScope>>["operation"];
type VerifiedScope = Extract<NonNullable<ReturnType<typeof parsePriceIntent>>, { intent: object }>;
type LocalPrice = Extract<CatalogPrice, { source: object }>;
type CandidatePrice = { snapshot: LocalPrice; replaced_on: string | null };

export function canReadVerifiedAnalysis(access: CurrentWebAccess | undefined, operation: Operation) {
  return !!(access?.group && access.permissions?.analysis && access.permissions.catalog && access.permissions.price_history &&
    (operation !== "reduction" || canReadProcurementReductions(access)));
}

function https(raw: string) {
  const url = URL.parse(raw);
  return url?.protocol === "https:" && !url.username && !url.password;
}

function insufficient(message: string, analysis?: VerifiedAnalysisAnswer["analysis"]): VerifiedAnalysisAnswer {
  return { mode: "agent", status: "insufficient", message, citations: [], ...(analysis && { analysis }) };
}

function answered(message: string, analysis: VerifiedAnalysisAnswer["analysis"]): VerifiedAnalysisAnswer {
  return { mode: "agent", status: "answered", message, citations: [], analysis };
}

const agentMessages = {
  agent_timeout: "AI 分析服务响应超时，请重试。仍可查耗材和报价、查阅政策原文。",
  agent_unavailable: "AI 分析服务暂不可用。仍可查耗材和报价、查阅政策原文。",
  agent_error: "AI 分析服务返回异常，请稍后重试。"
} as const;

export function dataAgentFailure(status: keyof typeof agentMessages): VerifiedAnalysisAnswer {
  return { mode: "agent", status, message: agentMessages[status], citations: [] };
}

function subjectIdentity(price: LocalPrice) {
  const { source } = price;
  const { trauma_award: trauma, spine_award: spine, sports_award: sports, system_award: system } = source;
  if (trauma) return ["trauma", traumaPriceIdentity(trauma), trauma.other_fee_basis];
  if (spine?.subject_code) return ["spine", spine.subject_code, spine.parent_system_code, spine.category,
    spine.bidding_group, spine.qualification];
  if (sports?.product_code && sports.registration) return ["sports", sports.basis, sports.category, sports.category_number,
    sports.bidding_group, sports.registrant, sports.registration, sports.product_code, sports.model, sports.volume_cm3];
  if (system) return ["system", system.system_code, system.system_type, system.category];
  return null;
}

function priceBasis(price: LocalPrice) {
  return JSON.stringify([price.subject_kind, price.product_system, price.applicant, subjectIdentity(price),
    price.price_type, price.currency, price.unit, price.pack_quantity, price.service_fee_basis]);
}

function feeBasis(text: string) {
  if (/未单列|未披露|未明确|待核|不详|未知|待确认/.test(text)) return null;
  if (/不含|另列|另计|另付/.test(text)) return "excluded";
  if (/含.*服务费|服务费.*已含/.test(text)) return "included";
  return null;
}

function cents(amount: string) {
  const [integer, fraction = ""] = amount.split(".");
  return BigInt(integer) * 100n + BigInt(fraction.padEnd(2, "0"));
}

function priceDifference(value: bigint) {
  return String(value / 100n) + "." + String(value % 100n).padStart(2, "0");
}

async function publishedPrices(db: PoolClient, scope: VerifiedScope) {
  const { intent: { regions, round_id, subject_code, date }, fee, unit } = scope;
  const { rows } = await db.query<CandidatePrice>(`
    SELECT projection.snapshot, replacement.replaced_on
    FROM orth_catalog.price_v1 p
    JOIN orth_catalog.catalog_price_v1 projection USING (price_id)
    CROSS JOIN LATERAL (
      SELECT count(*) > 0 AS superseded, min(s.effective_from) AS replaced_on
      FROM orth_catalog.price_v1 s WHERE s.supersedes_price_id = p.price_id
    ) replacement
    WHERE p.region = ANY($1::text[]) AND p.round_id = $2 AND p.hospital_id IS NULL
      AND (NOT replacement.superseded OR $4::text < replacement.replaced_on)
      AND lower($3) = ANY(ARRAY[lower(p.kit_version_id),
        lower(p.source#>>'{trauma_award,component_code}'), lower(p.source#>>'{trauma_award,specification_code}'),
        lower(p.source#>>'{spine_award,subject_code}'), lower(p.source#>>'{sports_award,product_code}')])
    ORDER BY p.region, p.price_id
    LIMIT 101
  `, [regions, round_id, subject_code, date]);
  if (rows.length > 100) return insufficient("证据不足。该编码对应多个价格对象，请补充可唯一定位的品规编码。");

  const applicability = date ? await loadCatalogApplicability(db, date, null) : null;
  const awards = date ? await catalogAwards(db, [round_id]) : [];
  const groups = new Map(regions.map(region => [region, new Map<string, { basis: string; quote: VerifiedPrice }>()]));
  const missing = new Set<string>();
  const mismatched = new Set<string>();
  for (const { snapshot: price, replaced_on } of rows) {
    const { region } = price;
    const source = priceSource(price);
    const serviceFee = feeBasis(price.service_fee_basis);
    if (date && ((price.effective_from && price.effective_from > date) ||
        (price.effective_to && price.effective_to <= date))) continue;
    if (!subjectIdentity(price) || !source?.title || !source.location || !price.source.sheet_name ||
        !/^[a-f0-9]{64}$/.test(price.source.sha256) || !https(price.source.notice_url) || !price.source.notice_title ||
        !validDay(price.effective_from) || !/^\d+(?:\.\d{1,2})?$/.test(price.amount) || !price.unit) {
      missing.add(region);
      continue;
    }
    if (price.price_type !== "正式中选价" || (fee && serviceFee !== fee && serviceFee !== null) || (unit && price.unit !== unit)) {
      mismatched.add(region);
      continue;
    }
    if (!serviceFee) {
      missing.add(region);
      continue;
    }
    const localPeriods = applicability && localPricePeriods(price, applicability, awards, replaced_on ?? undefined);
    const application = localPeriods?.applications[0];
    if (applicability && !application) {
      if (localPeriods?.pending) missing.add(region);
      continue;
    }
    const basis = priceBasis(price);
    const effective_from = application?.effective_from ?? price.effective_from;
    const effective_to_exclusive = application?.effective_to_exclusive ?? priceEnd(price);
    const execution_source = application?.source ??
      { title: price.source.notice_title, url: price.source.notice_url, location: "执行通知" };
    const quote: VerifiedPrice = {
      path: "/analysis/price-sources/" + encodeURIComponent(price.price_id),
      source, execution_source, region, subject: price.product_system, subject_kind: price.subject_kind,
      amount: price.amount, price_type: price.price_type, currency: price.currency, unit: price.unit,
      service_fee_basis: price.service_fee_basis, pack_quantity: price.pack_quantity, effective_from, effective_to_exclusive
    };
    const key = JSON.stringify([basis, effective_from, effective_to_exclusive]);
    const records = groups.get(region)!;
    const existing = records.get(key);
    if (existing && cents(existing.quote.amount) !== cents(quote.amount)) {
      return insufficient("证据不足。" + region + "同口径、同一执行期的正式中选价存在金额冲突。");
    }
    if (!existing) records.set(key, { basis, quote });
  }

  const operation = scope.intent.operation;
  if (operation === "reduction") throw new Error("Price query requires a price operation");
  const results = { operation, round_id, subject_code: subject_code!, date, comparison: null,
    regions: regions.map(region => {
      const quotes = [...groups.get(region)!.values()].map(item => item.quote);
      return { region, count: quotes.length, quotes };
    }) } satisfies VerifiedPrices;

  if (mismatched.size && results.regions.some(({ region, count }) => !count && mismatched.has(region))) {
    return insufficient("口径不一致。已发布记录的正式价格类型、计价单位或服务费口径与所问范围不一致。");
  }
  const missingRegions = regions.filter(region => missing.has(region) || !groups.get(region)!.size);
  if (missingRegions.length) return insufficient("证据不足。" + missingRegions.join("、") +
    (date ? "缺少该查询日适用的正式中选价及完整执行依据。" : "缺少同轮次、可回查原件的正式中选价或完整计价依据。"));
  if (operation === "count_prices") {
    return answered("按省统计所问轮次和编码中可回查的正式中选价，重复原件合并计数。", results);
  }

  const [left, right] = regions.map(region => [...groups.get(region)!.values()]);
  if (left.length !== 1 || right.length !== 1) {
    return insufficient("证据不足。省内有多个适用期、计价对象或金额，无法确认唯一可比的一对。");
  }
  if (left[0].basis !== right[0].basis) {
    return insufficient("口径不一致。两省的计价对象、币种、单位、包装数量或服务费口径不同。");
  }
  const a = cents(left[0].quote.amount);
  const b = cents(right[0].quote.amount);
  const [higher, lower] = a >= b ? [regions[0], regions[1]] : [regions[1], regions[0]];
  const difference = priceDifference(a >= b ? a - b : b - a);
  const conclusion = a === b ? "两省已发布的同口径中选价相同。"
    : `${higher}比${lower}高 ${difference} ${left[0].quote.unit}。`;
  return answered(conclusion, { ...results, comparison: { ordered_regions: [higher, lower], difference } });
}

const reductionGaps = {
  award_evidence_missing: "缺少正式中选价及当地适用依据",
  baseline_evidence_missing: "缺少同地区基准价",
  non_comparable_price_type: "价格类型不符",
  incompatible_basis: "计价对象、币种、单位、服务费或时间口径不符",
  invalid_amount: "缺少有效金额",
  conflicting_prices: "同一对象的已发布金额有冲突"
} satisfies Record<ProcurementReductionResponse["gaps"][number], string>;

async function publishedReductions(db: PoolClient, access: CurrentWebAccess, scope: VerifiedScope, today: string) {
  const { category, fee, unit, intent: { regions, round_id, baseline_round_id, date, subject_code } } = scope;
  const asOf = date ?? today;
  const results = [];
  for (const region of regions) {
    const result = await queryProcurementReductions(db, access, { category, round_id, region, date: asOf });
    if (!result) return insufficient("当前账号没有可比降幅访问权限。");
    const groups = result.groups.flatMap(group => {
      if (baseline_round_id && group.baseline_round_id !== baseline_round_id ||
          fee && group.service_fee !== fee || unit && group.unit !== unit) return [];
      if (!subject_code) return [group];
      const pairs = group.pairs.filter(pair => pair.award.subject_key.toLowerCase() === subject_code.toLowerCase());
      return pairs.length ? [{ ...group, pairs, sample_count: pairs.length, statistics: null }] : [];
    });
    results.push({ ...result, groups, path: "/procurement?" + new URLSearchParams({
      category, round_id, region, date: asOf
    }) + "#procurement-reductions" });
  }
  const missing = results.filter(result => !result.groups.length);
  const available = results.filter(result => result.groups.length);
  const analysis = available.length ? { operation: "reduction" as const, results: available } : undefined;
  if (missing.length) {
    const reasons = missing.map(result => result.region + " " + (result.gaps.map(gap => reductionGaps[gap]).join("、") ||
      "没有符合所问编码或计价口径的已发布价格对")).join("；");
    return insufficient("证据不足。" + reasons + "。", analysis);
  }
  return answered("可比降幅按同地区的已发布基准价和正式中选价计算，每个计价对象在同组计一次。负值表示涨价。", analysis);
}

export async function askVerifiedData(pool: Pool, config: PolicyAgentConfig,
  scope: NonNullable<ReturnType<typeof priceQuestionScope>>, readAccess: () => Promise<CurrentWebAccess>, now: Date) {
  const today = beijingQueryDay(now);
  const selection = await requestAgent(config, priceIntentPayload(scope, today));
  const access = await readAccess();
  if (!canReadVerifiedAnalysis(access, scope.operation)) return { access, answer: null };
  if (selection.status !== "received") return { access, answer: dataAgentFailure(selection.status) };
  const verified = parsePriceIntent(selection.body, scope, today);
  if (!verified) return { access, answer: dataAgentFailure("agent_error") };
  if ("message" in verified) return { access, answer: insufficient(verified.message) };
  const answer = await readPriceSnapshot(pool, db => scope.operation === "reduction"
    ? publishedReductions(db, access, verified, today) : publishedPrices(db, verified));
  const current = await readAccess();
  return { access: current, answer: canReadVerifiedAnalysis(current, scope.operation) ? answer : null };
}
