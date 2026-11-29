import type { Pool } from "pg";
import type { ProcurementPriceCoverage, ProcurementTopicsResponse } from "../../contracts/procurement-v1.d.ts";
import type { PriceSearchResult, SportsPriceBasis } from "../../contracts/price-v1.d.ts";
import { sportsPriceSubjects, sportsRenewal, sportsRound } from "../sports-procurement.ts";
import { priceSubjectLabels } from "./price-card.ts";

export const topics = [
  { category: "人工关节", rounds: [
    ["GH-HD2021-1", "国采首轮"],
    ["GH-HD2024-1", "协议期满接续"]
  ] },
  { category: "骨科脊柱", rounds: [
    ["GH-HD2022-1", "国采首轮"],
    [sportsRenewal, "2026 接续"]
  ] },
  { category: "骨科创伤", rounds: [
    ["trauma-henan-alliance-2021", "河南十二省联盟首轮"],
    ["trauma-jjj-3n-2022", "京津冀「3+N」联盟首轮"],
    ["LH-HD2023-12", "省际联盟共同接续"],
    ["trauma-jjj-renewal-2026", "2026 京津冀接续"]
  ] },
  { category: "运动医学", rounds: [
    [sportsRound, "国采首轮及原轮次增补"],
    [sportsRenewal, "2026 接续"]
  ] }
] as const;

interface CoverageRow {
  round_id: string;
  region: string;
  subject_kind: PriceSearchResult["subject_kind"];
  sports_basis: SportsPriceBasis | null;
  spine_pack: boolean;
  price_count: number;
}

export async function queryProcurementCoverage(pool: Pick<Pool, "query">, roundIds: readonly string[]) {
  // Keep the shared renewal policy-only until its price projection distinguishes the categories.
  const priceRounds = roundIds.filter(roundId => roundId !== sportsRenewal);
  const coverage = new Map<string, ProcurementPriceCoverage[]>();
  if (!priceRounds.length) return coverage;
  const { rows } = await pool.query<CoverageRow>(`
    SELECT price.round_id, price.region, price.subject_kind,
      price.source#>>'{sports_award,basis}' AS sports_basis,
      (price.source ? 'spine_award' AND price.unit = '元/包') AS spine_pack, count(*)::integer AS price_count
    FROM orth_catalog.price_v1 AS price
    WHERE price.round_id = ANY($1::text[]) AND price.hospital_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM orth_catalog.price_v1 AS successor WHERE successor.supersedes_price_id = price.price_id)
    GROUP BY price.round_id, price.region, price.subject_kind, sports_basis, spine_pack
    ORDER BY price.round_id, (price.region <> '全国'), price.region COLLATE "C", price.subject_kind, sports_basis, spine_pack
  `, [priceRounds]);
  for (const { round_id, region, subject_kind, sports_basis, spine_pack, price_count } of rows) {
    const entries = coverage.get(round_id) ?? [];
    entries.push({ region, granularity: sports_basis ? sportsPriceSubjects[sports_basis] :
      spine_pack ? "骨水泥（按包）" : priceSubjectLabels[subject_kind], price_count });
    coverage.set(round_id, entries);
  }
  return coverage;
}

export async function queryProcurementTopics(pool: Pool): Promise<ProcurementTopicsResponse> {
  const coverage = await queryProcurementCoverage(pool, topics.flatMap(({ rounds }) => rounds.map(([roundId]) => roundId)));
  return { contract_version: 1, topics: topics.map(({ category, rounds }) => ({
    category,
    rounds: rounds.map(([round_id, title]) => ({ round_id, title, coverage: coverage.get(round_id) ?? [] }))
  })) };
}
