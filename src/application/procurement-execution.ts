import type { Pool } from "pg";
import type {
  ProcurementEvent, ProcurementExecutionResponse, ProcurementExecutionScope, ProcurementExecutionStatus,
  ProcurementPriceCoverage, ProcurementSource, ProcurementTimelineEvent
} from "../../contracts/procurement-v1.d.ts";
import { executionIsOpen, validDay } from "./catalog-applicability.ts";
import { catalogProvinces } from "./catalog-search-regions.ts";
import type { ProcurementFilters } from "./procurement-query.ts";
import { queryProcurementCoverage, topics } from "./procurement-topics.ts";

export function resolveProcurementRound({ category, round_id }: ProcurementFilters) {
  if (!category && !round_id) return null;
  for (const topic of topics) {
    if (category && topic.category !== category) continue;
    const round = round_id ? topic.rounds.find(([id]) => id === round_id) : topic.rounds[0];
    if (round) return { category: topic.category, round_id: round[0], title: round[1] };
  }
  return null;
}

function hasSource(source: ProcurementSource) {
  const url = URL.parse(source.url);
  return url?.protocol === "https:" && !url.username && !url.password && !!source.location.trim();
}

const executionEventTypes = new Set(["local_execution", "annual_renewal", "catalog_update", "transition"]);
const disclosureEventTypes = new Set([...executionEventTypes, "award_supplement"]);

function timelineEvents(events: ProcurementEvent[]): ProcurementTimelineEvent[] {
  const timeline: ProcurementTimelineEvent[] = events.filter(event => hasSource(event.source)).map(event => {
    const timing = event.evidence.topic_timing;
    const start = timing?.start_on ?? event.effective_from;
    const end = timing?.end_on_exclusive ?? event.effective_to;
    const decision = event.evidence.predecessor_rounds?.[0]?.evidence;
    const source = decision && hasSource(decision) ? decision : event.source;
    const startSource = timing?.start_source ?? { ...source, location: event.evidence.execution_date_location ?? source.location };
    const endSource = timing?.end_source ?? source;
    return {
      event,
      start_on: validDay(start) && hasSource(startSource) ? start : null,
      end_on_exclusive: validDay(end) && hasSource(endSource) ? end : null,
      start_time: timing?.start_time,
      deadline_time: timing?.deadline_time,
      start_source: startSource,
      end_source: endSource,
      end_basis: event.evidence.execution_end_basis,
      open_end: executionIsOpen(event)
    };
  });
  timeline.sort((a, b) => {
    const dayA = a.start_on ?? a.event.announced_on;
    const dayB = b.start_on ?? b.event.announced_on;
    return dayA.localeCompare(dayB) || a.event.event_id.localeCompare(b.event.event_id);
  });
  return timeline.map(entry => {
    const { event, start_on: start, end_on_exclusive: end } = entry;
    if (!start || !event.region || !executionEventTypes.has(event.event_type)) return entry;
    const replacement = timeline.find(next => next.event.event_id !== event.event_id &&
      next.event.region === event.region && executionEventTypes.has(next.event.event_type) &&
      next.event.evidence.replaces_execution_event_id === event.event_id &&
      next.start_on && next.start_on >= start && (!end || next.start_on < end));
    return replacement ? {
      ...entry, end_on_exclusive: replacement.start_on, end_source: replacement.start_source, open_end: false,
      end_basis: "后续公告明确替代原执行安排，自其执行起日起采用后续安排。"
    } : entry;
  });
}

function executionStatus(entries: ProcurementTimelineEvent[], date: string): ProcurementExecutionStatus {
  const periods = entries.flatMap(({ start_on: start, end_on_exclusive: end, open_end: open }) =>
    start ? [{ start, end, open }] : []);
  if (periods.some(({ start, end, open }) =>
    start <= date && (end ? date < end : open || start === date))) return "active";
  if (periods.some(({ start }) => start > date)) return "upcoming";
  const knownEnds = periods.flatMap(({ end }) => end ? [end] : []);
  const latestEnd = knownEnds.sort().at(-1);
  if (latestEnd && knownEnds.length === periods.length && latestEnd <= date && !entries.some(({ event, start_on: start }) =>
    !start && event.event_type === "transition" && event.announced_on >= latestEnd)) return "ended";
  return "unverified";
}

function executionScope(region: string, timeline: ProcurementTimelineEvent[], price_coverage: ProcurementPriceCoverage[],
  date: string): ProcurementExecutionScope {
  const execution = timeline.filter(({ event }) => executionEventTypes.has(event.event_type));
  const disclosure = new Set(timeline.filter(({ event }) => disclosureEventTypes.has(event.event_type))
    .map(({ event }) => event.price_disclosure));
  const price_disclosure = (["disclosed", "referenced", "not_disclosed"] as const).find(kind => disclosure.has(kind)) ?? "not_stated";
  return {
    region, timeline, price_coverage, price_disclosure,
    status: executionStatus(execution, date),
    has_execution_evidence: execution.some(({ start_on }) => !!start_on)
  };
}

function provinceFor(region: string) {
  if (region === "深圳市") return "广东省";
  return catalogProvinces.find(province => region.startsWith(province));
}

export async function queryProcurementExecution(db: Pick<Pool, "query">,
  { category, round_id }: NonNullable<ReturnType<typeof resolveProcurementRound>>, date: string): Promise<ProcurementExecutionResponse> {
  const { rows } = await db.query<ProcurementEvent>(`
    SELECT * FROM orth_catalog.procurement_event_v1
    WHERE round_id = $1 AND $2 = ANY(categories) AND announced_on <= $3
  `, [round_id, category, date]);
  const timeline = timelineEvents(rows);
  const prices = (await queryProcurementCoverage(db, [round_id])).get(round_id) ?? [];
  const regions = new Set([...timeline.flatMap(({ event }) => event.region ? [event.region] : []), ...prices.map(price => price.region)]);
  regions.delete("全国");
  const scopes = new Map([...regions].sort((a, b) => a.localeCompare(b, "zh-CN")).map(region =>
    [region, executionScope(region, timeline.filter(({ event }) => event.region === region),
      prices.filter(price => price.region === region), date)]));
  return {
    contract_version: 1, category, round_id, date, timeline,
    national_prices: prices.filter(price => price.region === "全国"),
    provinces: catalogProvinces.map(province => ({
      ...(scopes.get(province) ?? executionScope(province, [], [], date)),
      local_scopes: [...scopes.values()].filter(scope => scope.region !== province && provinceFor(scope.region) === province)
    })),
    other_regions: [...scopes.values()].filter(scope => !provinceFor(scope.region))
  };
}
