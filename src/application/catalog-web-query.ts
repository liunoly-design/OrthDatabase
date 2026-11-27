import type { Request } from "express";
import type { PoolClient } from "pg";
import type { CatalogComponent, CatalogSpecification, CatalogSystem } from "../../contracts/catalog-v1.d.ts";
import type { EvidenceReference, WorkbookEvidence } from "../../contracts/price-v1.d.ts";
import type {
  WebAuthorityRecords, WebCatalogArchive, WebCatalogRow, WebCatalogSearch, WebEnterpriseRecord, WebEntityArchive, WebEntityKind,
  WebNationalPrices, WebObjectKind, WebPublicIdentifiers, WebSearchFields, WebSource
} from "../../contracts/catalog-web-v1.d.ts";
import { validCatalogKeyPart } from "./catalog-system-query.ts";
import { catalogAwards, nationalPrices } from "./catalog-web-prices.ts";
import { findOfficialCompanyProducts, findOfficialInsuranceCode, officialArchiveRecords } from "./catalog-web-authority.ts";

type Db = Pick<PoolClient, "query">;
const pageSize = 20;
export const webFilterNames = ["insurance", "name", "category", "registration", "certificate", "enterprise"] as const;
const kinds = ["system", "component", "product_spec"] as const;
export function isWebObjectKind(value: unknown): value is WebObjectKind {
  return typeof value === "string" && kinds.some(kind => kind === value);
}

type Position = [kind: WebObjectKind, namespace: string, value: string];
interface WebPage {
  boundary: Position | null;
  backwards: boolean;
}
interface WebFilters extends WebPage {
  fields: WebSearchFields;
  kind: "all" | "system" | "products";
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
  const { kind = "all" } = query;
  if (kind !== "all" && kind !== "system" && kind !== "products") return null;
  const page = parseEntityPage(query);
  return page && { fields, kind, ...page };
}

export function parseEntityPage({ after, before }: Request["query"]): WebPage | null {
  if (after !== undefined && before !== undefined) return null;
  const cursor = before ?? after;
  const boundary = cursor === undefined ? null : readPosition(cursor);
  if (cursor !== undefined && !boundary) return null;
  return { boundary, backwards: before !== undefined };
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
  registrant: string | null;
  certificate_name: string | null;
  certificate_number: string | null;
  identity_evidence: WorkbookEvidence | null;
  certificate_evidence: WorkbookEvidence | null;
}
const objectSources = [
  ["system", "catalog_system_v1"], ["component", "catalog_component_v1"], ["product_spec", "catalog_specification_v1"]
] as const;
const objectProjection = (kind: WebObjectKind, from: string) => `
  SELECT '${kind}'::text AS kind, object.namespace, object.value, object.snapshot,
    COALESCE(object.snapshot->>'category', fields.category) AS category,
    COALESCE(object.snapshot->>'applicant', fields.enterprise) AS enterprise,
    CASE WHEN object.snapshot->>'applicant' IS NOT NULL THEN '申报企业' ELSE fields.enterprise_role END AS enterprise_role,
    ${kind === "component" ? "company.registrant" : "CASE WHEN fields.enterprise_role = '医疗器械注册人' THEN fields.enterprise END"} AS registrant,
    fields.certificate_name, fields.certificate_number, fields.identity_evidence, fields.certificate_evidence
  FROM orth_catalog.${from} AS object
  LEFT JOIN orth_catalog.catalog_web_identity_v1 AS fields
    ON (fields.kind, fields.namespace, fields.value) = ('${kind}', object.namespace, object.value)
  ${kind === "component" ? `LEFT JOIN orth_catalog.catalog_web_registrant_v1 AS company
    ON (company.namespace, company.value) = (object.namespace, object.value)` : ""}
`;

const objects = objectSources.map(([kind, view]) => objectProjection(kind, view)).join(" UNION ALL ");
const mode = { all: null, system: "system", products: "component" } as const;
const fieldsParameter = (fields: WebSearchFields) => webFilterNames.map(name => fields[name] ?? null);

function directRegistrations(snapshot: ObjectSnapshot) {
  return "identifiers" in snapshot ? snapshot.identifiers.filter(id =>
    id.scheme === "registration_number" && id.evidence.length && !id.via_component) : [];
}

function sourceOf(evidence: EvidenceReference): WebSource {
  const location = "sheet_name" in evidence ? `${evidence.sheet_name} · 第 ${evidence.row_number} 行` :
    "page" in evidence ? `第 ${evidence.page} 页` : evidence.section;
  return { url: evidence.url, title: evidence.title, location };
}

function specificationOf(row: ObjectRow) {
  return row.kind === "product_spec" ? row.snapshot as CatalogSpecification : null;
}

function publicIdentifiers(snapshot: ObjectSnapshot, authority: WebAuthorityRecords): WebPublicIdentifiers {
  return {
    insurance: authority.nhsa.map(record => record.code),
    udi_di: authority.nmpa.map(record => record.di),
    registration: [...new Set(directRegistrations(snapshot).map(id => id.value))]
  };
}

