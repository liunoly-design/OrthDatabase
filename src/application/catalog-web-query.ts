import type { Request } from "express";
import type { PoolClient } from "pg";
import type { CatalogComponent, CatalogSpecification, CatalogSystem } from "../../contracts/catalog-v1.d.ts";
import type { WorkbookEvidence } from "../../contracts/price-v1.d.ts";
import type {
  WebCatalogArchive, WebCatalogRow, WebCatalogSearch, WebNationalPrices, WebObjectKind, WebSearchFields
} from "../../contracts/catalog-web-v1.d.ts";
import { validCatalogKeyPart } from "./catalog-system-query.ts";
import { catalogAwards, nationalPrices } from "./catalog-web-prices.ts";
import { findOfficialInsuranceCode, officialArchiveRecords } from "./catalog-web-authority.ts";

type Db = Pick<PoolClient, "query">;
const pageSize = 20;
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
}
const objectSources = [
  ["system", "catalog_system_v1"], ["component", "catalog_component_v1"], ["product_spec", "catalog_specification_v1"]
] as const;
const objectProjection = (kind: WebObjectKind, from: string) => `
  SELECT '${kind}'::text AS kind, object.namespace, object.value, object.snapshot,
    COALESCE(object.snapshot->>'category', fields.category) AS category,
    COALESCE(object.snapshot->>'applicant', fields.enterprise) AS enterprise,
    CASE WHEN object.snapshot->>'applicant' IS NOT NULL THEN '申报企业' ELSE fields.enterprise_role END AS enterprise_role,
    fields.certificate_name, fields.certificate_number, fields.identity_evidence
  FROM orth_catalog.${from} AS object
  LEFT JOIN orth_catalog.catalog_web_identity_v1 AS fields
    ON (fields.kind, fields.namespace, fields.value) = ('${kind}', object.namespace, object.value)
`;

const objects = objectSources.map(([kind, view]) => objectProjection(kind, view)).join(" UNION ALL ");
const mode = { all: null, system: "system", products: "component" } as const;
const fieldsParameter = (fields: WebSearchFields) => webFilterNames.map(name => fields[name] ?? null);

function ownRegistration(snapshot: ObjectSnapshot) {
  if (!("identifiers" in snapshot)) return [];
  return [...new Set(snapshot.identifiers.filter(id => id.scheme === "registration_number" && id.evidence.length &&
    !id.via_component).map(id => id.value))];
}

function webRow(row: ObjectRow, price: WebNationalPrices,
  authority = officialArchiveRecords(row.kind === "product_spec" ? row.snapshot as CatalogSpecification : null)): WebCatalogRow {
  const { kind, namespace, value, snapshot, category, enterprise, enterprise_role, certificate_name } = row;
  return {
    kind, key: { namespace, value }, name: snapshot.name, category, enterprise, enterprise_role,
    certificate_name, insurance: authority.nhsa.map(record => record.code),
    registration: ownRegistration(snapshot), national_price: price
  };
}

const directRegistration = `
  identifier->>'scheme' = 'registration_number'
  AND identifier->>'via_component' IS NULL
  AND jsonb_array_length(COALESCE(identifier->'evidence', '[]')) > 0
`;

