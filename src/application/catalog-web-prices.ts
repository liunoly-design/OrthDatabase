import type { PoolClient } from "pg";
import type { CatalogKey, CatalogPrice, CatalogSystem } from "../../contracts/catalog-v1.d.ts";
import type { EvidenceReference, TraumaAward, VerifiedProcurementScope } from "../../contracts/price-v1.d.ts";
import { supplySource, supplyScope } from "../catalog-sources.ts";
import type { ProcurementEvent } from "../../contracts/procurement-v1.d.ts";
import type { WebCatalogPriceHistory, WebCatalogRow, WebCurrentPrices, WebCurrentQuote, WebNationalPrice, WebNationalPrices, WebObjectKind, WebPriceDetail, WebPriceHistoryRecord, WebQuote, WebSource } from "../../contracts/catalog-web-v1.d.ts";
import { executionEvidence, priceApplication, priceEnd, validDay, type CatalogApplicability } from "./catalog-applicability.ts";

type Db = Pick<PoolClient, "query">;
const nationalAwardPublisher = "国家组织高值医用耗材联合采购办公室";

export async function catalogAwards(db: Db, rounds: string[]) {
  if (!rounds.length) return [];
  return (await db.query<ProcurementEvent>(`
    SELECT * FROM orth_catalog.procurement_event_v1
    WHERE round_id = ANY($1::text[]) AND event_type = 'official_award' AND region IS NULL
      AND (source->>'publisher' = $2 OR evidence->>'publisher_tier' = 'national')
    ORDER BY announced_on DESC, event_id
  `, [rounds, nationalAwardPublisher])).rows;
}

interface PriceSubject {
  kind: WebObjectKind;
  namespace: string;
  value: string;
  snapshot: Pick<CatalogSystem, "scope" | "status"> & Partial<Pick<CatalogSystem, "price_links" | "applicant">> & {
    price_ids?: string[];
    evidence: CatalogSystem["evidence"];
  };
}

function evidenceLocation(reference: EvidenceReference) {
  if ("sheet_name" in reference) return reference.price_cell ? [reference.sheet_name, reference.price_cell].join(" · ") : null;
  if ("page" in reference) return `第 ${reference.page} 页`;
  return reference.section || null;
}

