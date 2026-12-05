import express from "express";
import type { Pool } from "pg";
import type { IndexedPolicy, PolicyAgentAnswer, PolicyAnswer, PolicyCitation, PolicyIndexDirectory } from "../../contracts/policy-analysis-v1.d.ts";
import type { PolicyMetadata } from "../../contracts/policy-library-v1.d.ts";
import { dossierId } from "../dossier-file.ts";
import { policyVersionUrl } from "../policy-display.ts";
import { webShell } from "./catalog-web.ts";
import { selectPolicyEvidence, type PolicyAgentConfig } from "./policy-agent.ts";
import { askVerifiedData, canReadVerifiedAnalysis, dataAgentFailure } from "./verified-analysis.ts";
import { priceQuestionScope } from "./verified-analysis-intent.ts";
import { denyFeature, type CurrentWebAccess } from "./web-access.ts";

type Aspect = PolicyCitation["aspect"];
type IndexedVersion = Pick<IndexedPolicy, "id" | "policy_id">;
type AgentScope = { version?: IndexedVersion };
type Match = {
  id: string; policy_id: string; version_label: string; metadata: PolicyMetadata;
  paragraph_id: string; section_title: string; body: string; hits: number; position: number; matched_terms: string[];
};

const timeQuestion = /何时|什么时候|哪天|哪一[日天]|几[月日号]|日期|时间|开始|生效|多久|采购周期|几年|挂网/;
const institutionQuestion = /适用|哪些.{0,6}(机构|医院)|医疗机构|公立|军队|采购主体|覆盖范围/;
const executionEvidence = /(?:\d{4}年\s*)?\d{1,2}月\s*\d{1,2}日[^。；]{0,12}(?:执行|生效|实施)|\d{4}年\s*\d{1,2}月[^。；]{0,6}执行|具体执行日期[^。；]{0,20}确定|(?:执行|生效|实施)[^。；]{0,8}\d{4}年\s*\d{1,2}月/;
const institutionEvidence = /(?:公立|军队|报量|医保协议|采购主体).{0,32}(?:医疗机构|医院)|医疗机构.{0,32}(?:均应|具备.*资质|含驻.*军队)/;
const priceQuestion = /价[格款]|中选价|成交价|单价|品规价|部件价|系统价|报价|多少钱|多少元|[每单][件套支](?:价|.{0,4}多少)/;
const transactionQuestion = /成交|订单|发票|结算金额|实际.{0,12}(?:采购|执行|使用)|(?:医院|院区).{0,14}(?:买了|采购记录|采购量)/;
const listingEvidence = /\d{1,2}月\s*\d{1,2}日[^。；]{0,120}挂网|挂网(?:时间|日期)[^。；]{0,10}\d{1,2}月/;
const durationEvidence = /(?:(?:采购|接续)周期|自.+?执行).{0,32}(?:[一二三四五六七八九十\d]+年)|为期[一二三四五六七八九十\d]+年/;
const provinceSuffix = /(?:壮族自治区|回族自治区|维吾尔自治区|特别行政区|自治区|省|市)$/u;
const provinceNames = "北京 天津 河北 山西 内蒙古 辽宁 吉林 黑龙江 上海 江苏 浙江 安徽 福建 江西 山东 河南 湖北 湖南 广东 广西 海南 重庆 四川 贵州 云南 西藏 陕西 甘肃 青海 宁夏 新疆 香港 澳门 台湾".split(" ");
const national = /^(?:国家|全国|国采)$/;
const agentRoundToken = /\b(?=[a-z0-9-]*\d)[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/gi;

function validQuestion(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= 300 && !/[\0\uD800-\uDFFF]/u.test(value);
}

function questionInputs(body: { question?: unknown; previous_questions?: unknown } | undefined) {
  const { question, previous_questions: history = [] } = body ?? {};
  if (!validQuestion(question) || !Array.isArray(history) || history.length > 8 || !history.every(validQuestion)) return null;
  const normalize = (text: string) => text.normalize("NFKC").trim();
  return { question: normalize(question), history: history.map(normalize) };
}

function aspects(question: string): Exclude<Aspect, "related">[] {
  const date = requestedDate(question);
  const asksTime = timeQuestion.test(question) || !!(date.year || date.monthDay) && /执行|生效|实施/.test(question);
  return [...(asksTime ? ["time" as const] : []),
    ...(institutionQuestion.test(question) ? ["institutions" as const] : [])];
}

function regionNames(available: string[], question: string) {
  const known = new Map(provinceNames.map(name => [name, name]));
  for (const label of available) {
    const short = label.replace(provinceSuffix, "");
    if (short.length >= 2 && !national.test(short)) known.set(short, label);
  }
  const named = [...known].filter(([short]) => question.includes(short)).map(([, label]) => label);
  if (named.length) return named;
  if (/国家|全国|国采/.test(question)) return [available.find(label => national.test(label)) ?? "国家"];
  return [];
}

function roundIn(question: string) {
  return question.match(/\b[a-z]{2,}-[a-z]*\d{4}-\d+\b/i)?.[0] ?? "";
}

function subject(question: string, regions: string[]) {
  let value = question;
  for (const region of regions) {
    value = value.replaceAll(region, " ").replaceAll(region.replace(provinceSuffix, ""), " ");
  }
  return value.replace(/\b[a-z]{2,}-[a-z]*\d{4}-\d+\b/gi, " ")
    .replace(/\d{4}[-年]\s*\d{1,2}(?:[-月]\s*\d{1,2}日?)?月?|\d{1,2}月\s*\d{1,2}日/g, " ")
    .replace(/什么时候|哪些机构|医疗机构|采购主体|适用范围|覆盖范围|哪些医院|执行时间|执行日期|执行安排|执行细则|采购周期|政策文件|国家层面|国采层面|分别|具体|哪些|何时|哪天|哪一[日天]|几[月日号年]|时间|日期|开始|生效|执行|多久|周期|指导|挂网|公布|发文|发布|公立|军队|适用|机构|医院|范围|国家|全国|该地区|请问|一下|怎么|如何|是否|多少|要求|什么|为什么|在哪|有何区别|差异|规定|通知|了吗|对|的|和|与|那|呢|于|从/g, " ")
    .replace(/[^\p{L}\p{N}-]+/gu, " ")
    .trim();
}

function evidenceFor(aspect: Exclude<Aspect, "related">, question: string) {
  if (aspect === "institutions") return institutionEvidence;
  if (/多久|几年|周期/.test(question) && !/何时|什么时候|哪天|日期|开始/.test(question)) return durationEvidence;
  if (/挂网/.test(question) && !/执行|生效/.test(question)) return listingEvidence;
  return executionEvidence;
}

function requestedDate(question: string) {
  const full = /(?<![a-z0-9-])((?:19|20)\d{2})\s*(?:年(?:\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?)?|[-/](\d{1,2})(?:[-/](\d{1,2}))?)/i.exec(question);
  const local = full ? null : /(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?/.exec(question);
  const year = full?.[1] ?? "";
  const month = full?.[2] ?? full?.[4] ?? local?.[1];
  const day = full?.[3] ?? full?.[5] ?? local?.[2];
  const monthDay = [month, day].flatMap(part => part ? [part.padStart(2, "0")] : []).join("-");
  return { year, monthDay };
}

function expectedDate(match: Match, evidence: RegExp) {
  if (evidence === executionEvidence) return match.metadata.execution_date ?? match.metadata.guidance_month;
  if (evidence === listingEvidence) return match.metadata.listing_date;
  return null;
}

function containsDate(text: string, isoDate: string) {
  const [year, month, day] = isoDate.split("-");
  const value = text.replace(/\s/gu, "");
  if (value.includes(isoDate) || value.includes(year + "年" + Number(month) + "月" + (day ? Number(day) + "日" : ""))) return true;
  // A day without a year can follow the full date earlier in the same sentence.
  if (day) {
    const local = new RegExp(`(?<!\\d)0?${Number(month)}月0?${Number(day)}日`, "g");
    for (const hit of value.matchAll(local)) {
      const prefix = value.slice(0, hit.index);
      const precedingYear = [...prefix.matchAll(/(\d{4})年/g)].at(-1)?.[1];
      if (!precedingYear || precedingYear === year) return true;
    }
  }
  return false;
}

function matchesDateScope(match: Match, evidence: RegExp, scope: ReturnType<typeof requestedDate>) {
  if (!scope.year && !scope.monthDay) return true;
  if (evidence === durationEvidence) {
    return !scope.year || (match.metadata.execution_date ?? match.metadata.guidance_month ?? match.metadata.published_date)
      .startsWith(scope.year);
  }
  const date = expectedDate(match, evidence);
  if (date) return (!scope.year || date.startsWith(scope.year)) &&
    (!scope.monthDay || date.slice(5).startsWith(scope.monthDay));
  const year = scope.year || match.metadata.published_date.slice(0, 4);
  return scope.monthDay ? containsDate(match.body, year + "-" + scope.monthDay)
    : new RegExp(`(?<!\\d)${year}(?:年|[-/])`).test(match.body);
}

function verifiedPolicyDate(text: string, date: string, evidence: RegExp): PolicyCitation["date"] {
  const kind = evidence === listingEvidence ? "listing" : date.length === 7 ? "guidance" : "execution";
  const action = kind === "listing" ? "挂网" : "(?:执行|生效|实施)";
  const beforeDate = new RegExp(action + "(?:时间|日期)?(?:为|定于|自|从|于|是|[:：])?$");
  const location = kind === "listing" ? "(?:在[^，、；。]{1,140})?" : "";
  const afterDate = new RegExp("^" + location + "(?:起|开始|正式|全省|全面|统一)*" + action + "(?!周期|结束|情况)");
  const original = text.normalize("NFKC").replace(/\s/gu, "");
  for (const match of original.matchAll(/(?<!\d)(?:(\d{4})年)?(\d{1,2})月(?:(\d{1,2})日)?|(?<!\d)(\d{4})-(\d{2})(?:-(\d{2}))?(?!\d)/g)) {
    const prefix = original.slice(0, match.index);
    const explicitYear = match[1] ?? match[4] ?? [...prefix.matchAll(/(\d{4})(?:年|-(?=\d{2}))/g)].at(-1)?.[1];
    const month = (match[2] ?? match[5]).padStart(2, "0");
    const day = (match[3] ?? match[6])?.padStart(2, "0");
    const clause = prefix.split(/[，；。]/).at(-1) ?? "";
    if (/预计|拟于|暂定|原定|建议|延期|推迟|尚未|如无异议/.test(clause)) continue;
    if (explicitYear && [explicitYear, month, day].filter(Boolean).join("-") === date &&
        (beforeDate.test(prefix) || afterDate.test(original.slice(match.index + match[0].length)))) return { kind, value: date };
  }
}

function quote(match: Match, aspect: Aspect, evidence?: RegExp, scope?: ReturnType<typeof requestedDate>,
    agent = false): PolicyCitation | null {
  const sentences = match.body.match(/[^。！？]+[。！？]?/gu) ?? [match.body];
  const date = evidence && expectedDate(match, evidence);
  const needsDate = agent && (evidence === executionEvidence || evidence === listingEvidence);
  let first = evidence ? sentences.findIndex(sentence =>
    (needsDate ? !!date && !!verifiedPolicyDate(sentence, date, evidence) : evidence.test(sentence) && (!date || containsDate(sentence, date))) &&
    (aspect !== "time" || !scope || matchesDateScope({ ...match, body: sentence }, evidence, scope))) : 0;
  if (first < 0) return null;
  if (!evidence) {
    const score = (sentence: string) => match.matched_terms.filter(term => sentence.toLowerCase().includes(term)).length;
    first = sentences.reduce((best, current, index) => score(current) > score(sentences[best]) ? index : best, 0);
  }
  const end = aspect === "time" && sentences[first + 1]?.includes("具体执行日期") ? first + 2 : first + 1;
  const excerpt = Array.from(sentences.slice(first, end).join("").trim()).slice(0, 650).join("");
  const verified = needsDate && date && evidence ? verifiedPolicyDate(excerpt, date, evidence) : undefined;
  if (needsDate && !verified) return null;
  return {
    policy_id: match.policy_id, version_id: match.id, version_label: match.version_label,
    published_date: match.metadata.published_date, region: match.metadata.region, title: match.metadata.title,
    section: match.section_title, paragraph_id: match.paragraph_id,
    path: policyVersionUrl(match) + "#" + match.paragraph_id, excerpt, aspect,
    ...(agent && { round: match.metadata.round, ...(verified && { date: verified }) })
  };
}

function answer(status: PolicyAnswer["status"], message: string, citations: PolicyCitation[] = []): PolicyAnswer {
  return { mode: "local_extractive", status, message, citations };
}

const findSegments = `
  WITH query AS (SELECT orth_catalog.policy_index_terms($1) AS terms, orth_catalog.policy_index_terms($4) AS focus),
  candidates AS (
    SELECT s.id, s.policy_id, f.version_label, f.metadata, s.paragraph_id, s.section_title, s.body, s.position,
           overlap.matched_terms, cardinality(overlap.matched_terms) AS hits, relevance.hits AS focus_hits
      FROM orth_catalog.policy_index_segment_v1 s
      JOIN orth_catalog.policy_index_file_v1 f ON f.id = s.id
      CROSS JOIN query
      CROSS JOIN LATERAL (
        SELECT ARRAY(SELECT term FROM unnest(query.terms) AS q(term) WHERE q.term = ANY(s.terms)) AS matched_terms
      ) overlap
      CROSS JOIN LATERAL (
        SELECT count(*) AS hits FROM unnest(query.focus) q(term)
         WHERE q.term = ANY(s.terms) OR q.term = ANY(orth_catalog.policy_index_terms(concat_ws(' ',
           f.metadata->>'title', f.metadata->>'category', f.metadata->>'document_number', f.metadata->>'round')))
      ) relevance
     WHERE (CASE WHEN $6::uuid IS NULL THEN f.current_version ELSE f.policy_id = $6 AND f.id = $7::uuid END)
       AND NOT s.heading AND s.terms && query.terms
       AND (cardinality($2::text[]) = 0 OR f.metadata->>'region' = ANY($2))
       AND ($3 = '' OR CASE WHEN $8 THEN lower(f.metadata->>'round') = lower($3)
         ELSE lower($3) = ANY(orth_catalog.policy_index_terms(f.metadata->>'round')) END)
       AND ($5 = '' OR $5 = ANY(ARRAY[
         left(f.metadata->>'published_date',4), left(f.metadata->>'execution_date',4),
         left(f.metadata->>'listing_date',4), left(f.metadata->>'guidance_month',4)
       ]))
       AND relevance.hits >= ceil(cardinality(query.focus) * 0.5)
  ), ranked AS (
    SELECT *, row_number() OVER (PARTITION BY id ORDER BY focus_hits DESC, hits DESC, position) AS rank
    FROM candidates
  )
  SELECT * FROM ranked WHERE rank <= 40 ORDER BY focus_hits DESC, hits DESC, position, id LIMIT 240
`;

async function askPolicy(pool: Pool, question: string, history: string[], agentScope?: AgentScope) {
  if (transactionQuestion.test(question)) return answer("insufficient",
    "证据不足。政策文件可核对适用机构与执行安排。核实某家医院是否实际成交，需要该院及具体产品对应的采购或成交原始记录。");
  if (priceQuestion.test(question)) return answer("insufficient",
    "证据不足。请在耗材查询核对对应对象的公开报价及计价口径。品规单件价需要明确到具体品规的原始报价。");
  const { rows } = await pool.query<{ region: string }>(`
    SELECT DISTINCT metadata->>'region' AS region FROM orth_catalog.policy_version_v1
  `);
  const available = rows.map(({ region }) => region);
  const explicit = regionNames(available, question);
  const prior = [...history].reverse();
  const elliptical = question.length <= 28 && !/[A-Z]+[-\d]|\d{4}/i.test(question);
  const regions = explicit.length ? explicit : elliptical
    ? prior.map(value => regionNames(available, value)).find(values => values.length) ?? [] : [];
  const intent = aspects(question);
  const targets = intent.length || !elliptical || !explicit.length ? intent
    : prior.map(aspects).find(values => values.length) ?? [];
  const rounds = (text: string) => agentScope ? [...new Set(text.toLowerCase().match(agentRoundToken) ?? [])]
    : [roundIn(text)].filter(Boolean);
  const explicitRounds = rounds(question);
  const round = explicitRounds.length || !elliptical ? explicitRounds : prior.map(rounds).find(ids => ids.length) ?? [];
  if (round.length > 1) return answer("insufficient", "证据不足。请先指定一个采购轮次，以核对对应政策原文。");
  const focusOf = (text: string, named: string[]) => subject(agentScope ? text.replace(agentRoundToken, " ") : text, named);
  const focus = focusOf(question, explicit) || (elliptical
    ? prior.map(value => focusOf(value, regionNames(available, value))).find(value => /[一-鿿]{2}|[a-z0-9]{2}/i.test(value)) ?? "" : "");
  const dateScope = requestedDate(question);
  const current = await pool.query<Match>(findSegments, [question + (targets.includes("time") ? " 执行 生效 实施 采购周期 挂网" : "") +
    (targets.includes("institutions") ? " 采购主体 适用范围 公立医疗机构" : ""), regions, round[0] ?? "", focus, dateScope.year,
    agentScope?.version?.policy_id ?? null, agentScope?.version?.id ?? null, !!agentScope]);
  if (targets.length) {
    const citations: PolicyCitation[] = [];
    for (const region of regions.length ? regions : [...new Set(current.rows.map(row => row.metadata.region))].slice(0, 5)) {
      for (const aspect of targets) {
        const evidence = evidenceFor(aspect, question);
        const strictDate = agentScope && (evidence === executionEvidence || evidence === listingEvidence);
        const matches = current.rows.filter(row => row.metadata.region === region && (strictDate || evidence.test(row.body)) &&
          (aspect === "institutions" || matchesDateScope(row, evidence, dateScope)));
        const byFile = new Map<string, Match[]>();
        for (const match of matches) {
          const parts = byFile.get(match.id);
          if (parts) parts.push(match);
          else byFile.set(match.id, [match]);
        }
        const files = [...byFile.values()];
        for (const hits of agentScope ? files : files.slice(0, 3)) {
          const direct = hits.find(row => /(?:起|正式)\s*执行|具体执行日期/.test(row.body) && evidence === executionEvidence ||
            aspect === "institutions" && /(?:均应|驻闽|采购主体)/.test(row.body));
          const cited = [direct, ...hits].filter(row => row !== undefined)
            .map(row => quote(row, aspect, evidence, dateScope, !!agentScope)).find(Boolean);
          if (cited) citations.push(cited);
        }
      }
    }
    const incompleteRegions = regions.filter(region => targets.some(aspect =>
      !citations.some(citation => citation.region === region && citation.aspect === aspect)));
    const complete = !incompleteRegions.length && targets.every(aspect => citations.some(citation => citation.aspect === aspect));
    if (citations.length) return answer(complete ? "answered" : "insufficient", complete
      ? "以下是公开政策原文中的相关表述。"
      : incompleteRegions.length ? incompleteRegions.join("、") + "的部分问题缺少对应段落，已列出能够核对的公开原文。"
        : "部分问题缺少对应段落，已列出能够核对的公开原文。", citations);
  }
  const related = targets.length ? [] : current.rows.filter(row => row.hits >= 2).slice(0, 4)
    .flatMap(row => quote(row, "related", undefined, undefined, !!agentScope) ?? []);
  return related.length ? answer("answered", "找到以下相关政策段落，请结合所属地区和版本核对。", related)
    : answer("no_matches", agentScope && targets.includes("time")
      ? "证据不足。当前可读的政策中缺少与所问地区、轮次及时间相符的原文段落。可核对地区和轮次，或补充文件名称。"
      : "公开政策索引没有找到可用于回答的段落。可补充地区、采购轮次或文件关键词。");
}

const dateLabels = { execution: "执行日期", guidance: "指导执行月份", listing: "挂网日期" };

function agentAnswer(status: PolicyAgentAnswer["status"], message: string, citations: PolicyCitation[] = []): PolicyAgentAnswer {
  return { mode: "agent", status, message, citations };
}

async function askAgent(pool: Pool, config: PolicyAgentConfig, question: string, history: string[], scope: AgentScope) {
  const local = await askPolicy(pool, question, history, scope);
  if (!local.citations.length) return agentAnswer(local.status, local.message);
  const selected = await selectPolicyEvidence(config, question, history, local.citations.slice(0, 18));
  if (selected.status === "agent_timeout") return agentAnswer(selected.status, "政策问答服务响应超时，请重试。");
  if (selected.status === "agent_unavailable") return agentAnswer(selected.status, "政策问答服务暂不可用，请稍后重试。");
  if (selected.status !== "selected") return agentAnswer(selected.status, "政策问答服务返回异常，请稍后重试。");

  // Recheck publication after the network call. Unpinned searches also require the version still to be current.
  const { rows: readable } = await pool.query<{ id: string }>(`
    SELECT id FROM orth_catalog.policy_index_file_v1
    WHERE id = ANY($1::uuid[]) AND ($2 OR current_version)
  `, [[...new Set(local.citations.map(citation => citation.version_id))], !!scope.version]);
  const readableIds = new Set(readable.map(row => row.id));
  const citations = selected.citations.filter(citation => readableIds.has(citation.version_id));
  const dated = new Map<string, PolicyCitation>();
  const scopeKey = (citation: PolicyCitation) => JSON.stringify([citation.region, citation.round, citation.aspect, citation.date?.kind]);
  for (const citation of local.citations) {
    if (citation.date && readableIds.has(citation.version_id)) {
      dated.set(JSON.stringify([scopeKey(citation), citation.date.value]), citation);
    }
  }
  const dateClaims = [...dated.values()];
  if (new Set(dateClaims.map(scopeKey)).size < dateClaims.length) {
    return agentAnswer("insufficient", "证据不足。同一地区、轮次的政策原文列出了不同日期，请核对相关文件。", dateClaims);
  }
  if (!citations.length) return agentAnswer("insufficient", "证据不足。当前可读的原文段落无法确认本次答复。");
  const coverage = new Set(citations.map(scopeKey));
  const complete = local.status === "answered" && local.citations.every(citation => coverage.has(scopeKey(citation)));
  const facts = citations.flatMap(({ region, round, date }) => date ?
    [`${region} ${round} ${dateLabels[date.kind]}为 ${date.value}。`] : []);
  const conclusion = [...new Set(facts)].join("");
  return agentAnswer(complete ? "answered" : "insufficient", complete
    ? conclusion || local.message
    : "证据不足。部分地区、轮次或问题缺少可确认的原文。" + conclusion, citations);
}

const indexedPolicyFields = `id,policy_id,version_label,published_date,metadata->>'region' AS region,
  metadata->>'title' AS title,algorithm AS index_version,run_id::text,current_version`;

export function createPolicyAnalysisRouter(pool: Pool, agent?: PolicyAgentConfig, now = () => new Date()) {
  const router = express.Router();
  router.get("/analysis", (_req, res) => { webShell(res, "AI 分析", "analysis"); });
  router.get("/analysis/price-sources/:priceId", (req, res) => {
    const access: CurrentWebAccess | undefined = res.locals.webAccess;
    if (!canReadVerifiedAnalysis(access, "compare_prices")) {
      denyFeature(res, req.originalUrl, !!access?.group);
      return;
    }
    const { priceId } = req.params;
    if (!/^[a-z0-9_-]{1,100}$/i.test(priceId)) { res.sendStatus(404); return; }
    res.redirect(303, "/catalog/quotes/" + encodeURIComponent(priceId));
  });
  router.get("/api/v1/analysis/files", async (req, res) => {
    const { page = "1", q = "" } = req.query;
    if (typeof page !== "string" || !/^[1-9]\d{0,4}$/.test(page) ||
        typeof q !== "string" || q.length > 200 || q.includes("\0")) {
      res.status(400).json({ error: "invalid_file_search" });
      return;
    }
    const size = 12;
    const { rows } = await pool.query<IndexedPolicy>(`
      SELECT ${indexedPolicyFields} FROM orth_catalog.policy_index_file_v1
      WHERE current_version AND strpos(lower(concat_ws(' ',metadata->>'title',metadata->>'region',metadata->>'document_number')),lower($1)) > 0
      ORDER BY published_date DESC,policy_id OFFSET $2 LIMIT $3`, [q.trim(), (Number(page) - 1) * size, size + 1]);
    res.json({ items: rows.slice(0, size), has_more: rows.length > size });
  });
  router.get("/api/v1/analysis/files/:policyId/versions/:versionId", async (req, res) => {
    const { policyId, versionId } = req.params;
    if (!dossierId.test(policyId) || !dossierId.test(versionId)) { res.sendStatus(404); return; }
    const { rows: [file] } = await pool.query<PolicyIndexDirectory>(`
      SELECT ${indexedPolicyFields},
        (SELECT jsonb_agg(jsonb_build_object('paragraph_id',s.paragraph_id,'heading',s.heading,
          'section_title',s.section_title,'body',s.body) ORDER BY s.position)
          FROM orth_catalog.policy_index_segment_v1 s WHERE s.id = f.id) AS segments
      FROM orth_catalog.policy_index_file_v1 f WHERE policy_id = $1 AND id = $2`, [policyId, versionId]);
    if (file) res.json(file); else res.sendStatus(404);
  });
  router.post("/api/v1/analysis/questions", express.json({ limit: "16kb" }), async (req, res) => {
    const input = questionInputs(req.body);
    if (!input) {
      res.status(400).json({ error: "invalid_question" });
      return;
    }
    res.json(await askPolicy(pool, input.question, input.history));
  });
  router.post("/api/v1/analysis/agent/questions", express.json({ limit: "16kb" }), async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const input = questionInputs(req.body);
    const { version } = req.body ?? {};
    if (!input ||
        (version !== undefined && (!version || typeof version.policy_id !== "string" || !dossierId.test(version.policy_id) ||
          typeof version.id !== "string" || !dossierId.test(version.id)))) {
      res.status(400).json({ error: "invalid_question" });
      return;
    }
    const readAccess: (() => Promise<CurrentWebAccess>) | undefined = res.locals.readWebAccess;
    const data = !version && priceQuestionScope(input.question, input.history);
    const access: CurrentWebAccess | undefined = res.locals.webAccess;
    const canAskPolicy = (current: CurrentWebAccess | undefined) =>
      !!(current?.group && current.permissions?.analysis && current.permissions.policies);
    let result: PolicyAgentAnswer;
    if (data) {
      if (!readAccess || !canReadVerifiedAnalysis(access, data.operation)) {
        denyFeature(res, req.originalUrl, !!access?.group);
        return;
      }
      if (!agent) result = dataAgentFailure("agent_unavailable");
      else {
        const verified = await askVerifiedData(pool, agent, data, readAccess, now());
        if (!verified.answer) {
          denyFeature(res, req.originalUrl, !!verified.access.group);
          return;
        }
        result = verified.answer;
      }
    } else {
      if (readAccess && !canAskPolicy(access)) {
        denyFeature(res, req.originalUrl, !!access?.group);
        return;
      }
      if (!agent || !readAccess) {
        res.status(503).json(agentAnswer("agent_unavailable", "政策问答服务暂不可用，可继续查阅政策原文。"));
        return;
      }
      result = await askAgent(pool, agent, input.question, input.history, { version });
      const current = await readAccess();
      if (!canAskPolicy(current)) {
        denyFeature(res, req.originalUrl, !!current.group);
        return;
      }
    }
    if (result.status === "agent_timeout") res.status(504);
    if (result.status === "agent_unavailable") res.status(503);
    if (result.status === "agent_error") res.status(502);
    res.json(result);
  });
  return router;
}