function webRow(row: ObjectRow, price: WebNationalPrices,
  authority = officialArchiveRecords(specificationOf(row)), enterpriseFilter?: string): WebCatalogRow {
  const { kind, namespace, value, snapshot, category, enterprise, enterprise_role, certificate_name } = row;
  const matching = enterpriseFilter ? enterpriseRecords(row, authority)
    .filter(record => record.name.toLowerCase().includes(enterpriseFilter.toLowerCase())) : [];
  const shown = matching.find(record => record.name === enterprise && record.role === enterprise_role) ?? matching[0];
  return {
    kind, key: { namespace, value }, name: snapshot.name, category,
    enterprise: shown?.name ?? enterprise, enterprise_role: shown?.role ?? enterprise_role,
    certificate_name, ...publicIdentifiers(snapshot, authority), national_price: price
  };
}

const directRegistration = `
  identifier->>'scheme' = 'registration_number'
  AND identifier->>'via_component' IS NULL
  AND jsonb_array_length(COALESCE(identifier->'evidence', '[]')) > 0
`;

const registrationMatches = (value: string) => `EXISTS (
  SELECT 1 FROM jsonb_array_elements(object.snapshot->'identifiers') AS identifier
  WHERE ${directRegistration} AND identifier->>'value' = ${value}
)`;
const insuranceMatches = (identity: string) => `object.kind = 'product_spec'
  AND (object.namespace, object.value, object.snapshot->>'model', object.snapshot->>'specification') =
      (${identity}->>'namespace', ${identity}->>'value', ${identity}->>'model', ${identity}->>'specification')
  AND ${registrationMatches(identity + "->>'registration'")}
`;
const matchesOfficialCompany = (parameter: string) => `EXISTS (
  SELECT 1 FROM jsonb_array_elements(${parameter}::jsonb) AS binding
  WHERE ${insuranceMatches("binding")}
)`;
const positionOf = ({ kind, namespace, value }: ObjectRow): Position => [kind, namespace, value];

async function objectPage(db: Db, conditions: string, parameters: unknown[], { boundary, backwards }: WebPage) {
  const rank = (kind: string) => `CASE ${kind} WHEN 'system' THEN 0 WHEN 'component' THEN 1 ELSE 2 END`;
  const order = backwards ? "DESC" : "ASC";
  const comparator = backwards ? "<" : ">";
  const [kind, namespace, value] = [1, 2, 3].map(offset => "$" + (parameters.length + offset) + "::text");
  const { rows } = await db.query<ObjectRow>(`
    WITH objects AS NOT MATERIALIZED (${objects})
    SELECT object.* FROM objects AS object
    WHERE (${conditions})
      AND (${kind} IS NULL OR (${rank("object.kind")}, object.namespace COLLATE "C", object.value COLLATE "C")
        ${comparator} (${rank(kind)}, ${namespace}, ${value}))
    ORDER BY ${rank("object.kind")} ${order}, object.namespace COLLATE "C" ${order}, object.value COLLATE "C" ${order}
    LIMIT ${pageSize + 1}
  `, [...parameters, ...(boundary ?? [null, null, null])]);
  const hasMore = rows.length > pageSize;
  const selected = rows.slice(0, pageSize);
  if (backwards) selected.reverse();
  const first = selected.at(0);
  const last = selected.at(-1);
  return {
    rows: selected,
    previous: first && (backwards ? hasMore : !!boundary) ? cursorFor(positionOf(first)) : null,
    next: last && (backwards ? !!boundary : hasMore) ? cursorFor(positionOf(last)) : null
  };
}

export async function searchWebCatalog(db: Db, filters: WebFilters): Promise<WebCatalogSearch> {
  const { fields, kind } = filters;
  const insurance = fields.insurance ? findOfficialInsuranceCode(fields.insurance) : null;
  const companies = fields.enterprise ? findOfficialCompanyProducts(fields.enterprise, false) : [];
  const { rows: selected, previous, next } = await objectPage(db, `
    ($7::text IS NULL OR CASE WHEN $7 = 'system' THEN object.kind = 'system' ELSE object.kind <> 'system' END)
    AND ($1::text IS NULL OR (${insuranceMatches("$8::jsonb")}))
    AND ($2::text IS NULL OR strpos(lower(object.snapshot->>'name'), lower($2)) > 0)
    AND ($3::text IS NULL OR object.category = $3)
    AND ($4::text IS NULL OR ${registrationMatches("$4")})
    AND ($5::text IS NULL OR strpos(lower(object.certificate_name), lower($5)) > 0)
    AND ($4::text IS NULL OR $5::text IS NULL OR object.certificate_number = $4)
    AND ($6::text IS NULL OR strpos(lower(object.enterprise), lower($6)) > 0
      OR strpos(lower(object.registrant), lower($6)) > 0 OR ${matchesOfficialCompany("$9")})
  `, [...fieldsParameter(fields), mode[kind], insurance, JSON.stringify(companies)], filters);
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
    items: selected.map((row, i) => webRow(row, prices[i], undefined, fields.enterprise)),
    categories: categories.map(({ category }) => category),
    previous, next
  };
}

