import express from "express";
import type { Pool } from "pg";
import type { IndexedPolicy, PolicyAnswer, PolicyCitation, PolicyIndexDirectory } from "../../contracts/policy-analysis-v1.d.ts";
import type { PolicyMetadata } from "../../contracts/policy-library-v1.d.ts";
import { dossierId } from "../dossier-file.ts";
import { policyVersionUrl } from "../policy-display.ts";
import { webShell } from "./catalog-web.ts";

type Aspect = PolicyCitation["aspect"];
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

function validQuestion(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= 300 && !/[\0\uD800-\uDFFF]/u.test(value);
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
  const full = /(?<![a-z0-9-])((?:19|20)\d{2})\s*(?:年(?:\s*(\d{1,2})月(?:\s*(\d{1,2})日)?)?|[-/](\d{1,2})(?:[-/](\d{1,2}))?)/i.exec(question);
  const local = full ? null : /(\d{1,2})月(?:\s*(\d{1,2})日)?/.exec(question);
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

function quote(match: Match, aspect: Aspect, evidence?: RegExp, scope?: ReturnType<typeof requestedDate>): PolicyCitation | null {
  const sentences = match.body.match(/[^。！？]+[。！？]?/gu) ?? [match.body];
  const date = evidence && expectedDate(match, evidence);
  let first = evidence ? sentences.findIndex(sentence =>
    evidence.test(sentence) && (!date || containsDate(sentence, date)) &&
    (aspect !== "time" || !scope || matchesDateScope({ ...match, body: sentence }, evidence, scope))) : 0;
  if (first < 0) return null;
  if (!evidence) {
    const score = (sentence: string) => match.matched_terms.filter(term => sentence.toLowerCase().includes(term)).length;
    first = sentences.reduce((best, current, index) => score(current) > score(sentences[best]) ? index : best, 0);
  }
  const end = aspect === "time" && sentences[first + 1]?.includes("具体执行日期") ? first + 2 : first + 1;
  const excerpt = Array.from(sentences.slice(first, end).join("").trim()).slice(0, 650).join("");
  return {
    policy_id: match.policy_id, version_id: match.id, version_label: match.version_label,
    published_date: match.metadata.published_date, region: match.metadata.region, title: match.metadata.title,
    section: match.section_title, paragraph_id: match.paragraph_id,
    path: policyVersionUrl(match) + "#" + match.paragraph_id, excerpt, aspect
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
     WHERE f.current_version AND NOT s.heading AND s.terms && query.terms
       AND (cardinality($2::text[]) = 0 OR f.metadata->>'region' = ANY($2))
       AND ($3 = '' OR lower($3) = ANY(orth_catalog.policy_index_terms(f.metadata->>'round')))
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

async function askPolicy(pool: Pool, question: string, history: string[]) {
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
  const round = roundIn(question) || (elliptical ? prior.map(roundIn).find(Boolean) ?? "" : "");
  const focus = subject(question, explicit) || (elliptical
    ? prior.map(value => subject(value, regionNames(available, value))).find(value => /[一-鿿]{2}|[a-z0-9]{2}/i.test(value)) ?? "" : "");
  const dateScope = requestedDate(question);
  const current = await pool.query<Match>(findSegments, [question + (targets.includes("time") ? " 执行 生效 实施 采购周期 挂网" : "") +
    (targets.includes("institutions") ? " 采购主体 适用范围 公立医疗机构" : ""), regions, round, focus, dateScope.year]);
  if (targets.length) {
    const citations: PolicyCitation[] = [];
    for (const region of regions.length ? regions : [...new Set(current.rows.map(row => row.metadata.region))].slice(0, 5)) {
      for (const aspect of targets) {
        const evidence = evidenceFor(aspect, question);
        const matches = current.rows.filter(row => row.metadata.region === region && evidence.test(row.body) &&
          (aspect === "institutions" || matchesDateScope(row, evidence, dateScope)));
        const byFile = new Map<string, Match[]>();
        for (const match of matches) {
          const parts = byFile.get(match.id);
          if (parts) parts.push(match);
          else byFile.set(match.id, [match]);
        }
        for (const hits of [...byFile.values()].slice(0, 3)) {
          const direct = hits.find(row => /(?:起|正式)\s*执行|具体执行日期/.test(row.body) && evidence === executionEvidence ||
            aspect === "institutions" && /(?:均应|驻闽|采购主体)/.test(row.body));
          const cited = [direct, ...hits].filter(row => row !== undefined)
            .map(row => quote(row, aspect, evidence, dateScope)).find(Boolean);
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
    .flatMap(row => quote(row, "related") ?? []);
  return related.length ? answer("answered", "找到以下相关政策段落，请结合所属地区和版本核对。", related)
    : answer("no_matches", "公开政策索引没有找到可用于回答的段落。可补充地区、采购轮次或文件关键词。");
}

const indexedPolicyFields = `id,policy_id,version_label,published_date,metadata->>'region' AS region,
  metadata->>'title' AS title,algorithm AS index_version,run_id::text,current_version`;

export function createPolicyAnalysisRouter(pool: Pool) {
  const router = express.Router();
  router.get("/analysis", (_req, res) => { webShell(res, "AI 分析", "analysis"); });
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
    const { question, previous_questions: history = [] } = req.body ?? {};
    if (!validQuestion(question) || !Array.isArray(history) || history.length > 8 || !history.every(validQuestion)) {
      res.status(400).json({ error: "invalid_question" });
      return;
    }
    res.json(await askPolicy(pool, question.normalize("NFKC").trim(), history.map(value => value.normalize("NFKC").trim())));
  });
  return router;
}