function validHttps(raw: string) {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function amountEvidence(price: CatalogPrice, award: ProcurementEvent, officialPredecessor?: CatalogPrice): boolean {
  if ("source" in price) {
    const source = price.source;
    const acceptedAttachment = award.evidence.attachments?.some(attachment =>
      attachment.url === source.attachment_url && (!attachment.sha256 || attachment.sha256 === source.sha256));
    const originalNotice = source.notice_url === award.source.url && acceptedAttachment;
    const reviewedCorrection = officialPredecessor && officialPredecessor.round_id === award.round_id &&
      amountEvidence(officialPredecessor, award);
    if (source.publisher === award.source.publisher && (originalNotice || reviewedCorrection) &&
        validHttps(source.notice_url) && validHttps(source.attachment_url) &&
        /^[a-f0-9]{64}$/.test(source.sha256) && source.sheet_name && source.price_cell) {
      return true;
    }
    return false;
  }
  for (const reference of price.evidence) {
    const location = evidenceLocation(reference);
    if (!location) continue;
    const inAward = reference.url === award.source.url;
    const inAttachment = award.evidence.attachments?.some(source =>
      source.url === reference.url && !!source.sha256 && reference.sha256 === source.sha256);
    if ((inAward || inAttachment) && validHttps(reference.url)) return true;
  }
  return false;
}

interface CurrentPrice {
  linked_id: string;
  snapshot: CatalogPrice;
  original: CatalogPrice;
  official_correction: boolean;
}

function nationalCandidates(subject: PriceSubject, available: CurrentPrice[], awards: ProcurementEvent[],
  tracePrices: Map<string, [specId: string, priceIds: string[]]>) {
  const { kind, namespace, value, snapshot } = subject;
  const trace = kind === "product_spec" ? tracePrices.get(JSON.stringify([namespace, value])) : undefined;
  const ids = new Set([...(snapshot.price_ids ?? []), ...(trace?.[1] ?? [])]);
  const candidates = available.flatMap(({ linked_id, snapshot: price, original, official_correction }) => {
    if (!price.round_id || price.round_id !== snapshot.scope.round_id || price.region !== "全国" ||
        price.hospital_id !== null || price.price_type !== "正式中选价" || !disclosed(price.unit) ||
        !/^\d+(?:\.\d{1,2})?$/.test(price.amount) || Number(price.amount) <= 0) return [];
    const link = snapshot.price_links?.find(item => item.price_id === linked_id);
    let priceSubject: string;
    if (kind === "system") {
      if (!link?.evidence.price_cell || snapshot.status.kind !== "awarded" ||
          !("product_system" in price) || price.applicant !== snapshot.applicant ||
          (price.subject_kind !== "kit_category" && price.subject_kind !== "kit")) return [];
      priceSubject = price.product_system;
    } else {
      if (!ids.has(linked_id)) return [];
      if (kind === "component" && (!(price.subject_kind === "component") || price.component.namespace !== namespace ||
          price.component.value !== value)) return [];
      if (kind === "product_spec" && (price.subject_kind !== "product_spec" || price.product_spec_id !== value && price.product_spec_id !== trace?.[0])) return [];
      priceSubject = kind === "component" ? "部件" : "品规";
    }
    for (const award of awards) {
      if (award.round_id !== price.round_id) continue;
      const source = amountEvidence(price, award, official_correction ? original : undefined);
      if (source) {
        const quote: WebNationalPrice = {
          ...quoteSummary(price, priceSubject, "national", official_correction ? null : award.announced_on),
          unit: price.unit, round_id: price.round_id, tier: "national"
        };
        return [{ quote, linked_id, price, original, award }];
      }
    }
    return [];
  });
  return [...new Map(candidates.map(candidate => [candidate.quote.price_id, candidate])).values()];
}

async function tracePriceReferences(db: Db, objects: PriceSubject[]) {
  const specs = objects.filter(object => object.kind === "product_spec").map(({ namespace, value, snapshot }) =>
    ({ namespace, value, evidence: snapshot.evidence }));
  if (!specs.length) return new Map<string, [string, string[]]>();
  const { rows } = await db.query<{ namespace: string; value: string; spec_id: string; price_ids: string[] }>(`
    SELECT requested.namespace, requested.value, trace.spec_id, array_agg(price.price_id ORDER BY price.price_id) AS price_ids
    FROM jsonb_to_recordset($1) AS requested(namespace text, value text, evidence jsonb)
    JOIN orth_catalog.product_specification_v1 AS trace
      ON trace.spec_id IN (requested.value, 'hb-' || requested.namespace || '-' || requested.value)
      AND trace.snapshot->'evidence' @> jsonb_build_array(jsonb_build_object(
        'sha256', requested.evidence->>'sha256', 'sheet_name', requested.evidence->>'sheet_name',
        'row_number', requested.evidence->'row_number'))
    JOIN orth_catalog.specification_price_v1 AS price ON price.spec_id = trace.spec_id
    GROUP BY requested.namespace, requested.value, trace.spec_id
  `, [JSON.stringify(specs)]);
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = JSON.stringify([row.namespace, row.value]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map(rows.flatMap(row => {
    const key = JSON.stringify([row.namespace, row.value]);
    return counts.get(key) === 1 ? [[key, [row.spec_id, row.price_ids] as [string, string[]]]] : [];
  }));
}

async function loadObjectPrices(db: Db, objects: PriceSubject[], awards: ProcurementEvent[],
  date: string | null, allVersions = false) {
  const tracePrices = await tracePriceReferences(db, objects);
  const ids = new Set(objects.flatMap(({ snapshot }) =>
    [...(snapshot.price_links?.map(link => link.price_id) ?? []), ...(snapshot.price_ids ?? [])]));
  for (const [, traceIds] of tracePrices.values()) traceIds.forEach(id => ids.add(id));
  const prices = ids.size ? (await db.query<CurrentPrice>(`
    WITH RECURSIVE version(linked_id, price_id, snapshot, original, depth) AS (
      SELECT price_id, price_id, snapshot, snapshot, 0
      FROM orth_catalog.catalog_price_v1 WHERE price_id = ANY($1::text[])
      UNION ALL
      SELECT version.linked_id, revised.price_id, to_jsonb(revised) - 'published_at', version.original, depth + 1
      FROM version JOIN orth_catalog.price_v1 AS revised ON revised.supersedes_price_id = version.price_id
      WHERE $2::text IS NULL OR ((revised.effective_from <= $2 OR
        revised.effective_from IS NULL AND version.snapshot->>'effective_from' IS NULL) AND EXISTS
        (SELECT 1 FROM orth_catalog.official_price_correction_v1 WHERE price_id = revised.price_id))
    )
    SELECT DISTINCT ON (linked_id, CASE WHEN $3 THEN price_id ELSE '' END) linked_id, snapshot, original, CASE WHEN linked_id <> price_id THEN EXISTS (
      SELECT 1 FROM orth_catalog.official_price_correction_v1 AS correction
      WHERE correction.price_id = version.price_id
    ) ELSE false END AS official_correction
    FROM version
    ORDER BY linked_id, CASE WHEN $3 THEN price_id ELSE '' END, depth DESC
  `, [[...ids], date, allVersions])).rows : [];
  const national = objects.map(object => nationalCandidates(object, prices, awards, tracePrices));
  const regional = await regionalCategoryPrices(db, objects, national.flat().map(candidate => candidate.price), date, allVersions);
  const knownNotices = await regionalNotices(db, [...prices, ...regional].flatMap(({ original, snapshot }) =>
    allVersions ? [original, snapshot] : [original]));
  return { prices, regional, national, knownNotices, tracePrices };
}

export async function catalogPrices(db: Db, objects: PriceSubject[], awards: ProcurementEvent[],
  applicability: CatalogApplicability | null = null) {
  const { prices, regional, national, knownNotices, tracePrices } =
    await loadObjectPrices(db, objects, awards, applicability?.date ?? null);
  return objects.map((object, index) => {
    const candidates = national[index];
    const scopes = regionalCandidates(object, candidates, [...prices, ...regional], knownNotices, awards, tracePrices, !!applicability);
    if (applicability) return {
      national_price: { kind: "unverified", candidates: [] } satisfies WebNationalPrices, ...emptyRegionalPrices,
      current_prices: currentQuotes(candidates, scopes, awards, applicability)
    };
    const choice: WebNationalPrices = {
      kind: candidates.length === 1 ? "verified" : candidates.length > 1 ? "multiple" : "unverified",
      candidates: candidates.length === 1 ? candidates.map(({ quote }) => quote) : []
    };
    return { national_price: choice, ...priceSlots(scopes) };
  });
}

type Scope = VerifiedProcurementScope & { inherited_category?: true };

function disclosed(value: string | null | undefined): value is string {
  return !!value?.trim() && !/未知|未披露|未说明|未单列|未核|不详|待确认|未给出|^[-—/]+$/.test(value.trim());
}

function quoteSummary(price: CatalogPrice, subject: string, tier: WebQuote["tier"],
  announced: string | null, allianceName: string | null = null, replaced = false): WebQuote {
  return {
    price_id: price.price_id, amount: price.amount, unit: disclosed(price.unit) ? price.unit : null, round_id: price.round_id,
    subject, subject_kind: price.subject_kind, category_price: price.subject_kind === "kit_category",
    tier, region: price.region, alliance_name: allianceName,
    date_basis: price.effective_from ? "effective" : announced ? "announced" : null,
    date: price.effective_from ?? announced, record_status: replaced ? "superseded" : "published"
  };
}

async function regionalNotices(db: Db, candidates: CatalogPrice[]) {
  const urls = [...new Set(candidates.flatMap(price => "source" in price && price.region !== "全国" ? [price.source.notice_url] : []))];
  if (!urls.length) return [];
  return (await db.query<ProcurementEvent>(`
    SELECT * FROM orth_catalog.procurement_event_v1
    WHERE event_type IN ('local_execution', 'award_supplement') AND price_disclosure IN ('disclosed', 'referenced')
      AND source->>'url' = ANY($1::text[])
  `, [urls])).rows;
}

function reviewedScope(price: CatalogPrice, notices: ProcurementEvent[], awards: ProcurementEvent[]): Scope | undefined {
  if (price.hospital_id !== null || price.region === "全国") return;
  if ("source" in price) {
    if (price.source.procurement_scope) return price.source.procurement_scope;
    const notice = notices.find(event => event.effective_from === price.effective_from && matchesLocalExecution(price, event, awards));
    if (notice && price.source.spine_award) {
      return { tier: "provincial", coverage: price.subject_kind === "component" ?
        "北京中选部件目录 · 按所列组套与部件适用" : "北京中选组套目录 · 竞价产品系统报价",
      announced_on: notice.announced_on };
    }
    if (notice && price.subject_kind === "kit") {
      return { tier: "provincial", coverage: "具体产品系统中选套价", announced_on: notice.announced_on };
    }
    if (notice) return { tier: "provincial", coverage: "产品系统类别中选套价", announced_on: notice.announced_on, inherited_category: true };
    return;
  }
  if (price.procurement_scope) return price.procurement_scope;
  if (price.subject_kind === "component" && price.region === supplyScope.source_region && price.round_id === supplyScope.round_id &&
      price.evidence.some(reference => "price_cell" in reference && !!reference.price_cell &&
        reference.url === supplySource.url && reference.sha256 === supplySource.sha256)) {
    return { tier: "provincial", coverage: "供应清单中的独立部件报价", announced_on: "2024-12-24" };
  }
}

async function regionalCategoryPrices(db: Db, objects: PriceSubject[], anchors: CatalogPrice[], date: string | null, allVersions: boolean) {
  const categories = [...new Set(anchors.flatMap(price => price.subject_kind === "kit_category" ?
    [JSON.stringify({ product_system: price.product_system, applicant: price.applicant })] : []))];
  const systemKeys = objects.filter(object => object.kind === "system").map(({ namespace, value }) => ({ namespace, value }));
  if (!systemKeys.length) return [];
  const { rows } = await db.query<CurrentPrice>(`
    WITH RECURSIVE series AS (
      SELECT price.price_id AS linked_id, price.price_id, to_jsonb(price) - 'published_at' AS snapshot,
             to_jsonb(price) - 'published_at' AS original, 0 AS depth
      FROM orth_catalog.price_v1 AS price
      WHERE price.subject_kind = 'kit_category' AND price.region <> '全国' AND price.supersedes_price_id IS NULL
        AND (EXISTS (SELECT 1 FROM jsonb_to_recordset($1) AS category(product_system text, applicant text)
                     WHERE (price.product_system, price.applicant) = (category.product_system, category.applicant))
          OR price.source#>'{procurement_scope,category_system}' IN (SELECT key FROM jsonb_array_elements($2) AS system(key)))
      UNION ALL
      SELECT series.linked_id, price.price_id, to_jsonb(price) - 'published_at', original, depth + 1
      FROM series JOIN orth_catalog.price_v1 AS price ON price.supersedes_price_id = series.price_id
      WHERE $3::text IS NULL OR ((price.effective_from <= $3 OR
        price.effective_from IS NULL AND series.snapshot->>'effective_from' IS NULL) AND EXISTS
        (SELECT 1 FROM orth_catalog.official_price_correction_v1 AS approved WHERE approved.price_id = price.price_id))
    )
    SELECT DISTINCT ON (linked_id, CASE WHEN $4 THEN price_id ELSE '' END) linked_id, snapshot, original, (linked_id <> price_id AND EXISTS (
      SELECT 1 FROM orth_catalog.official_price_correction_v1 AS correction WHERE correction.price_id = series.price_id
    )) AS official_correction
    FROM series ORDER BY linked_id, CASE WHEN $4 THEN price_id ELSE '' END, depth DESC
  `, ["[" + categories.join(",") + "]", JSON.stringify(systemKeys), date, allVersions]);
  return rows;
}

function matchesCategory(price: CatalogPrice, scope: Scope,
  anchor: ReturnType<typeof nationalCandidates>[number]) {
  return price.subject_kind === "kit_category" && anchor.price.subject_kind === "kit_category" &&
    price.product_system === anchor.price.product_system && price.applicant === anchor.price.applicant &&
    (scope.category_anchor_id === anchor.linked_id || scope.category_anchor_id === anchor.price.price_id ||
      scope.inherited_category === true && price.round_id === anchor.price.round_id);
}

type ScopedQuote = { quote: WebQuote; price: CatalogPrice; scope: Scope; executionAnchor: CatalogPrice };

function regionalCandidates(subject: PriceSubject, national: ReturnType<typeof nationalCandidates>,
  available: CurrentPrice[], notices: ProcurementEvent[], awards: ProcurementEvent[],
  traces: Awaited<ReturnType<typeof tracePriceReferences>>, current = false) {
  const { kind, namespace, value, snapshot } = subject;
  const trace = traces.get(JSON.stringify([namespace, value]));
  const ids = new Set([...(snapshot.price_ids ?? []), ...(trace?.[1] ?? [])]);
  const candidates = available.flatMap(({ linked_id, snapshot: price, original, official_correction }): ScopedQuote[] => {
    const ownScope = reviewedScope(price, notices, awards);
    const scope = ownScope ?? (official_correction ? reviewedScope(original, notices, awards) : undefined);
    if (!scope || price.hospital_id !== null || !price.round_id || !/^\d+(?:\.\d{1,2})?$/.test(price.amount) ||
        Number(price.amount) <= 0) return [];
    if (kind === "system") {
      const direct = scope.category_system?.namespace === namespace && scope.category_system.value === value &&
        price.subject_kind === "kit_category" && price.applicant === snapshot.applicant;
      const kit = current && price.subject_kind === "kit" && price.kit_version_id === value &&
        snapshot.price_links?.some(link => link.price_id === linked_id);
      if (!direct && !kit && !national.some(anchor => matchesCategory(price, scope, anchor))) return [];
    } else if (!ids.has(linked_id) || (kind === "component"
      ? price.subject_kind !== "component" || price.component.namespace !== namespace || price.component.value !== value
      : kind !== "product_spec" || price.subject_kind !== "product_spec" ||
        (price.product_spec_id !== value && price.product_spec_id !== trace?.[0]))) return [];
    const subjectName = "product_system" in price ? price.product_system : kind === "component" ? "部件" : "品规";
    return [{ quote: quoteSummary(price, subjectName, scope.tier, ownScope?.announced_on ?? null, scope.alliance_name),
      price, scope, executionAnchor: official_correction ? original : price }];
  });
  return [...new Map(candidates.map(candidate => [candidate.quote.price_id, candidate])).values()];
}

export function priceSource(price: CatalogPrice): WebSource | null {
  if ("source" in price) {
    const source = price.source;
    return validHttps(source.attachment_url) && source.price_cell
      ? { url: source.attachment_url, title: source.attachment_title, location: source.sheet_name + " · " + source.price_cell }
      : null;
  }
  for (const reference of price.evidence) {
    const location = evidenceLocation(reference);
    if (location && validHttps(reference.url)) return { url: reference.url, title: reference.title, location };
  }
  return null;
}

function matchesLocalExecution(price: CatalogPrice, event: ProcurementEvent, awards: ProcurementEvent[]) {
  if (event.round_id !== price.round_id || event.region !== price.region) return false;
  if (price.effective_from && price.effective_from !== event.effective_from) return false;
  const { attachments } = event.evidence;
  if (!("source" in price)) return event.price_disclosure !== "referenced" && price.evidence.some(reference =>
    attachments?.some(attachment => attachment.url === reference.url && "sha256" in reference && attachment.sha256 === reference.sha256));
  const { source } = price;
  if (event.source.url !== source.notice_url || event.source.publisher !== source.publisher) return false;
  if (event.price_disclosure !== "referenced") return attachments?.some(attachment =>
    attachment.url === source.attachment_url && attachment.sha256 === source.sha256) === true;

  const qualification = source.local_award_reference;
  if (event.event_type !== "local_execution" || !qualification || !validHttps(qualification.url) ||
      qualification.applicant !== price.applicant || qualification.product_system !== price.product_system ||
      !attachments?.some(attachment => attachment.sha256 === qualification.sha256 && validHttps(attachment.url))) return false;
  const award = awards.find(candidate => candidate.event_id === event.evidence.referenced_award_event_id && candidate.round_id === event.round_id);
  // The local PDF establishes who qualifies. The referenced official award establishes the amount.
  return validHttps(source.attachment_url) && /^[a-f0-9]{64}$/.test(source.sha256) && !!source.price_cell &&
    award?.evidence.attachments?.some(attachment => attachment.url === source.attachment_url &&
      (!attachment.sha256 || attachment.sha256 === source.sha256)) === true;
}

export function localPricePeriods(price: CatalogPrice, applicability: CatalogApplicability,
  awards: ProcurementEvent[], replacedOn?: string) {
  return priceApplication(price, priceSource(price), applicability, event => matchesLocalExecution(price, event, awards),
    false, replacedOn);
}

export function traumaPriceIdentity(trauma: TraumaAward) {
  const { component_code, specification_code, registration, specification, model, material, manufacturer, category } = trauma;
  return { component_code, specification_code, registration, specification, model, material, manufacturer, category };
}

function sameAmountRow(local: CatalogPrice, national: CatalogPrice) {
  if (!("source" in local) || !("source" in national)) return false;
  const left = local.source;
  const right = national.source;
  return local.amount === national.amount && left.attachment_url === right.attachment_url && left.sha256 === right.sha256 &&
    left.sheet_name === right.sheet_name && left.price_cell === right.price_cell;
}

export async function catalogExecutionScope(db: Db, applicability: CatalogApplicability) {
  const rounds = new Set<string>();
  const localLists = new Map<string, ProcurementEvent>();
  for (const { event } of applicability.active) {
    const localList = [...executionEvidence(event, applicability)].find(proof => proof.evidence.object_eligibility === "local_award_list");
    if (localList) localLists.set(localList.event_id, localList);
    else rounds.add(event.round_id);
  }
  const scoped = [...localLists.values()].filter(event => !rounds.has(event.round_id));
  if (!scoped.length) return { rounds: [...rounds], listed: [] };

  const awards = await catalogAwards(db, [...new Set(scoped.map(event => event.round_id))]);
  const { rows: localPrices } = await db.query<{ price: CatalogPrice }>(`
    SELECT to_jsonb(price) - 'published_at' AS price FROM orth_catalog.price_v1 AS price
    WHERE price.subject_kind = 'kit_category' AND price.source ? 'local_award_reference'
      AND price.source->>'notice_url' = ANY($1::text[])
  `, [scoped.map(event => event.source.url)]);
  const proofs = localPrices.flatMap(({ price }) => price.subject_kind === "kit_category" &&
    scoped.some(event => matchesLocalExecution(price, event, awards)) ? [{
      round_id: price.round_id, applicant: price.applicant, product_system: price.product_system, amount: price.amount,
      url: price.source.attachment_url, sha256: price.source.sha256, sheet: price.source.sheet_name, cell: price.source.price_cell
    }] : []);
  const { rows: listed } = await db.query<{ round_id: string; kind: "system" | "component"; namespace: string; value: string }>(`
    WITH systems AS (
      SELECT DISTINCT price.round_id, system.namespace, system.value, system.snapshot
      FROM jsonb_to_recordset($1) AS proof(round_id text, applicant text, product_system text, amount text,
        url text, sha256 text, sheet text, cell text)
      JOIN orth_catalog.price_v1 AS price ON price.region = '全国' AND price.price_type = '正式中选价'
        AND price.subject_kind = 'kit_category' AND price.hospital_id IS NULL
        AND (price.round_id, price.applicant, price.product_system, price.amount, price.source->>'attachment_url',
          price.source->>'sha256', price.source->>'sheet_name', price.source->>'price_cell') =
          (proof.round_id, proof.applicant, proof.product_system, proof.amount, proof.url, proof.sha256, proof.sheet, proof.cell)
      JOIN orth_catalog.catalog_system_price_v1 AS link ON link.price_id = price.price_id AND link.evidence ? 'price_cell'
      JOIN orth_catalog.catalog_system_v1 AS system USING (namespace, value)
      WHERE system.snapshot#>>'{status,kind}' = 'awarded' AND system.snapshot->>'applicant' = price.applicant
        AND system.snapshot#>>'{scope,round_id}' = price.round_id
    )
    SELECT round_id, 'system' AS kind, namespace, value FROM systems
    UNION
    SELECT round_id, 'component', member#>>'{component,namespace}', member#>>'{component,value}' FROM systems
    CROSS JOIN LATERAL jsonb_array_elements(systems.snapshot->'members') AS entries(member)
    WHERE member#>>'{status,kind}' = 'awarded'
  `, [JSON.stringify(proofs)]);
  return { rounds: [...rounds], listed };
}

function regionalExecution({ price, executionAnchor }: ScopedQuote, awards: ProcurementEvent[]) {
  return (event: ProcurementEvent) => matchesLocalExecution(executionAnchor, event, awards) ||
    matchesLocalExecution(price, event, awards);
}

function nationalExecution({ quote, price, original, award }: ReturnType<typeof nationalCandidates>[number],
  scopes: ScopedQuote[], awards: ProcurementEvent[]) {
  return (event: ProcurementEvent) => event.round_id === award.round_id && (event.event_id === award.event_id ||
    (event.evidence.referenced_award_event_id === award.event_id && event.price_disclosure === "referenced" &&
      event.evidence.object_eligibility !== "local_award_list") || scopes.some(local => {
      if (!matchesLocalExecution(local.executionAnchor, event, awards) || local.quote.unit !== quote.unit ||
          local.quote.subject_kind !== quote.subject_kind || local.quote.subject !== quote.subject ||
          local.price.service_fee_basis !== price.service_fee_basis || local.price.pack_quantity !== price.pack_quantity) return false;
      return event.price_disclosure === "referenced"
        ? event.evidence.referenced_award_event_id === award.event_id && sameAmountRow(local.executionAnchor, original)
        : local.quote.amount === quote.amount;
    }));
}

function currentQuotes(national: ReturnType<typeof nationalCandidates>, scopes: ScopedQuote[], awards: ProcurementEvent[],
  applicability: CatalogApplicability) {
  let unverified = false;
  const buildCurrentQuote = (price: CatalogPrice, quote: WebQuote, coverage: string | null,
    matchesExecution: (event: ProcurementEvent) => boolean): WebCurrentQuote[] => {
    const source = priceSource(price);
    const { applications, pending } = priceApplication(price, source, applicability, matchesExecution, quote.tier === "national");
    unverified ||= pending || (!!applications.length && (!source || !quote.unit));
    if (!applications.length || !source || !quote.unit) return [];
    return [{ ...quote, unit: quote.unit, source, coverage, service_fee_basis: price.service_fee_basis,
      pack_quantity: price.pack_quantity, applications }];
  };
  const scoped = scopes.filter(({ quote }) => !applicability.region || quote.region === applicability.region);
  const regional = scoped.flatMap(candidate =>
    buildCurrentQuote(candidate.price, candidate.quote, candidate.scope.coverage, regionalExecution(candidate, awards)));
  const nationalCurrent = national.flatMap(candidate =>
    buildCurrentQuote(candidate.price, candidate.quote, null, nationalExecution(candidate, scoped, awards)));
  return { kind: nationalCurrent.length || regional.length ? "verified" : unverified ? "unverified" : "none",
    national: nationalCurrent, regional } as const;
}

export async function catalogPriceHistory(db: Db, subject: PriceSubject, awards: ProcurementEvent[],
  applicability: CatalogApplicability, current: WebCurrentPrices | undefined): Promise<WebCatalogPriceHistory> {
  const { prices, regional, national: [national], knownNotices, tracePrices } =
    await loadObjectPrices(db, [subject], awards, null, true);
  const scopes = regionalCandidates(subject, national, [...prices, ...regional], knownNotices, awards, tracePrices, true);
  const date = applicability.date;
  const currentIds = new Set([...(current?.national ?? []), ...(current?.regional ?? [])].map(quote => quote.price_id));
  const linked = [...prices, ...regional];
  const replacements = new Map<string, CatalogPrice[]>();
  for (const { snapshot, official_correction } of linked) {
    if (!official_correction || !("supersedes_price_id" in snapshot) || !snapshot.supersedes_price_id) continue;
    const prior = snapshot.supersedes_price_id;
    const next = replacements.get(prior) ?? [];
    if (!next.some(item => item.price_id === snapshot.price_id)) replacements.set(prior, [...next, snapshot]);
  }

  const records = new Map<string, WebPriceHistoryRecord>();
  function add(price: CatalogPrice, summary: WebQuote, coverage: string | null,
    matchesExecution: (event: ProcurementEvent) => boolean, allowDirect = false) {
    if (records.has(price.price_id) || price.hospital_id !== null) return;
    const source = priceSource(price);
    const successors = replacements.get(price.price_id) ?? [];
    const replacedOn = successors.map(next => next.effective_from)
      .filter(day => validDay(day) && (!validDay(price.effective_from) || price.effective_from <= day)).sort().at(0) ?? undefined;
    const end = [priceEnd(price), replacedOn].filter(validDay).sort().at(0) ?? null;
    const start = validDay(price.effective_from) ? price.effective_from : null;
    const { periods } = priceApplication(price, source, applicability, matchesExecution, allowDirect, replacedOn);
    const superseded = (!!replacedOn && replacedOn <= date) || successors.some(next => currentIds.has(next.price_id));
    const future = periods.some(period => period.effective_from > date) || (!!source && !!start && start > date && !!end && start < end);
    const expired = (!!source && !!end && end <= date) || (periods.length > 0 &&
      periods.every(period => period.effective_to_exclusive && period.effective_to_exclusive <= date));
    const status = currentIds.has(price.price_id) ? "current" : superseded ? "historical" : future ? "upcoming" :
      expired ? "historical" : "unverified";
    records.set(price.price_id, { ...summary, record_status: superseded ? "superseded" : "published", status,
      source, coverage, price_type: price.price_type, service_fee_basis: price.service_fee_basis,
      pack_quantity: price.pack_quantity, effective_from: start, effective_to_exclusive: end, periods });
  }

  for (const candidate of national) add(candidate.price, candidate.quote, null, nationalExecution(candidate, scopes, awards), true);
  for (const candidate of scopes) add(candidate.price, candidate.quote, candidate.scope.coverage, regionalExecution(candidate, awards));
  for (const { snapshot: price } of prices) {
    // Published direct links can lack execution proof without losing the original record.
    if (subject.kind === "system" && (!("applicant" in price) || price.applicant !== subject.snapshot.applicant ||
        (price.subject_kind !== "kit_category" && (price.subject_kind !== "kit" || price.kit_version_id !== subject.value)))) continue;
    if (subject.kind === "component" && (price.subject_kind !== "component" ||
        price.component.namespace !== subject.namespace || price.component.value !== subject.value)) continue;
    if (subject.kind === "product_spec" && (price.subject_kind !== "product_spec" ||
        (price.product_spec_id !== subject.value && price.product_spec_id !== tracePrices.get(JSON.stringify([subject.namespace, subject.value]))?.[0]))) continue;
    const label = "product_system" in price ? price.product_system : subject.kind === "component" ? "部件" : "品规";
    add(price, quoteSummary(price, label, price.region === "全国" ? "national" : null, null), null, () => false);
  }
  const ordered = [...records.values()].sort((left, right) =>
    (right.effective_from ?? right.date ?? "").localeCompare(left.effective_from ?? left.date ?? "") ||
    left.region.localeCompare(right.region, "zh-CN") || left.price_id.localeCompare(right.price_id));
  return { as_of: date, records: ordered };
}

type PriceSlots = Pick<WebCatalogRow,
  "alliance_price" | "latest_provincial_price" | "highest_provincial_price" | "price_notes">;
export const emptyRegionalPrices: PriceSlots = {
  alliance_price: null, latest_provincial_price: null, highest_provincial_price: null, price_notes: {}
};

function newest(candidates: ScopedQuote[]) {
  const effective = candidates.filter(({ quote }) => quote.date_basis === "effective");
  const comparable = effective.length ? effective : candidates.filter(({ quote }) => quote.date_basis === "announced");
  if (!comparable.length) return candidates.length === 1 ? candidates : [];
  const date = comparable.map(({ quote }) => quote.date!).sort().at(-1);
  return comparable.filter(({ quote }) => quote.date === date);
}

function priceSlots(candidates: ScopedQuote[]): PriceSlots {
  const alliance = candidates.filter(({ scope }) => scope.tier === "alliance");
  const provinces = candidates.filter(({ scope }) => scope.tier === "provincial");
  const recent = newest(provinces);
  const comparable = provinces.filter(({ quote, price, scope }) => quote.unit && disclosed(scope.coverage) &&
    disclosed(price.service_fee_basis));
  const definitions = new Set(comparable.map(({ price, scope }) =>
    JSON.stringify([scope.coverage, price.unit, price.pack_quantity ?? null, price.price_type, price.service_fee_basis])));
  const max = comparable.reduce((best, { price }) => Math.max(best, Number(price.amount)), 0);
  const highest = definitions.size === 1 ? comparable.filter(({ price }) => Number(price.amount) === max) : [];
  const price_notes: PriceSlots["price_notes"] = {};
  // Keep concurrent alliance quotes and tied prices as explicit ambiguity.
  if (alliance.length > 1) price_notes.alliance_price = "multiple";
  if (provinces.length && recent.length !== 1) price_notes.latest_provincial_price = "multiple";
  if (provinces.length && highest.length !== 1) {
    price_notes.highest_provincial_price = highest.length > 1 ? "multiple" : "not_comparable";
  }
  return {
    alliance_price: alliance.length === 1 ? alliance[0].quote : null,
    latest_provincial_price: recent.length === 1 ? recent[0].quote : null,
    highest_provincial_price: highest.length === 1 ? highest[0].quote : null,
    price_notes
  };
}

export const catalogQuoteObjectLimit = 50;

export async function catalogQuoteDetail(db: Db, priceId: string, preferred?: CatalogKey, includeDetails = true,
  guest = false): Promise<WebPriceDetail | null> {
  const { rows: [data] } = await db.query<{
    snapshot: CatalogPrice; predecessor: CatalogPrice | null; official_correction: boolean;
    superseded_by_price_id: string | null; related_ids: string[];
  }>(`
    WITH RECURSIVE trail AS (
      SELECT price_id, snapshot FROM orth_catalog.catalog_price_v1 WHERE price_id = $1
      UNION ALL
      SELECT prior.price_id, prior.snapshot FROM trail
      JOIN orth_catalog.catalog_price_v1 AS prior ON prior.price_id = trail.snapshot->>'supersedes_price_id'
    )
    SELECT exact.snapshot, (SELECT snapshot FROM trail WHERE snapshot->>'supersedes_price_id' IS NULL AND price_id <> $1) AS predecessor,
           (SELECT price_id FROM orth_catalog.price_v1 WHERE supersedes_price_id = $1) AS superseded_by_price_id,
           ARRAY(SELECT price_id FROM trail) AS related_ids,
           EXISTS (SELECT 1 FROM orth_catalog.official_price_correction_v1 WHERE price_id = $1) AS official_correction
    FROM trail AS exact WHERE exact.price_id = $1
  `, [priceId]);
  if (!data) return null;
  const { snapshot: price, predecessor, official_correction, related_ids, superseded_by_price_id } = data;
  const notices = await regionalNotices(db, predecessor ? [price, predecessor] : [price]);
  const awards = price.round_id ? await catalogAwards(db, [price.round_id]) : [];
  const ownScope = reviewedScope(price, notices, awards);
  const scope = ownScope ?? (official_correction && predecessor ? reviewedScope(predecessor, notices, awards) : undefined);
  const award = price.region === "全国" ? awards.find(event =>
    amountEvidence(price, event, official_correction ? predecessor ?? undefined : undefined)) : undefined;
  const { rows: objects } = includeDetails ? await db.query<WebPriceDetail["objects"][number]>(`
    WITH linked_systems AS (
      SELECT system.namespace, system.value, system.snapshot
      FROM orth_catalog.catalog_system_price_v1 AS link
      JOIN orth_catalog.catalog_system_v1 AS system USING (namespace, value)
      JOIN orth_catalog.price_v1 AS anchor ON anchor.price_id = link.price_id
      WHERE link.evidence ? 'price_cell' AND system.snapshot#>>'{status,kind}' = 'awarded'
        AND (link.price_id = ANY($1::text[]) OR (
          (link.price_id = $14 OR ($2::boolean AND anchor.round_id = $3))
          AND anchor.region = '全国' AND anchor.price_type = '正式中选价'
          AND anchor.subject_kind = 'kit_category' AND anchor.product_system = $4 AND anchor.applicant = $5
        ))
    ), objects AS (
      SELECT 'system'::text AS kind, namespace, value, snapshot FROM linked_systems
      UNION ALL
      SELECT 'system', namespace, value, snapshot FROM orth_catalog.catalog_system_v1
      WHERE (namespace, value) = ($11, $12) AND snapshot->>'applicant' = $5
      UNION ALL
      SELECT 'component', namespace, value, snapshot FROM orth_catalog.catalog_component_v1
      WHERE (namespace, value) = ($6, $7)
      UNION ALL
      SELECT 'product_spec', spec.namespace, spec.value, spec.snapshot FROM orth_catalog.catalog_specification_v1 AS spec
      WHERE (spec.value = $8 AND spec.snapshot->'price_ids' ? $13) OR EXISTS (
        SELECT 1 FROM orth_catalog.product_specification_v1 AS trace
        WHERE trace.spec_id = $8 AND trace.spec_id IN (spec.value, 'hb-' || spec.namespace || '-' || spec.value)
          AND trace.snapshot->'evidence' @> jsonb_build_array(jsonb_build_object(
            'sha256', spec.snapshot#>>'{evidence,sha256}', 'sheet_name', spec.snapshot#>>'{evidence,sheet_name}',
            'row_number', spec.snapshot#>'{evidence,row_number}'))
      )
    )
    SELECT DISTINCT kind, jsonb_build_object('namespace', namespace, 'value', value) AS key, snapshot->>'name' AS name,
           coalesce((namespace, value) = ($9, $10), false) AS preferred
    FROM objects ORDER BY preferred DESC, kind, key LIMIT $15
  `, [related_ids, scope?.inherited_category === true,
    price.round_id, "product_system" in price ? price.product_system : null, "applicant" in price ? price.applicant : null,
    price.subject_kind === "component" ? price.component.namespace : null,
    price.subject_kind === "component" ? price.component.value : null,
    price.subject_kind === "product_spec" ? price.product_spec_id : null, preferred?.namespace ?? null, preferred?.value ?? null,
    scope?.category_system?.namespace ?? null, scope?.category_system?.value ?? null, priceId, scope?.category_anchor_id ?? null,
    guest ? null : catalogQuoteObjectLimit]) : { rows: [] };
  const subject = "product_system" in price ? price.product_system : objects[0]?.name ??
    (price.subject_kind === "component" ? "部件" : "品规");
  const announced = ownScope?.announced_on ?? (predecessor ? null : award?.announced_on) ?? null;
  const sports = "source" in price ? price.source.sports_award : undefined;
  const supplementEnd = sports?.basis === "local_supplement" && "source" in price
    ? notices.find(notice => notice.event_type === "award_supplement" && notice.round_id === price.round_id &&
      notice.region === price.region && notice.source.url === price.source.notice_url &&
      notice.effective_from === price.effective_from && notice.evidence.attachments?.some(attachment =>
        attachment.url === price.source.attachment_url && attachment.sha256 === price.source.sha256))?.effective_to
    : null;
  const workbookReference = "source" in price ? undefined : price.evidence.find(reference =>
    "sheet_name" in reference && reference.price_cell && /^[a-f0-9]{64}$/.test(reference.sha256 ?? "") &&
    validHttps(reference.url));
  const attachment = "source" in price && validHttps(price.source.attachment_url) ? {
    url: price.source.attachment_url + (sports?.page ? `#page=${sports.page}` : ""), title: price.source.attachment_title,
    location: [price.source.sheet_name, price.source.price_cell].join(" · ")
  } : workbookReference && "sheet_name" in workbookReference ? {
    url: workbookReference.url, title: workbookReference.title,
    location: [workbookReference.sheet_name, workbookReference.price_cell].join(" · ")
  } : null;
  const spine = "source" in price && price.source.spine_award ? price.source : null;
  const trauma = "source" in price ? price.source.trauma_award : undefined;
  const relatedTrauma = trauma && includeDetails && !guest
    ? (await db.query<NonNullable<WebPriceDetail["related_trauma_prices"]>[number]>(`
      SELECT p.price_id, p.region, p.effective_from, p.amount, p.unit
      FROM orth_catalog.price_v1 AS p
      WHERE p.round_id = $1 AND p.price_id <> $2 AND p.region <> $3
        AND p.source->'trauma_award' @> $4::jsonb
        AND (p.product_system, p.applicant) = ($5, $6)
        AND NOT EXISTS (SELECT 1 FROM orth_catalog.price_v1 AS successor WHERE successor.supersedes_price_id = p.price_id)
      ORDER BY p.effective_from, p.region, p.price_id
    `, [price.round_id, priceId, price.region, JSON.stringify(traumaPriceIdentity(trauma)),
      "product_system" in price ? price.product_system : null, "applicant" in price ? price.applicant : null])).rows : [];
  const publishedVersions = includeDetails && !guest && "record_version" in price && price.record_version > 1
    ? (await db.query<NonNullable<WebPriceDetail["published_versions"]>[number]>(`
      SELECT record_version, amount, unit, published_at, attachment, operation, evidence
      FROM orth_catalog.price_public_versions_v1 WHERE price_id = $1 ORDER BY record_version DESC
    `, [priceId])).rows : [];
  return {
    ...quoteSummary(price, subject, award ? "national" : scope?.tier ?? null, announced, scope?.alliance_name,
      superseded_by_price_id !== null),
    ...(sports ? { category_price: sports.basis === "national_category" } : {}),
    price_type: price.price_type, applicant: "applicant" in price ? price.applicant : null,
    effective_from: price.effective_from, effective_to: price.effective_to ?? supplementEnd ?? null,
    effective_date_text: "effective_date_text" in price ? price.effective_date_text ?? null : null,
    announced_on: announced, service_fee_basis: price.service_fee_basis, pack_quantity: price.pack_quantity,
    coverage: scope?.coverage ?? sports?.coverage ?? null, record_version: "record_version" in price ? price.record_version : 1,
    supersedes_price_id: "supersedes_price_id" in price ? price.supersedes_price_id : null, superseded_by_price_id,
    objects: objects.map(({ kind, key, name }) => ({ kind, key, name })),
    ...(price.subject_kind === "kit" ? {
      kit_version_id: price.kit_version_id,
      ...(price.source.system_award && { kit_category: price.source.system_award.category })
    } : {}),
    ...(attachment ? { attachment } : {}),
    ...(workbookReference ? { attachment_sha256: workbookReference.sha256 } : {}),
    ...(spine ? { spine_award: spine.spine_award, attachment_sha256: spine.sha256 } : {}),
    ...(trauma && "source" in price ? { trauma_award: trauma, attachment_sha256: price.source.sha256,
      related_trauma_prices: relatedTrauma } : {}),
    ...(sports && "source" in price ? { sports_award: sports, attachment_sha256: price.source.sha256 } : {}),
    ...(publishedVersions.length ? { published_versions: publishedVersions } : {})
  };
}
