import type { PriceIntent } from "../../contracts/verified-analysis-v1.d.ts";
import { validDay } from "./catalog-applicability.ts";
import { catalogProvinces } from "./catalog-search-regions.ts";
import { topics } from "./procurement-topics.ts";

const provinces = catalogProvinces.map(name => [name, name.replace(/(?:壮族自治区|回族自治区|维吾尔自治区|特别行政区|自治区|省|市)$/, "")] as const);
const roundNames = topics.flatMap(topic => topic.rounds.map(([id, title]) => ({ id, title, category: topic.category })));
const roundToken = /\b(?=[a-z0-9-]*\d)[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/gi;
const codePattern = /^[a-z0-9][a-z0-9_-]{1,79}$/i;
const reduction = /降幅|降价(?:了|百分|多少)|降低(?:了|百分|多少)|跌幅|涨幅|可比(?:价格)?(?:样本|价格对|配对)/;
const count = /条数|多少条|几条|各有几|各有多少(?:条|笔|个)(?:[记录报数价]|$)|记录数|报价数|样本数|多少对|几对/;
const price = /(?:价[格款]|中选价|成交价|单价|套价|品规价|部件价|系统价|报价|多少钱|多少元|比价|元\s*[/／])/;
const comparison = /比较|对比|比价|一样|相同|贵|便宜|价差|相差|差多少|各是|分别(?:[是什么]|多少元)|多少钱|多少元/;
const followup = /^(?:那|再|仅|只|其中|这些|两[地省]|这两)|呢[？?。]?$/;
function named(text: string) {
  const regionText = text.replace(/河南(?:等)?十二省(?:联盟)?|河南联盟|京津冀(?:「3\+N」)?联盟/g, " ");
  return provinces.filter(([, short]) => regionText.includes(short)).map(([name]) => name);
}
const roundIds = (text: string) => [...new Set((text.match(roundToken) ?? []).filter(value =>
  /^(?:gh-hd|lh-hd|gclh-hd|trauma-|national-)/i.test(value)).map(value => value.toLowerCase()))];

function metric(text: string): PriceIntent["operation"] | undefined {
  if (reduction.test(text)) return "reduction";
  if (count.test(text) && !/文件|政策|通知|条款/.test(text)) {
    return price.test(text) && comparison.test(text) ? "compare_and_count" : "count_prices";
  }
  return price.test(text) ? "compare_prices" : undefined;
}

export function priceQuestionScope(question: string, history: string[]) {
  const prior = question.length <= 65 && followup.test(question) ? [...history].reverse().find(value => metric(value)) ?? "" : "";
  const asksPolicy = /何时|什么时候|哪天|哪些机构|哪些医院|政策原文|政策文件/.test(question);
  const operation = metric(question) ?? (prior && !asksPolicy ? metric(prior) : undefined);
  return operation && { operation, question, prior };
}

type QuestionScope = NonNullable<ReturnType<typeof priceQuestionScope>>;
const fullDate = /(?<![\w-])(\d{4})(?:年\s*(\d{1,2})月\s*(\d{1,2})日|[-/](\d{1,2})[-/](\d{1,2}))(?!\d)/g;
const partialDate = /(?<![\w-])(?:\d{4}\s*年|\d{4}-\d{1,2}(?!\d)|\d{1,2}\s*月|去年|前年|上月|今年|上周|昨天|昨日|历史上|当时)/;
const currentDate = /截至今天|目前|现行|当前|现在|今天|此刻/;
const incompatiblePrice = /挂网价|联动价|限价|公示价|参考价|成交价|医院采购价|实际(?:采购|成交|结算)|采购量|采购金额/;

export function priceIntentPayload(scope: QuestionScope, today: string) {
  return {
    task: "interpret_verified_data_question",
    question: scope.question,
    previous_questions: scope.prior ? [scope.prior] : [],
    context: { today, operation: scope.operation, regions: catalogProvinces, rounds: roundNames }
  };
}

function codeIn(text: string, code: string) {
  return new RegExp("(?<![a-z0-9_-])" + code + "(?![a-z0-9_-])", "i").test(text);
}

function subjectCodes(text: string) {
  const terms = text.replace(roundToken, " ").replace(fullDate, " ").replace(/\d{4}\s*年/g, " ");
  return [...new Set((terms.match(/(?<![a-z0-9_-])(?:[A-Z]{1,5}\d{5,}|\d{5,})(?![a-z0-9_-])/gi) ?? [])
    .map(code => code.toLowerCase()))];
}

function namedRounds(text: string, category: string) {
  const categoryRounds = roundNames.filter(round => round.category === category);
  const exact = categoryRounds.filter(round => text.includes(round.title));
  if (exact.length) return exact;
  if (text.includes("首轮")) {
    return categoryRounds.filter(round => round.title.includes("首轮") &&
      (!/河南|十二省/.test(text.replace(/河南省/g, "")) || round.title.includes("河南")) &&
      (!/京津冀/.test(text) || round.title.includes("京津冀")));
  }
  return text.includes("接续") ? categoryRounds.filter(round => round.title.includes("接续")) : [];
}

export function parsePriceIntent(body: unknown, scope: QuestionScope, today: string):
  { intent: PriceIntent; category: string; fee: "included" | "excluded" | null; unit: string | null } | { message: string } | null {
  if (!body || typeof body !== "object" || !("intent" in body) || !body.intent || typeof body.intent !== "object") return null;
  const { operation, regions, round_id, baseline_round_id = null, subject_code, date } =
    body.intent as Record<string, unknown>;
  const incomplete = { message: "证据不足。请补充省份、采购轮次和具体产品或部件编码；查询可比降幅时可按地区提问。" };
  if (operation === "clarify") return incomplete;
  if (operation !== scope.operation || !Array.isArray(regions) ||
      !regions.every(region => typeof region === "string" && catalogProvinces.includes(region)) ||
      regions.length > 2 || regions.length !== new Set(regions).size ||
      (round_id !== null && typeof round_id !== "string") ||
      (baseline_round_id !== null && (operation !== "reduction" || typeof baseline_round_id !== "string")) ||
      (subject_code !== null && (typeof subject_code !== "string" || !codePattern.test(subject_code))) ||
      (date !== null && (typeof date !== "string" || !validDay(date) || date.startsWith("0000")))) return null;

  if (!regions.length || ((operation === "compare_prices" || operation === "compare_and_count") && regions.length !== 2) ||
      !round_id || (operation !== "reduction" && !subject_code)) return incomplete;
  const { question, prior } = scope;
  const text = question + " " + prior;
  const questionRegions = named(question);
  const askedRegions = questionRegions.length ? questionRegions : named(prior);
  if (askedRegions.length !== regions.length || askedRegions.some(region => !regions.includes(region))) {
    return { message: "证据不足。请明确指定要核对的省份；同口径价格比较需要两个省份。" };
  }
  const normalizedRound = round_id.toLowerCase();
  const questionRounds = roundIds(question);
  const askedRounds = questionRounds.length ? questionRounds : roundIds(prior);
  const categories = [...new Set(roundNames.map(round => round.category))].filter(category =>
    text.includes(category) || (category === "骨科创伤" && text.includes("创伤")) ||
    (category === "骨科脊柱" && text.includes("脊柱")));
  const roundMatches = roundNames.filter(round => round.id.toLowerCase() === normalizedRound &&
    (!categories.length || categories.includes(round.category)));
  const [round] = roundMatches;
  const byName = categories.length === 1 ? namedRounds(text, categories[0]) : [];
  const baseline = typeof baseline_round_id === "string" ? roundNames.find(entry =>
    entry.category === round?.category && entry.id.toLowerCase() === baseline_round_id.toLowerCase()) : undefined;
  const parsedRounds = [normalizedRound, ...(baseline ? [baseline.id.toLowerCase()] : [])];
  if (!round || roundMatches.length !== 1 || categories.length > 1 ||
      (baseline_round_id && (!baseline || baseline.id === round.id || !askedRounds.includes(baseline.id.toLowerCase()))) ||
      (askedRounds.length && (askedRounds.length !== parsedRounds.length || askedRounds.some(id => !parsedRounds.includes(id)))) ||
      (!askedRounds.length && (byName.length !== 1 || byName[0].id !== round.id))) {
    return { message: "证据不足。请指定一个可核的采购轮次。跨轮次降幅由同地区的已发布基准价配对计算。" };
  }

  const questionCodes = subjectCodes(question);
  const codes = questionCodes.length ? questionCodes : subjectCodes(prior);
  if (codes.length && (codes.length !== 1 || codes[0] !== subject_code?.toLowerCase()) ||
      subject_code && !codeIn(question, subject_code) && !codeIn(prior, subject_code)) return incomplete;
  const dateText = question.replace(roundToken, " ");
  const priorDateText = prior.replace(roundToken, " ");
  const hasDate = (value: string) => currentDate.test(value) || partialDate.test(value) || [...value.matchAll(fullDate)].length > 0;
  const timing = hasDate(dateText) ? dateText : priorDateText;
  const dates = [...new Set([...timing.matchAll(fullDate)].map(([, y, month, day, isoMonth, isoDay]) =>
    [y, (month ?? isoMonth).padStart(2, "0"), (day ?? isoDay).padStart(2, "0")].join("-")))];
  const requestedDate = dates[0] ?? (currentDate.test(timing) ? today : null);
  if (dates.length > 1 || (requestedDate && date !== requestedDate) || (!requestedDate && (date || partialDate.test(timing)))) {
    return { message: "证据不足。按日查询请给出一个明确日期，例如 2022-05-01。" };
  }
  if (operation !== "reduction" && incompatiblePrice.test(text)) {
    return { message: "口径不一致。两省问数基于可回查的正式中选价。挂网价、限价或实际采购记录需要各自的原始证据。" };
  }
  const excluded = /不含(?:伴随)?服务费|排除(?:伴随)?服务费|仅部件价/;
  const included = /含(?:伴随)?服务费/;
  const fee = excluded.test(text) ? "excluded" : included.test(text) ? "included" : null;
  const units = [...new Set(text.match(/元\s*\/\s*[个套件支包]/g)?.map(value => value.replace(/\s/g, "")) ?? [])];
  if (units.length > 1 || (excluded.test(text) && included.test(text.replace(excluded, "")))) {
    return { message: "口径不一致。请指定同一计价单位和服务费口径。" };
  }
  return { intent: { operation: scope.operation, regions, round_id: round.id, subject_code, date,
    ...(baseline && { baseline_round_id: baseline.id }) }, category: round.category, fee,
    unit: units[0] ?? null };
}