function enterpriseRecords(row: ObjectRow, authority: WebAuthorityRecords) {
  const source = row.kind === "product_spec" ? row.certificate_evidence : row.identity_evidence ?? row.snapshot.evidence;
  const directorySource = source && sourceOf(source);
  const records: WebEnterpriseRecord[] = [];
  const add = (name: string | null, role: string | null, evidence: WebSource | null) => {
    if (name && !records.some(record => record.name === name && record.role === role)) records.push({ name, role, source: evidence });
  };
  for (const record of authority.nmpa) add(record.registrant, "医疗器械注册人", record.source);
  add(row.enterprise, row.enterprise_role, directorySource);
  add(row.registrant, "医疗器械注册人", directorySource);
  for (const record of authority.nhsa) add(record.company, "医保耗材企业", record.source);
  return records;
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
  const specification = specificationOf(object);
  const authority = officialArchiveRecords(specification);
  const enterprises = enterpriseRecords(object, authority);
  return {
    object: webRow(object, price, authority),
    status: snapshot.status.kind,
    model: specification?.model ?? null,
    specification: specification?.specification ?? null,
    authority_records: authority,
    manufacturer: enterprises.find(record => record.name === object.enterprise && record.role === object.enterprise_role) ?? null,
    enterprise_records: enterprises
  };
}

async function registrationOverview(db: Db, number: string) {
  const { rows: [summary] } = await db.query<{
    product_name: string | null; registrant: string | null; evidence: WorkbookEvidence;
  }>(`
    WITH objects AS NOT MATERIALIZED (${objects}), facts AS MATERIALIZED (
      SELECT namespace, value, certificate_name, registrant, COALESCE(certificate_evidence, identity_evidence) AS evidence
      FROM objects AS object
      WHERE object.certificate_number = $1 AND ${registrationMatches("$1")}
    ), consensus AS (
      SELECT CASE WHEN min(certificate_name) = max(certificate_name) THEN min(certificate_name) END AS product_name,
             CASE WHEN min(registrant) = max(registrant) THEN min(registrant) END AS registrant
      FROM facts
    ), verified AS (
      SELECT CASE WHEN facts.certificate_name = consensus.product_name THEN facts.certificate_name END AS product_name,
             CASE WHEN facts.registrant = consensus.registrant THEN facts.registrant END AS registrant,
             facts.evidence, facts.namespace, facts.value
      FROM facts CROSS JOIN consensus
      WHERE facts.evidence IS NOT NULL
    )
    SELECT product_name, registrant, evidence FROM verified
    WHERE product_name IS NOT NULL OR registrant IS NOT NULL
    ORDER BY ((product_name IS NOT NULL)::int + (registrant IS NOT NULL)::int) DESC, namespace, value
    LIMIT 1
  `, [number]);
  return summary;
}

export async function webEntityArchive(db: Db, kind: WebEntityKind, value: string, page: WebPage): Promise<WebEntityArchive | null> {
  const insurance = kind === "insurance" ? findOfficialInsuranceCode(value) : null;
  if (kind === "insurance" && !insurance) return null;
  const officialCompany = kind === "enterprise" ? findOfficialCompanyProducts(value) : [];
  const publishedCompany = "(object.enterprise = $1 OR object.registrant = $1)";
  const condition = {
    enterprise: officialCompany.length ? `(${publishedCompany} OR ${matchesOfficialCompany("$2")})` : publishedCompany,
    registration: registrationMatches("$1"),
    insurance: insuranceMatches("$1::jsonb")
  }[kind];
  const parameters = officialCompany.length ? [value, JSON.stringify(officialCompany)] : [insurance ?? value];
  const { rows, previous, next } = await objectPage(db, condition, parameters, page);
  const first = page.boundary && (kind !== "enterprise" || !rows.length)
    ? (await objectPage(db, condition, parameters, { boundary: null, backwards: false })).rows[0]
    : rows[0];
  if (!first) return null;
  const products = { previous, next, items: rows.map(row => {
    const specification = specificationOf(row);
    const authority = officialArchiveRecords(specification);
    return {
      kind: row.kind, key: { namespace: row.namespace, value: row.value }, name: row.snapshot.name,
      model: specification?.model ?? null, specification: specification?.specification ?? null,
      ...publicIdentifiers(row.snapshot, authority),
      enterprise_roles: kind === "enterprise" ? enterpriseRecords(row, authority)
        .flatMap(record => record.name === value && record.role ? [record.role] : []) : []
    };
  }) };
  if (kind === "enterprise") return { ...products, kind, name: value };
  if (kind === "registration") {
    const identifier = directRegistrations(first.snapshot).find(id => id.value === value);
    const reference = identifier?.evidence[0];
    const summary = await registrationOverview(db, value);
    const evidence = summary?.evidence ?? reference;
    return { ...products, kind, number: value, product_name: summary?.product_name ?? null,
      registrant: summary?.registrant ?? null, source: evidence ? sourceOf(evidence) : null };
  }
  const record = officialArchiveRecords(specificationOf(first)).nhsa.find(entry => entry.code === value);
  return record ? { ...products, kind, record } : null;
}