export async function searchWebCatalog(db: Db, filters: WebFilters): Promise<WebCatalogSearch> {
  const { fields, kind, boundary, backwards } = filters;
  const rank = (kind: string) => `CASE ${kind} WHEN 'system' THEN 0 WHEN 'component' THEN 1 ELSE 2 END`;
  const order = backwards ? "DESC" : "ASC";
  const comparator = backwards ? "<" : ">";
  const insurance = fields.insurance ? findOfficialInsuranceCode(fields.insurance) : null;
  const parameters = [...fieldsParameter(fields), mode[kind], ...(boundary ?? [null, null, null]), insurance];
  const { rows } = await db.query<ObjectRow>(`
    WITH objects AS NOT MATERIALIZED (${objects})
    SELECT object.* FROM objects AS object
    WHERE ($7::text IS NULL OR CASE WHEN $7 = 'system' THEN object.kind = 'system' ELSE object.kind <> 'system' END)
      AND ($8::text IS NULL OR (${rank("object.kind")}, object.namespace COLLATE "C", object.value COLLATE "C")
        ${comparator} (${rank("$8::text")}, $9::text, $10::text))
      AND ($1::text IS NULL OR (object.kind = 'product_spec'
        AND (object.namespace, object.value, object.snapshot->>'model', object.snapshot->>'specification') =
             ($11::jsonb->>'namespace', $11::jsonb->>'value', $11::jsonb->>'model', $11::jsonb->>'specification')
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(object.snapshot->'identifiers') AS identifier
          WHERE ${directRegistration} AND identifier->>'value' = $11::jsonb->>'registration')))
      AND ($2::text IS NULL OR strpos(lower(object.snapshot->>'name'), lower($2)) > 0)
      AND ($3::text IS NULL OR object.category = $3)
      AND ($4::text IS NULL OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(object.snapshot->'identifiers') AS identifier
        WHERE ${directRegistration} AND identifier->>'value' = $4
      ))
      AND ($5::text IS NULL OR strpos(lower(object.certificate_name), lower($5)) > 0)
      AND ($4::text IS NULL OR $5::text IS NULL OR object.certificate_number = $4)
      AND ($6::text IS NULL OR strpos(lower(object.enterprise), lower($6)) > 0)
    ORDER BY ${rank("object.kind")} ${order}, object.namespace COLLATE "C" ${order}, object.value COLLATE "C" ${order}
    LIMIT ${pageSize + 1}
  `, parameters);
  const hasMore = rows.length > pageSize;
  const selected = rows.slice(0, pageSize);
  if (backwards) selected.reverse();
  const first = selected.at(0);
  const last = selected.at(-1);
  const awards = await catalogAwards(db, [...new Set(selected.map(row => row.snapshot.scope.round_id))]);
  const prices = await nationalPrices(db, selected, awards);
  const { rows: categories } = await db.query<{ category: string }>(`
    SELECT DISTINCT category FROM (
      SELECT snapshot->>'category' AS category FROM orth_catalog.catalog_system_v1
        WHERE $1::text IS DISTINCT FROM 'products'
      UNION ALL SELECT category FROM orth_catalog.catalog_web_identity_v1
        WHERE $1::text IS DISTINCT FROM 'system') AS published
    WHERE category IS NOT NULL AND category <> '' ORDER BY category
  `, [kind]);
  return {
    items: selected.map((row, i) => webRow(row, prices[i])),
    categories: categories.map(({ category }) => category),
    previous: first && (backwards ? hasMore : !!boundary) ? cursorFor([first.kind, first.namespace, first.value]) : null,
    next: last && (backwards ? !!boundary : hasMore) ? cursorFor([last.kind, last.namespace, last.value]) : null
  };
}

export async function webCatalogArchive(db: Db, kind: WebObjectKind, namespace: string, value: string):
  Promise<WebCatalogArchive | null> {
  const view = objectSources.find(([sourceKind]) => sourceKind === kind)?.[1];
  if (!view) return null;
  const { rows: [object] } = await db.query<ObjectRow>(`
    SELECT * FROM (${objectProjection(kind, view)}) AS object
    WHERE namespace = $1 AND value = $2
  `, [namespace, value]);
  if (!object) return null;
  const { snapshot } = object;
  const awards = await catalogAwards(db, [snapshot.scope.round_id]);
  const [price] = await nationalPrices(db, [object], awards);
  const specification = kind === "product_spec" ? snapshot as CatalogSpecification : null;
  const authority = officialArchiveRecords(specification);
  const companyEvidence = object.identity_evidence ?? snapshot.evidence;
  const companySource = kind === "product_spec" ? authority.nmpa.find(record =>
    object.enterprise_role === "医疗器械注册人" && record.registrant === object.enterprise)?.source ?? null : {
    url: companyEvidence.url, title: companyEvidence.title, location: `${companyEvidence.sheet_name} · 第 ${companyEvidence.row_number} 行`
  };
  return {
    object: webRow(object, price, authority),
    status: snapshot.status.kind,
    model: specification?.model ?? null,
    specification: specification?.specification ?? null,
    authority_records: authority,
    manufacturer: object.enterprise ? { name: object.enterprise, role: object.enterprise_role, source: companySource } : null
  };
}
