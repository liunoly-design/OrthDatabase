import type { Request } from "express";
import type { PoolClient } from "pg";
import type { CatalogComponent, CatalogMember, CatalogSpecification, CatalogSystem } from "../../contracts/catalog-v1.d.ts";
import type { WorkbookEvidence } from "../../contracts/price-v1.d.ts";
import type {
  WebArchiveIdentifier, WebArchiveLinkedIdentifiers, WebCatalogArchive, WebCatalogRow, WebCatalogSearch, WebNationalPrices, WebObjectKind,
  WebObjectRelation, WebSearchField, WebSearchFields
} from "../../contracts/catalog-web-v1.d.ts";
import { validCatalogKeyPart } from "./catalog-system-query.ts";
import { catalogEvents, nationalPrices } from "./catalog-web-prices.ts";
import { hospitalModelClues, manufacturerArchive } from "./catalog-web-archive-sources.ts";
import { officialArchiveRecords } from "./catalog-web-authority.ts";

type Db = Pick<PoolClient, "query">;
const pageSize = 20;
const relatedIdentifierPageSize = 20;
export const webFilterNames = ["insurance", "name", "category", "registration", "certificate", "enterprise"] as const;
const kinds = ["system", "component", "product_spec"] as const;
export function isWebObjectKind(value: unknown): value is WebObjectKind {
  return typeof value === "string" && kinds.some(kind => kind === value);
}

type Position = [kind: WebObjectKind, namespace: string, value: string];
interface WebFilters {
  fields: WebSearchFields;
  kind: "all" | "system" | "products";
  boundary: Position | null;
  backwards: boolean;
}

const cursorFor = (position: Position) => Buffer.from(JSON.stringify(position)).toString("base64url");

function readPosition(input: unknown): Position | null {
  if (typeof input !== "string" || !/^[a-z0-9_-]{1,4096}$/i.test(input)) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(input, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length !== 3) return null;
    const [kind, namespace, code] = value;
    if (!isWebObjectKind(kind) || !validCatalogKeyPart(namespace) || !validCatalogKeyPart(code)) return null;
    const position: Position = [kind, namespace, code];
    return cursorFor(position) === input ? position : null;
  } catch {
    return null;
  }
}

export function parseWebFilters(query: Request["query"]): WebFilters | null {
  const fields: WebSearchFields = {};
  for (const key of webFilterNames) {
    const value = query[key];
    if (value === undefined || value === "") continue;
    if (typeof value !== "string" || value.length > 200 || /[\u0000-\u001f]/.test(value)) return null;
    if (value.trim()) fields[key] = value.trim();
  }
  const { kind = "all", after, before } = query;
  if (kind !== "all" && kind !== "system" && kind !== "products") return null;
  if (after !== undefined && before !== undefined) return null;
  const cursor = before ?? after;
  const boundary = cursor === undefined ? null : readPosition(cursor);
  if (cursor !== undefined && !boundary) return null;
  return { fields, kind, boundary, backwards: before !== undefined };
}

type ObjectSnapshot = (CatalogSystem | CatalogComponent | CatalogSpecification);
interface ObjectRow {
  kind: WebObjectKind;
  namespace: string;
  value: string;
  snapshot: ObjectSnapshot;
  category: string | null;
  enterprise: string | null;
  enterprise_role: string | null;
  certificate_name: string | null;
  certificate_number: string | null;
  identity_evidence: WorkbookEvidence | null;
  certificate_evidence: WorkbookEvidence | null;
}
interface MatchedObject extends ObjectRow {
  matches_directly: boolean;
  matches_indirectly?: boolean;
  matches_through?: WebObjectRelation[];
}

