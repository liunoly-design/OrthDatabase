import type { PoolClient } from "pg";
import type { CatalogPrice, CatalogSystem } from "../../contracts/catalog-v1.d.ts";
import type { EvidenceReference } from "../../contracts/price-v1.d.ts";
import type { ProcurementEvent } from "../../contracts/procurement-v1.d.ts";
import type { WebArchiveEvent, WebArchiveLevel, WebNationalPrice, WebNationalPrices, WebObjectKind, WebSource } from "../../contracts/catalog-web-v1.d.ts";

type Db = Pick<PoolClient, "query">;
export const nationalAwardPublisher = "国家组织高值医用耗材联合采购办公室";

const levels = ["national", "alliance", "province", "city", "hospital"] as const;
const provinces = new Set(["北京市", "天津市", "河北省", "山西省", "内蒙古自治区", "辽宁省", "吉林省", "黑龙江省",
  "上海市", "江苏省", "浙江省", "安徽省", "福建省", "江西省", "山东省", "河南省", "湖北省", "湖南省", "广东省",
  "广西壮族自治区", "海南省", "重庆市", "四川省", "贵州省", "云南省", "西藏自治区", "陕西省", "甘肃省", "青海省",
  "宁夏回族自治区", "新疆维吾尔自治区"]);

function publicationLevel(event: ProcurementEvent): WebArchiveLevel | undefined {
  // The published event can carry an explicitly reviewed publisher tier. Older
  // records only establish a tier when scope and publisher agree.
  const explicit = (event.evidence as ProcurementEvent["evidence"] & { publisher_tier?: unknown }).publisher_tier;
  if (typeof explicit === "string") {
    return levels.find(level => level === explicit);
  }
  if (event.region === null && event.source.publisher === nationalAwardPublisher) return "national";
  if (event.region && provinces.has(event.region) && event.source.publisher.startsWith(event.region) &&
      /医疗保障局|公共资源交易中心|药品和医用耗材集中采购中心|药械联合采购中心/.test(event.source.publisher)) return "province";
}

export async function catalogEvents(db: Db, rounds: string[]): Promise<WebArchiveEvent[]> {
  if (!rounds.length) return [];
  const { rows } = await db.query<ProcurementEvent>(`
    SELECT * FROM orth_catalog.procurement_event_v1
    WHERE round_id = ANY($1::text[]) ORDER BY announced_on DESC, event_id
  `, [rounds]);
  return rows.flatMap(event => {
    const level = publicationLevel(event);
    return level ? [{ ...event, level }] : [];
  });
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

function amountEvidence(price: CatalogPrice, award: ProcurementEvent, officialPredecessor?: CatalogPrice): WebSource | undefined {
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
      return { title: source.attachment_title, url: source.attachment_url, location: `${source.sheet_name} · ${source.price_cell}` };
    }
    return;
  }
  for (const reference of price.evidence) {
    const location = evidenceLocation(reference);
    if (!location) continue;
    const inAward = reference.url === award.source.url;
    const inAttachment = award.evidence.attachments?.some(source =>
      source.url === reference.url && !!source.sha256 && reference.sha256 === source.sha256);
    if ((inAward || inAttachment) && validHttps(reference.url)) return { title: reference.title, url: reference.url, location };
  }
}

interface CurrentPrice {
  linked_id: string;
  snapshot: CatalogPrice;
  original: CatalogPrice;
  official_correction: boolean;
}

function nationalCandidates(subject: PriceSubject, available: CurrentPrice[], awards: ProcurementEvent[],
  tracePrices: Map<string, [specId: string, priceIds: string[]]>): WebNationalPrice[] {
  const { kind, namespace, value, snapshot } = subject;
  const trace = kind === "product_spec" ? tracePrices.get(JSON.stringify([namespace, value])) : undefined;
  const ids = new Set([...(snapshot.price_ids ?? []), ...(trace?.[1] ?? [])]);
  const candidates = available.flatMap(({ linked_id, snapshot: price, original, official_correction }) => {
    if (!price.round_id || price.round_id !== snapshot.scope.round_id || price.region !== "全国" ||
        price.hospital_id !== null || price.price_type !== "正式中选价" || !price.unit?.trim() ||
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
      if (source) return [{
        price_id: price.price_id, amount: price.amount, unit: price.unit, round_id: price.round_id,
        subject: priceSubject, subject_kind: price.subject_kind, category_price: price.subject_kind === "kit_category",
        source, association: link?.evidence, award
      }];
    }
    return [];
  });
  return [...new Map(candidates.map(quote => [quote.price_id, quote])).values()];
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

export async function nationalPrices(db: Db, objects: PriceSubject[], events: WebArchiveEvent[]) {
  const tracePrices = await tracePriceReferences(db, objects);
  const ids = new Set(objects.flatMap(({ snapshot }) =>
    [...(snapshot.price_links?.map(link => link.price_id) ?? []), ...(snapshot.price_ids ?? [])]));
  for (const [, traceIds] of tracePrices.values()) traceIds.forEach(id => ids.add(id));
  const prices = ids.size ? (await db.query<CurrentPrice>(`
    WITH RECURSIVE version(linked_id, price_id, snapshot, original) AS (
      SELECT price_id, price_id, snapshot, snapshot
      FROM orth_catalog.catalog_price_v1 WHERE price_id = ANY($1::text[])
      UNION ALL
      SELECT version.linked_id, revised.price_id, to_jsonb(revised) - 'published_at', version.original
      FROM version JOIN orth_catalog.price_v1 AS revised ON revised.supersedes_price_id = version.price_id
    )
    SELECT linked_id, snapshot, original, CASE WHEN linked_id <> price_id THEN EXISTS (
      SELECT 1 FROM orth_catalog.price_evidence_v1 AS history
      CROSS JOIN LATERAL jsonb_array_elements(history.revisions) AS revision
      WHERE history.price_id = version.price_id AND revision->>'operation' = 'official_correction'
        AND revision->'source' = version.snapshot->'source'
    ) ELSE false END AS official_correction
    FROM version
    WHERE NOT EXISTS (SELECT 1 FROM orth_catalog.price_v1 WHERE supersedes_price_id = version.price_id)
    ORDER BY linked_id
  `, [[...ids]])).rows : [];
  const awards = events.filter(event => event.event_type === "official_award" && event.level === "national" && event.region === null);
  return objects.map(object => {
    const candidates = nationalCandidates(object, prices, awards, tracePrices);
    const choice: WebNationalPrices = {
      kind: candidates.length === 1 ? "verified" : candidates.length > 1 ? "multiple" : "unverified",
      candidates
    };
    return choice;
  });
}
