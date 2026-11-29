import type { PoolClient } from "pg";
import type { CatalogPrice } from "../../contracts/catalog-v1.d.ts";
import type { WebPriceApplication, WebSource } from "../../contracts/catalog-web-v1.d.ts";
import type { ProcurementEvent } from "../../contracts/procurement-v1.d.ts";

const beijing = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", dateStyle: "short" });
export const beijingQueryDay = (instant: Date) => beijing.format(instant);

export const validDay = (value: string | null | undefined): value is string =>
  !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

const nextDay = (day: string) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
const earliestDay = (...days: (string | null | undefined)[]) => days.filter(validDay).sort()[0] ?? null;
export const executionIsOpen = (event: ProcurementEvent) =>
  event.evidence.execution_end_kind === "until_further_notice" && !!event.evidence.execution_end_basis?.trim();

export async function loadCatalogApplicability(db: Pick<PoolClient, "query">, date: string, region: string | null) {
  const { rows } = await db.query<ProcurementEvent>(`
    SELECT * FROM orth_catalog.procurement_event_v1
    WHERE (event_type IN ('local_execution', 'annual_renewal', 'award_supplement')
      OR (event_type = 'official_award' AND region IS NULL AND NULLIF(evidence->>'execution_date_location', '') IS NOT NULL))
      AND NULLIF(btrim(source->>'location'), '') IS NOT NULL
      AND announced_on <= $1 AND ($2::text IS NULL OR region = $2 OR region IS NULL)
    ORDER BY round_id, region, effective_from, event_id
  `, [date, region]);
  const events = new Map(rows.map(event => [event.event_id, event]));
  const related = (left: ProcurementEvent, right: ProcurementEvent) =>
    left.event_id !== right.event_id && left.round_id === right.round_id && left.region === right.region;
  const periods = rows.flatMap(event => {
    if (!validDay(event.effective_from)) return [];
    const replacementStarts = rows.filter(next => next.evidence.replaces_execution_event_id === event.event_id &&
      related(event, next) && validDay(next.effective_from) && next.effective_from >= event.effective_from!)
      .map(next => next.effective_from);
    if (!validDay(event.effective_to) && !executionIsOpen(event)) return [];
    const end = earliestDay(event.effective_to, ...replacementStarts);
    return end && end <= event.effective_from ? [] : [{ event, start: event.effective_from, end }];
  });
  const active = periods.filter(({ start, end }) => start <= date && (!end || date < end));
  return { date, region, events, periods, active, related };
}

export type CatalogApplicability = Awaited<ReturnType<typeof loadCatalogApplicability>>;

export function* executionEvidence(event: ProcurementEvent, applicability: CatalogApplicability) {
  const visited = new Set<string>();
  let current: ProcurementEvent | undefined = event;
  while (current && !visited.has(current.event_id)) {
    yield current;
    visited.add(current.event_id);
    const predecessor: ProcurementEvent | undefined = current.event_type === "annual_renewal" &&
      current.evidence.continues_execution_event_id ? applicability.events.get(current.evidence.continues_execution_event_id) : undefined;
    current = predecessor && applicability.related(predecessor, current) && validDay(predecessor.effective_from) &&
      validDay(current.effective_from) && predecessor.effective_from < current.effective_from ? predecessor : undefined;
  }
}

export function priceEnd(price: CatalogPrice) {
  if ("source" in price) return validDay(price.effective_to) ? price.effective_to : null;
  if (validDay(price.effective_to_exclusive)) return price.effective_to_exclusive;
  return validDay(price.effective_to) ? nextDay(price.effective_to) : null;
}

function priceExplicitlyOpen(price: CatalogPrice) {
  return "effective_to_basis" in price && price.effective_to_basis === "open";
}

export function priceApplication(price: CatalogPrice, source: WebSource | null, applicability: CatalogApplicability,
  matchesExecution: (event: ProcurementEvent) => boolean, allowDirectPeriod = false, replacedOn?: string) {
  const { date, events } = applicability;
  const from = validDay(price.effective_from) ? price.effective_from : null;
  const to = earliestDay(priceEnd(price), replacedOn);

  const matched = [...events.values()].filter(event => [...executionEvidence(event, applicability)].some(matchesExecution));
  const matchedIds = new Set(matched.map(event => event.event_id));
  const periods: WebPriceApplication[] = applicability.periods.filter(({ event }) => matchedIds.has(event.event_id)).map(({ event, start, end }) => ({
    region: event.region ?? "全国", source: event.source, effective_from: from && from > start ? from : start,
    effective_to_exclusive: earliestDay(to, end)
  }));
  if (!matched.length && allowDirectPeriod && source && from && (to || priceExplicitlyOpen(price))) {
    periods.push({ region: price.region, source, effective_from: from, effective_to_exclusive: to });
  }
  const applicablePeriods = periods.filter(period => !period.effective_to_exclusive || period.effective_from < period.effective_to_exclusive);
  const applications = applicablePeriods.filter(period => period.effective_from <= date &&
    (!period.effective_to_exclusive || date < period.effective_to_exclusive));
  if ((from && date < from) || (to && date >= to)) return { applications, periods: applicablePeriods, pending: false };
  const pending = !applications.length && (!matched.length || matched.some(event =>
    !validDay(event.effective_from) || (event.effective_from <= date && !validDay(event.effective_to) && !executionIsOpen(event))));
  return { applications, periods: applicablePeriods, pending };
}