const objectSources = [
  ["system", "catalog_system_v1"], ["component", "catalog_component_v1"], ["product_spec", "catalog_specification_v1"]
] as const;
const objectProjection = (kind: WebObjectKind, from: string) => `
  SELECT '${kind}'::text AS kind, object.namespace, object.value, object.snapshot,
    COALESCE(object.snapshot->>'category', fields.category) AS category,
    COALESCE(object.snapshot->>'applicant', fields.enterprise) AS enterprise,
    CASE WHEN object.snapshot->>'applicant' IS NOT NULL THEN '申报企业' ELSE fields.enterprise_role END AS enterprise_role,
    fields.certificate_name, fields.certificate_number, fields.identity_evidence, fields.certificate_evidence
  FROM orth_catalog.${from} AS object
  LEFT JOIN orth_catalog.catalog_web_identity_v1 AS fields
    ON (fields.kind, fields.namespace, fields.value) = ('${kind}', object.namespace, object.value)
`;

const objects = objectSources.map(([kind, view]) => objectProjection(kind, view)).join(" UNION ALL ");
const mode = { all: null, system: "system", products: "component" } as const;
const fieldsParameter = (fields: WebSearchFields) => webFilterNames.map(name => fields[name] ?? null);

// A compound search can use attributes of the system and one explicitly published
// descendant. The descendant must satisfy the other fields as one object.
function matches(row: "object" | "related", parent?: "object", includeLinked = false) {
  const partial = (column: string, index: number) =>
    `($${index}::text IS NULL OR strpos(lower(COALESCE(${row}.${column}, '')), lower($${index})) > 0
       ${parent ? `OR strpos(lower(COALESCE(${parent}.${column}, '')), lower($${index})) > 0` : ""})`;
  const hasId = (scheme: "nhsa_27" | "registration_number", index: number) => `
    EXISTS (
      SELECT 1 FROM jsonb_array_elements(${row}.snapshot->'identifiers') AS identifier
      WHERE identifier->>'scheme' = '${scheme}' AND identifier->>'value' = $${index}
        AND jsonb_array_length(coalesce(identifier->'evidence', '[]')) > 0
        ${parent || includeLinked ? "" : "AND identifier->>'via_component' IS NULL"}
    )
  `;
  return `
    ($1::text IS NULL OR ${hasId("nhsa_27", 1)}) AND
    ($2::text IS NULL OR strpos(lower(${row}.snapshot->>'name'), lower($2)) > 0
       ${parent ? "OR strpos(lower(object.snapshot->>'name'), lower($2)) > 0" : ""}) AND
    ($3::text IS NULL OR ${row}.category = $3 ${parent ? "OR object.category = $3" : ""}) AND
    ($4::text IS NULL OR ${hasId("registration_number", 4)}) AND
    ${partial("certificate_name", 5)} AND
    ($4::text IS NULL OR $5::text IS NULL OR ${row}.certificate_number = $4) AND
    ${partial("enterprise", 6)}
  `;
}

const directMatch = `COALESCE((${matches("object")}), false)`;
const linkedProductMatch = `object.kind = 'product_spec' AND $4::text IS NOT NULL AND (${matches("object", undefined, true)})`;

const relatedForSystem = `
  SELECT related.kind, related.namespace, related.value, related.snapshot->>'name' AS name,
         member->>'role' AS role, member->'evidence' AS evidence,
         related.snapshot->'evidence' AS supporting_evidence
  FROM jsonb_array_elements(object.snapshot->'members') AS member
  JOIN objects AS related ON
    (related.kind = 'component' AND related.namespace = member#>>'{component,namespace}' AND related.value = member#>>'{component,value}')
    OR (related.kind = 'product_spec' AND related.snapshot#>>'{component,namespace}' = member#>>'{component,namespace}'
        AND related.snapshot#>>'{component,value}' = member#>>'{component,value}')
  WHERE object.kind = 'system' AND (member->'evidence'->>'url') IS NOT NULL
    AND (${matches("related", "object")})
`;

const relationResult = (row: { kind: WebObjectKind; namespace: string; value: string; name: string; role: string;
  evidence: WorkbookEvidence; supporting_evidence?: WorkbookEvidence }): WebObjectRelation => ({
  kind: row.kind, key: { namespace: row.namespace, value: row.value }, name: row.name, role: row.role,
  evidence: row.evidence, supporting_evidence: row.supporting_evidence
});

function ownIdentifiers(snapshot: ObjectSnapshot, scheme: string) {
  if (!("identifiers" in snapshot)) return [];
  return [...new Set(snapshot.identifiers.filter(id => id.scheme === scheme && id.evidence.length &&
    (!("via_component" in id) || !id.via_component)).map(id => id.value))];
}

function webRow(row: MatchedObject, price: WebNationalPrices, filtered: boolean): WebCatalogRow {
  const { kind, namespace, value, snapshot, category, enterprise, enterprise_role, certificate_name, certificate_number } = row;
  return {
    kind, key: { namespace, value }, name: snapshot.name, category, enterprise, enterprise_role,
    certificate_name, certificate_number, insurance: ownIdentifiers(snapshot, "nhsa_27"),
    registration: ownIdentifiers(snapshot, "registration_number"),
    match: filtered ? row.matches_directly ? "direct" : (row.matches_indirectly || row.matches_through?.length) ? "related" : null : null, national_price: price
  };
}

export async function searchWebCatalog(db: Db, filters: WebFilters): Promise<WebCatalogSearch> {
  const { fields, kind, boundary, backwards } = filters;
  const filled = Object.keys(fields).length > 0;
  const rank = (kind: string) => `CASE ${kind} WHEN 'system' THEN 0 WHEN 'component' THEN 1 ELSE 2 END`;
  const order = backwards ? "DESC" : "ASC";
  const comparator = backwards ? "<" : ">";
  const parameters = [...fieldsParameter(fields), mode[kind], ...(boundary ?? [null, null, null]), filled];
  const { rows } = await db.query<MatchedObject>(`
    WITH objects AS NOT MATERIALIZED (${objects})
    SELECT object.*, direct.hit AS matches_directly, member_match.hit AS matches_indirectly
    FROM objects AS object
    CROSS JOIN LATERAL (SELECT ${directMatch} AS hit) AS direct
    CROSS JOIN LATERAL (SELECT CASE
      WHEN NOT $11::boolean OR direct.hit THEN false
      WHEN object.kind = 'system' THEN EXISTS (${relatedForSystem})
      ELSE ${linkedProductMatch} END AS hit) AS member_match
    WHERE ($7::text IS NULL OR CASE WHEN $7 = 'system' THEN object.kind = 'system' ELSE object.kind <> 'system' END)
      AND ($8::text IS NULL OR (${rank("object.kind")}, object.namespace COLLATE "C", object.value COLLATE "C")
        ${comparator} (${rank("$8::text")}, $9::text, $10::text))
      AND (direct.hit OR member_match.hit)
    ORDER BY ${rank("object.kind")} ${order}, object.namespace COLLATE "C" ${order}, object.value COLLATE "C" ${order}
    LIMIT ${pageSize + 1}
  `, parameters);
  const hasMore = rows.length > pageSize;
  const selected = rows.slice(0, pageSize);
  if (backwards) selected.reverse();
  const first = selected.at(0);
  const last = selected.at(-1);
  const events = await catalogEvents(db, [...new Set(selected.map(row => row.snapshot.scope.round_id))]);
  const prices = await nationalPrices(db, selected, events);
  const { rows: categories } = await db.query<{ category: string }>(`
    SELECT DISTINCT category FROM (
      SELECT snapshot->>'category' AS category FROM orth_catalog.catalog_system_v1
        WHERE $1::text IS DISTINCT FROM 'products'
      UNION ALL SELECT category FROM orth_catalog.catalog_web_identity_v1
        WHERE $1::text IS DISTINCT FROM 'system') AS published
    WHERE category IS NOT NULL AND category <> '' ORDER BY category
  `, [kind]);
  return {
    items: selected.map((row, i) => webRow(row, prices[i], filled)),
    categories: categories.map(({ category }) => category),
    previous: first && (backwards ? hasMore : !!boundary) ? cursorFor([first.kind, first.namespace, first.value]) : null,
    next: last && (backwards ? !!boundary : hasMore) ? cursorFor([last.kind, last.namespace, last.value]) : null
  };
}

async function archiveRelations(db: Db, row: ObjectRow): Promise<WebObjectRelation[]> {
  if (row.kind === "system") {
    const system = row.snapshot as CatalogSystem;
    const { rows } = await db.query<{ namespace: string; value: string; name: string; member: CatalogMember }>(`
      SELECT component.namespace, component.value, component.snapshot->>'name' AS name, member
      FROM jsonb_array_elements($1) WITH ORDINALITY AS members(member, position)
      JOIN orth_catalog.catalog_component_v1 AS component
        ON (component.namespace, component.value) = (member#>>'{component,namespace}', member#>>'{component,value}')
      ORDER BY position
    `, [JSON.stringify(system.members)]);
    return rows.map(item => relationResult({ ...item, kind: "component", role: item.member.role, evidence: item.member.evidence }));
  }
  const component = row.kind === "product_spec" ? (row.snapshot as CatalogSpecification).component
    : { namespace: row.namespace, value: row.value };
  if (!component) return [];
  const { rows } = await db.query<Parameters<typeof relationResult>[0]>(`
    SELECT 'system' AS kind, system.namespace, system.value, system.snapshot->>'name' AS name,
           member->>'role' AS role, member->'evidence' AS evidence
    FROM orth_catalog.catalog_system_v1 AS system
    CROSS JOIN LATERAL jsonb_array_elements(system.snapshot->'members') AS member
    WHERE system.snapshot->'members' @> jsonb_build_array(jsonb_build_object('component', $1::jsonb))
      AND member->'component' = $1::jsonb
    ORDER BY system.namespace, system.value
  `, [JSON.stringify(component)]);
  if (row.kind === "component") {
    const { rows: children } = await db.query<Parameters<typeof relationResult>[0]>(`
      SELECT 'product_spec' AS kind, namespace, value, snapshot->>'name' AS name,
             '所属品规' AS role, snapshot->'evidence' AS evidence
      FROM orth_catalog.catalog_specification_v1
      WHERE (snapshot#>>'{component,namespace}', snapshot#>>'{component,value}') = ($1, $2)
      ORDER BY namespace COLLATE "C", value COLLATE "C" LIMIT 30
    `, [row.namespace, row.value]);
    rows.push(...children);
  }
  if (row.kind === "product_spec") {
    const { rows: [parent] } = await db.query<{ name: string; evidence: WorkbookEvidence }>(`
      SELECT snapshot->>'name' AS name, snapshot->'evidence' AS evidence FROM orth_catalog.catalog_component_v1
      WHERE namespace = $1 AND value = $2
    `, [component.namespace, component.value]);
    if (parent) rows.unshift({ ...component, ...parent, kind: "component", role: "所属部件",
      supporting_evidence: row.snapshot.evidence });
  }
  return rows.map(relationResult);
}

function archivedIdentifiers(snapshot: ObjectSnapshot): WebArchiveIdentifier[] {
  return ("identifiers" in snapshot ? snapshot.identifiers : []).filter(identifier => identifier.evidence.length > 0);
}

async function relatedArchiveIdentifiers(db: Db, row: ObjectRow) {
  if (row.kind === "product_spec") return [];
  const members = row.kind === "system" ? (row.snapshot as CatalogSystem).members :
    [{ component: row.snapshot.key, evidence: row.snapshot.evidence, role: "所属品规" }];
  if (!members.length) return [];
  const { rows } = await db.query<{ namespace: string; value: string; snapshot: CatalogSpecification; evidence: WorkbookEvidence }>(`
    SELECT DISTINCT ON (specification.namespace, specification.value)
      specification.namespace, specification.value, specification.snapshot, member->'evidence' AS evidence
    FROM jsonb_array_elements($1) WITH ORDINALITY AS members(member, position)
    JOIN orth_catalog.catalog_component_v1 AS component
      ON (component.namespace, component.value) = (member#>>'{component,namespace}', member#>>'{component,value}')
    JOIN orth_catalog.catalog_specification_v1 AS specification
      ON (specification.snapshot#>>'{component,namespace}', specification.snapshot#>>'{component,value}') =
         (component.namespace, component.value)
    WHERE member#>>'{evidence,url}' IS NOT NULL AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(specification.snapshot->'identifiers') AS identifier
      WHERE identifier->>'scheme' IN ('udi_di', 'nhsa_27')
        AND jsonb_array_length(coalesce(identifier->'evidence','[]')) > 0
    )
    ORDER BY specification.namespace, specification.value, position
    LIMIT ${relatedIdentifierPageSize + 1}
  `, [JSON.stringify(members)]);
  return rows.flatMap(({ namespace, value, snapshot, evidence }) => snapshot.component ? [{
    kind: "product_spec", key: { namespace, value }, name: snapshot.name, model: snapshot.model,
    specification: snapshot.specification, role: "关联品规", evidence, supporting_evidence: snapshot.evidence,
    identifiers: archivedIdentifiers(snapshot), authority_records: officialArchiveRecords(snapshot),
    parent_component: snapshot.component
  } satisfies WebArchiveLinkedIdentifiers & { parent_component: NonNullable<CatalogSpecification["component"]> }] : []);
}

export async function webCatalogArchive(db: Db, kind: WebObjectKind, namespace: string, value: string, fields: WebSearchFields):
  Promise<WebCatalogArchive | null> {
  const filled = Object.keys(fields).length > 0;
  const { rows: [object] } = await db.query<MatchedObject>(`
    WITH objects AS NOT MATERIALIZED (${objects})
    SELECT object.*, ${directMatch} AS matches_directly,
      COALESCE((NOT ${directMatch} AND ${linkedProductMatch}), false) AS matches_indirectly,
      CASE WHEN $10::boolean AND object.kind = 'system' AND NOT ${directMatch}
        THEN ARRAY(SELECT jsonb_build_object('kind', match.kind, 'key', jsonb_build_object('namespace', match.namespace, 'value', match.value),
                   'name', match.name, 'role', match.role, 'evidence', match.evidence, 'supporting_evidence', match.supporting_evidence)
                   FROM (${relatedForSystem}) AS match
                   ORDER BY match.kind, match.namespace, match.value LIMIT 20)
        ELSE ARRAY[]::jsonb[] END AS matches_through
    FROM objects AS object WHERE (object.kind, object.namespace, object.value) = ($7, $8, $9)
  `, [...fieldsParameter(fields), kind, namespace, value, filled]);
  if (!object) return null;
  const { snapshot } = object;
  const events = await catalogEvents(db, [snapshot.scope.round_id]);
  const [price] = await nationalPrices(db, [object], events);
  const relations = await archiveRelations(db, object);
  const identifiers = archivedIdentifiers(snapshot);
  const linked = await relatedArchiveIdentifiers(db, object);
  const identityEvidence = [object.identity_evidence, object.certificate_evidence].filter((evidence): evidence is WorkbookEvidence =>
    !!evidence?.cells.length);
  const manufacturerEvidence = object.enterprise_role === "医疗器械注册人" && object.certificate_evidence
    ? [snapshot.evidence, object.certificate_evidence] : identityEvidence.length ? identityEvidence : [snapshot.evidence];
  return {
    object: webRow(object, price, filled), scope: snapshot.scope, status: snapshot.status, evidence: snapshot.evidence,
    identity_evidence: identityEvidence,
    model: "model" in snapshot ? snapshot.model : null, specification: "specification" in snapshot ? snapshot.specification : null,
    identifiers,
    authority_records: officialArchiveRecords(kind === "product_spec" ? snapshot as CatalogSpecification : null),
    related_identifiers: linked.slice(0, relatedIdentifierPageSize).map(({ parent_component, ...entry }) => entry),
    related_identifiers_limited: linked.length > relatedIdentifierPageSize,
    manufacturer: manufacturerArchive(object.enterprise, object.enterprise_role, manufacturerEvidence),
    hospital_clues: hospitalModelClues({ kind, key: { namespace, value }, model: "model" in snapshot ? snapshot.model : null,
      parent_component: "component" in snapshot ? snapshot.component : null, identifiers, related: linked }),
    matched_identifiers: object.matches_indirectly ? identifiers.filter(identifier => identifier.scheme === "registration_number" &&
      "via_component" in identifier && !!identifier.via_component && identifier.value === fields.registration) : [],
    related_matches: object.matches_through?.length ? object.matches_through : object.matches_indirectly
      ? relations.filter(item => item.kind === "component") : [],
    relations, events
  };
}
