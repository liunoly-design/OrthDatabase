import type { DossierCertificate, DossierHospital, ProductMaterial } from "../../contracts/product-materials-v1.d.ts";
import type { Request } from "express";
import type { PoolClient } from "pg";
import type { CatalogComponent, CatalogSpecification, CatalogSystem } from "../../contracts/catalog-v1.d.ts";
import type { EvidenceReference, WorkbookEvidence } from "../../contracts/price-v1.d.ts";
import type {
  WebAuthorityRecords, WebCatalogArchive, WebCatalogRow, WebCatalogSearch, WebInsuranceClassification, WebEnterpriseRecord, WebEntityArchive, WebEntityKind,
  WebHistoricalMatch, WebNationalPrices, WebNhsaRecord, WebNmpaRecord, WebObjectKey, WebObjectKind, WebPublicIdentifiers, WebSearchFields, WebSource
} from "../../contracts/catalog-web-v1.d.ts";
import { validCatalogKeyPart } from "./catalog-system-query.ts";
import { catalogAwards, catalogExecutionScope, catalogPriceHistory, catalogPrices, catalogQuoteDetail, emptyRegionalPrices } from "./catalog-web-prices.ts";
import { findOfficialCompanyProducts, findOfficialInsuranceCode, historicalInsuranceSource, officialArchiveRecords, officialInsuranceBindings } from "./catalog-web-authority.ts";
import { loadCatalogApplicability } from "./catalog-applicability.ts";
import { catalogProvinces } from "./catalog-search-regions.ts";
import { udiArchiveIdentifier } from "../udi-mapping.ts";

type Db = Pick<PoolClient, "query">;
const pageSize = 20;
export const webFilterNames = ["system_id", "insurance", "di", "specification", "manufacturer", "name", "category",
  "registration", "certificate", "enterprise"] as const;
const kinds = ["system", "component", "product_spec", "udi"] as const;
export function isWebObjectKind(value: unknown): value is WebObjectKind {
  return typeof value === "string" && kinds.some(kind => kind === value);
}

type Position = [kind: WebObjectKind, namespace: string, value: string, priority?: 0];
interface WebPage {
  boundary: Position | null;
  backwards: boolean;
}
interface WebFilters extends WebPage {
  fields: WebSearchFields;
  keyword: string;
  kind: "all" | "system" | "products";
  current: boolean;
  region: string | null;
}

const cursorFor = (position: Position) => Buffer.from(JSON.stringify(position)).toString("base64url");

function readPosition(input: unknown): Position | null {
  if (typeof input !== "string" || !/^[a-z0-9_-]{1,4096}$/i.test(input)) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(input, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length < 3 || value.length > 4 || (value.length === 4 && value[3] !== 0)) return null;
    const [kind, namespace, code, priority] = value;
    if (!isWebObjectKind(kind) || !validCatalogKeyPart(namespace) || !validCatalogKeyPart(code)) return null;
    const position: Position = priority === 0 ? [kind, namespace, code, priority] : [kind, namespace, code];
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
  const { kind = "all", q = "", view, region } = query;
  if (typeof q !== "string" || q.length > 200 || /[\u0000-\u001f]/.test(q)) return null;
  if (kind !== "all" && kind !== "system" && kind !== "products") return null;
  if (view !== undefined && view !== "current") return null;
  if (region !== undefined && (typeof region !== "string" || !catalogProvinces.includes(region))) return null;
  const page = parseEntityPage(query);
  return page && { fields, kind, keyword: q.trim().normalize("NFKC"), current: view === "current" || !!region, region: region ?? null, ...page };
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
  system_id: string;
  specification: string | null;
  original_specification: string | null;
  governed_specification: string | null;
  insurance_classification: WebInsuranceClassification | null;
  historical_insurance: string[];
  observed_insurance: string[];
  streamed: boolean;
  matched_old_registrations?: string[];
  matched_old_insurance?: string[];
  alias_id: string | null;
  udi: WebNmpaRecord | null;
  priority: number;
  category: string | null;
  enterprise: string | null;
  enterprise_role: string | null;
  registrant: string | null;
  certificate_name: string | null;
  certificate_number: string | null;
  identity_evidence: WorkbookEvidence | null;
  certificate_evidence: WorkbookEvidence | null;
  reviewed: (
    | { kind: "registration"; business: Omit<DossierCertificate, "source">; source: WebSource | null }
    | { kind: "enterprise"; business: Pick<WebEnterpriseRecord, "name" | "role">; source: WebSource | null }
  )[];
}
const publishedHistoricalInsurance = `ARRAY(
  SELECT DISTINCT identifier->>'value'
  FROM jsonb_array_elements(object.snapshot->'identifiers') identifier
  WHERE identifier->>'scheme' = 'nhsa_27' AND identifier->>'via_component' IS NULL
    AND identifier->>'value' ~ '^C[A-Z0-9]{26}$'
    AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(identifier->'evidence') reference
      WHERE reference->>'url' = '${historicalInsuranceSource}' AND reference->>'sheet_name' = '规格型号表'
    )
  ORDER BY 1
)`;
const objectSources = [
  ["system", "catalog_system_v1"], ["component", "catalog_component_v1"], ["product_spec", "catalog_specification_v1"]
] as const;
function reviewedIdentity(kind: string, namespace: string, value: string) {
  return `COALESCE((
    SELECT jsonb_agg(jsonb_build_object('kind',d.kind,'business',d.business,'source',d.source) ORDER BY d.kind,d.business->>'number',d.id)
    FROM orth_catalog.dossier_v1 d
    WHERE (d.object_kind,d.namespace,d.value) = (${kind},${namespace},${value})
      AND d.kind IN ('registration','enterprise')
  ), '[]'::jsonb)`;
}

const objectProjection = (kind: WebObjectKind, from: string) => {
  const product = kind === "product_spec";
  const original = "object.snapshot->>'specification'";
  const governed = product ? "options.specification" : "NULL::text";
  const classification = product ? "options.classification" : "NULL::jsonb";
  return `
  SELECT '${kind}'::text AS kind, object.namespace, object.value, object.snapshot,
    'hc_' || md5(jsonb_build_array('${kind}', object.namespace, object.value)::text) AS system_id,
    NULLIF(concat_ws(' ', object.snapshot->>'model', COALESCE(${governed}, ${original})), '') AS specification,
    NULLIF(concat_ws(' ', object.snapshot->>'model', ${original}), '') AS original_specification,
    ${governed} AS governed_specification, ${classification} AS insurance_classification,
    ${kind === "product_spec" ? publishedHistoricalInsurance : "ARRAY[]::text[]"} AS historical_insurance,
    ARRAY[]::text[] AS observed_insurance,
    false AS streamed,
    ${kind === "product_spec" ? "association.business" : "NULL::jsonb"} AS udi,
    ${kind === "product_spec" ? "association.udi_id" : "NULL::text"} AS alias_id,
    COALESCE(object.snapshot->>'category', fields.category, ${classification}->>'path') AS category,
    COALESCE(object.snapshot->>'applicant', fields.enterprise) AS enterprise,
    CASE WHEN object.snapshot->>'applicant' IS NOT NULL THEN '申报企业' ELSE fields.enterprise_role END AS enterprise_role,
    ${kind === "component" ? "company.registrant" : "CASE WHEN fields.enterprise_role = '医疗器械注册人' THEN fields.enterprise END"} AS registrant,
    fields.certificate_name, fields.certificate_number, fields.identity_evidence, fields.certificate_evidence,
    ${reviewedIdentity(`'${kind}'`, "object.namespace", "object.value")} AS reviewed
  FROM orth_catalog.${from} AS object
  LEFT JOIN orth_catalog.catalog_web_identity_v1 AS fields
    ON (fields.kind, fields.namespace, fields.value) = ('${kind}', object.namespace, object.value)
  ${product ? `LEFT JOIN orth_catalog.code_association_v1 AS association
    ON (association.namespace, association.value) = (object.namespace, object.value)
  LEFT JOIN orth_catalog.catalog_field_v1 AS options
    ON (options.namespace, options.value) = (object.namespace, object.value)` : ""}
  ${kind === "component" ? `LEFT JOIN orth_catalog.catalog_web_registrant_v1 AS company
    ON (company.namespace, company.value) = (object.namespace, object.value)` : ""}
`;
};

const udiProjection = (from = "(SELECT * FROM orth_catalog.udi_effective_v1 WHERE NOT streamed)") => `
  SELECT 'udi'::text AS kind, 'nmpa'::text AS namespace, system_id AS value,
    jsonb_build_object('name', business->>'product_name', 'status', jsonb_build_object('kind','unknown')) AS snapshot,
    system_id, business->>'model_specification' AS specification, business->>'model_specification' AS original_specification,
    NULL::text AS governed_specification, NULL::jsonb AS insurance_classification, ARRAY[]::text[] AS historical_insurance,
    CASE WHEN u.streamed THEN ARRAY(SELECT DISTINCT link.code FROM orth_catalog.identifier_stream_link_v1 link
      WHERE link.di = u.di AND link.system_id = u.system_id ORDER BY link.code) ELSE ARRAY[]::text[] END AS observed_insurance,
    u.streamed, business AS udi, u.alias_id,
    NULL::text AS category, business->>'registrant' AS enterprise, '医疗器械注册人' AS enterprise_role,
    business->>'registrant' AS registrant, NULL::text AS certificate_name, business->>'registration' AS certificate_number,
    NULL::jsonb AS identity_evidence, NULL::jsonb AS certificate_evidence,
    ${reviewedIdentity("'udi'", "'nmpa'", "u.system_id")} AS reviewed
  FROM ${from} u
  WHERE u.streamed OR NOT EXISTS (SELECT 1 FROM orth_catalog.code_association_v1 a WHERE a.udi_id=u.system_id)
`;
const objects = [...objectSources.map(([kind, view]) => objectProjection(kind, view)), udiProjection()].join(" UNION ALL ");
const insuranceCode = /^C[0-9]{26}$/;
const udiRecordId = /^udi_[a-f0-9]{32}$/;
const archiveStream = (filter: string) =>
  udiProjection(`(SELECT * FROM orth_catalog.udi_effective_v1 WHERE streamed AND (${filter}))`);
const streamId = (p: string) => `(system_id = ${p} OR alias_id = ${p})`;
const streamDi = (p: string) => `(di = ${p} OR (cardinality(package_dis)>0 AND package_dis @> ARRAY[${p}]))`;
const streamInsurance = (p: string) => `di IN (
  SELECT link.di FROM orth_catalog.identifier_stream_link_v1 link WHERE link.code = ${p}
)`;
const missingNationalPrice: WebNationalPrices = { kind: "unverified", candidates: [] };
const missingPrices = { national_price: missingNationalPrice, ...emptyRegionalPrices };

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

function authorityOf(row: ObjectRow): WebAuthorityRecords {
  const authority = officialArchiveRecords(specificationOf(row));
  if (row.udi) authority.nmpa.push(row.udi);
  return authority;
}

function publicIdentifiers(row: ObjectRow, authority: WebAuthorityRecords): WebPublicIdentifiers {
  const registration = [...new Set([
    ...directRegistrations(row.snapshot).map(id => id.value), ...(row.udi?.registrations ?? []),
    ...row.reviewed.flatMap(entry => entry.kind === "registration" ? [entry.business.number] : [])
  ])];
  return {
    insurance: [...new Set([...authority.nhsa.map(record => record.code), ...row.observed_insurance])],
    historical_insurance: row.historical_insurance.filter(code => !authority.nhsa.some(record => record.code === code)),
    udi_di: authority.nmpa.map(record => record.di),
    registration
  };
}

function catalogName(row: ObjectRow) {
  const { name } = row.snapshot;
  const suffix = row.kind === "product_spec" && row.original_specification ? " " + row.original_specification : null;
  return suffix && name.endsWith(suffix) && name.length > suffix.length ? name.slice(0, -suffix.length) : name;
}

function webRow(row: ObjectRow, prices: typeof missingPrices,
  authority = authorityOf(row), enterpriseFilter?: string): WebCatalogRow {
  const { kind, namespace, value, category, enterprise, enterprise_role } = row;
  const available = enterpriseFilter || !enterprise ? enterpriseRecords(row, authority) : [];
  const matching = enterpriseFilter ? available
    .filter(record => record.name.normalize("NFKC").toLowerCase().includes(enterpriseFilter.toLowerCase())) : [];
  const uniqueName = new Set(available.map(record => record.name)).size === 1 ? available[0].name : null;
  const shown = matching.find(record => record.name === enterprise && record.role === enterprise_role) ?? matching[0]
    ?? (!enterprise && available.length === 1 ? available[0] : undefined);
  return {
    kind, key: { namespace, value }, system_id: row.system_id, name: catalogName(row),
    specification: row.specification, manufacturer_reference: row.udi?.manufacturer_reference ?? null, category,
    enterprise: shown?.name ?? enterprise ?? uniqueName, enterprise_role: shown?.role ?? enterprise_role,
    certificate_name: certificateNames(row), ...publicIdentifiers(row, authority), ...prices
  };
}

const directRegistration = `
  identifier->>'scheme' = 'registration_number'
  AND identifier->>'via_component' IS NULL
  AND jsonb_array_length(COALESCE(identifier->'evidence', '[]')) > 0
`;

const reviewedCertificates = `SELECT item->'business' AS certificate FROM jsonb_array_elements(object.reviewed) item
    WHERE item->>'kind' = 'registration'`;
const sourceCertificateName = `CASE WHEN NOT EXISTS (SELECT 1 FROM (${reviewedCertificates}) proofs
  WHERE certificate->>'number' = object.certificate_number) THEN object.certificate_name END`;
const reviewedNames = `SELECT item->'business'->>'name' AS name FROM jsonb_array_elements(object.reviewed) item
    WHERE item->>'kind' = 'enterprise'
    UNION ALL SELECT certificate->>'registrant' FROM (${reviewedCertificates}) proofs WHERE certificate->>'status' = 'current'`;
const registrationMatches = (value: string) => `((object.udi->'registrations') ? (${value}) OR EXISTS (
  SELECT 1 FROM jsonb_array_elements(object.snapshot->'identifiers') AS identifier
  WHERE ${directRegistration} AND identifier->>'value' = ${value}
) OR EXISTS (SELECT 1 FROM (${reviewedCertificates}) proofs WHERE certificate->>'number' = ${value}))`;
const insuranceMatches = (identity: string) => `object.kind = 'product_spec'
  AND (object.namespace, object.value, object.snapshot->>'model', object.snapshot->>'specification') =
      (${identity}->>'namespace', ${identity}->>'value', ${identity}->>'model', ${identity}->>'specification')
  AND ${registrationMatches(identity + "->>'registration'")}
`;
const matchesOfficialCompany = (parameter: string) => `EXISTS (
  SELECT 1 FROM jsonb_array_elements(${parameter}::jsonb) AS binding
  WHERE ${insuranceMatches("binding")}
)`;
const positionOf = ({ kind, namespace, value, priority }: ObjectRow): Position =>
  priority === 0 ? [kind, namespace, value, priority] : [kind, namespace, value];

async function objectPage(db: Db, conditions: string, parameters: unknown[], { boundary, backwards }: WebPage,
  search?: { join: string; priority: string; select?: string }, size = pageSize, streamedObjects?: string) {
  const rank = (kind: string) => `CASE ${kind} WHEN 'system' THEN 0 WHEN 'component' THEN 1 WHEN 'product_spec' THEN 2 ELSE 3 END`;
  const order = backwards ? "DESC" : "ASC";
  const comparator = backwards ? "<" : ">";
  const [kind, namespace, value] = [1, 2, 3].map(offset => "$" + (parameters.length + offset) + "::text");
  const priority = "$" + (parameters.length + 4) + "::integer";
  const limit = "$" + (parameters.length + 5);
  const { rows } = await db.query<ObjectRow>(`
    WITH objects AS NOT MATERIALIZED (${objects}${streamedObjects ? " UNION ALL " + streamedObjects : ""}), eligible AS (
      SELECT object.*, ${search?.priority ?? "1"} AS priority ${search?.select ?? ""}
      FROM objects AS object ${search?.join ?? ""}
      WHERE ${conditions}
    )
    SELECT object.* FROM eligible AS object
    WHERE (${kind} IS NULL OR (object.priority, ${rank("object.kind")}, object.namespace COLLATE "C", object.value COLLATE "C")
      ${comparator} (${priority}, ${rank(kind)}, ${namespace}, ${value}))
    ORDER BY object.priority ${order}, ${rank("object.kind")} ${order},
      object.namespace COLLATE "C" ${order}, object.value COLLATE "C" ${order}
    LIMIT ${limit}
  `, [...parameters, ...(boundary?.slice(0, 3) ?? [null, null, null]), boundary?.[3] ?? 1, size + 1]);
  const hasMore = rows.length > size;
  const selected = rows.slice(0, size);
  if (backwards) selected.reverse();
  const first = selected.at(0);
  const last = selected.at(-1);
  return {
    rows: selected,
    previous: first && (backwards ? hasMore : !!boundary) ? cursorFor(positionOf(first)) : null,
    next: last && (backwards ? !!boundary : hasMore) ? cursorFor(positionOf(last)) : null
  };
}

const normalized = (sql: string) => `lower(normalize(${sql}, NFKC))`;
const includes = (sql: string, value: string) => `strpos(${normalized(sql)}, ${normalized(value)}) > 0`;
const registrationValues = (day: string | undefined) => `ARRAY(
  SELECT identifier->>'value' FROM jsonb_array_elements(object.snapshot->'identifiers') identifier WHERE ${directRegistration}
    ${day ? `AND identifier->>'id' <> 'former-cert'
      AND (identifier#>>'{certificate,valid_to}' IS NULL OR identifier#>>'{certificate,valid_to}' >= ${day})
      AND (identifier#>>'{certificate,valid_from}' IS NULL OR identifier#>>'{certificate,valid_from}' <= ${day})
      AND NOT EXISTS (SELECT 1 FROM (${reviewedCertificates}) proof WHERE certificate->>'number' = identifier->>'value'
        AND (certificate->>'status' = 'historical' OR certificate->>'valid_to' < ${day} OR certificate->>'valid_from' > ${day}))` : ""}
  UNION ALL SELECT jsonb_array_elements_text(object.udi->'registrations')
  UNION ALL SELECT certificate->>'number' FROM (${reviewedCertificates}) proofs
    ${day ? `WHERE certificate->>'status' = 'current'
      AND certificate->>'valid_from' <= ${day} AND certificate->>'valid_to' >= ${day}` : ""}
)`;
const historicalRegistrations = (day: string) => `ARRAY(
  SELECT old.number FROM (
    SELECT identifier->>'value' AS number
    FROM jsonb_array_elements(object.snapshot->'identifiers') identifier
    WHERE identifier->>'scheme' = 'registration_number' AND identifier->>'id' = 'former-cert'
      AND (identifier->>'via_component' IS NULL OR (object.kind = 'product_spec'
        AND identifier->>'via_component' = 'procurement-component' AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(object.snapshot->'identifiers') link
          WHERE link->>'id' = 'procurement-component' AND link->>'scheme' = 'platform_component_code'
            AND (link->>'namespace', link->>'value') =
                (object.snapshot#>>'{component,namespace}', object.snapshot#>>'{component,value}'))))
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(identifier->'evidence') proof
        WHERE proof->>'url' LIKE 'https://%' AND coalesce(proof->>'sheet_name', '') <> '' AND proof ? 'row_number')
    UNION
    SELECT item#>>'{business,number}' FROM jsonb_array_elements(object.reviewed) item
    WHERE item->>'kind' = 'registration' AND (item#>>'{business,status}' = 'historical' OR item#>>'{business,valid_to}' < ${day})
      AND item#>>'{source,url}' LIKE 'https://%' AND item#>>'{source,location}' <> ''
  ) old
  WHERE NOT old.number = ANY(current_codes.registration)
    AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(object.snapshot->'identifiers') identifier
      WHERE identifier->>'id' = 'current-cert' AND ${directRegistration} AND identifier->>'value' = ANY(current_codes.registration)
      UNION ALL
      SELECT 1 FROM (${reviewedCertificates}) proof
      WHERE certificate->>'status' = 'current' AND certificate->>'number' = ANY(current_codes.registration)
    )
  ORDER BY old.number
)`;
const diValues = `ARRAY(
  SELECT object.udi->>'di' WHERE object.udi IS NOT NULL
  UNION ALL SELECT pack->>'di' FROM jsonb_array_elements(object.udi->'packages') pack
)`;
const searchJoin = (day: string | undefined, findFormerRegistrations: boolean) => `
  LEFT JOIN LATERAL (
    SELECT binding->>'code' AS code, binding->>'company' AS company FROM jsonb_array_elements($1::jsonb) binding WHERE ${insuranceMatches("binding")}
  ) insurance ON true
  CROSS JOIN LATERAL (
    SELECT ${registrationValues(day)} AS registration, ${diValues} AS di
  ) current_codes
  CROSS JOIN LATERAL (
    SELECT current_codes.*,
      ${day && findFormerRegistrations ? historicalRegistrations(day) : "ARRAY[]::text[]"} AS historical_registration,
      ${day ? "CASE WHEN insurance.code IS NOT NULL THEN array_remove(object.historical_insurance, insurance.code) ELSE ARRAY[]::text[] END"
        : "object.historical_insurance"} AS historical_insurance
  ) codes
  CROSS JOIN LATERAL (
    SELECT ARRAY[object.system_id, object.alias_id, insurance.code, object.specification, object.original_specification, object.udi->>'manufacturer_reference',
      CASE WHEN object.kind = 'system' THEN object.value END,
      object.udi->>'nmpa_classification_code', object.udi->>'registrant_credit_code',
      object.snapshot->>'name', object.udi->>'product_name', object.udi->>'model_specification', object.udi->>'trade_name', object.category, object.insurance_classification->>'aggregate_code', object.insurance_classification->>'generic_name',
      ${sourceCertificateName},
      object.enterprise, object.registrant, insurance.company]
      || codes.registration || codes.di || object.observed_insurance ${day ? "" : "|| codes.historical_insurance"}
      || ARRAY(SELECT certificate->>'product_name' FROM (${reviewedCertificates}) proofs)
      || ARRAY(${reviewedNames}) AS fields
  ) keywords
`;

export async function searchWebCatalog(db: Db, filters: WebFilters, date: string | null = null, guestPageSize?: number): Promise<WebCatalogSearch> {
  const { fields, kind, keyword } = filters;
  const applicability = date ? await loadCatalogApplicability(db, date, filters.region) : null;
  const parameters: unknown[] = [JSON.stringify(officialInsuranceBindings), kind, keyword, keyword.split(/\s+/u).filter(Boolean)];
  const fieldSql: Record<keyof WebSearchFields, (parameter: string) => string> = {
    system_id: p => `(object.system_id = ${p} OR object.alias_id = ${p})`,
    insurance: p => `(insurance.code = ${p} OR ${p} = ANY(codes.historical_insurance) OR ${p} = ANY(object.observed_insurance))`,
    di: p => `${p} = ANY(codes.di)`,
    specification: p => `NOT EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(${normalized(p)}, '[[:space:]]+')) term
      WHERE COALESCE(strpos(${normalized("object.specification")}, term), 0) = 0
        AND COALESCE(strpos(${normalized("object.original_specification")}, term), 0) = 0)`,
    manufacturer: p => includes("object.udi->>'manufacturer_reference'", p),
    name: p => includes("object.snapshot->>'name'", p),
    category: p => `(object.category = ${p} OR object.insurance_classification->>'path' = ${p})`,
    registration: p => `(${p} = ANY(codes.registration) OR ${p} = ANY(codes.historical_registration))`,
    certificate: p => `(${includes(sourceCertificateName, p)} OR EXISTS (
      SELECT 1 FROM (${reviewedCertificates}) proofs WHERE ${includes("certificate->>'product_name'", p)}))`,
    enterprise: p => `(${includes("object.enterprise", p)} OR ${includes("object.registrant", p)}
      OR ${includes("insurance.company", p)} OR EXISTS (
        SELECT 1 FROM (${reviewedNames}) proof WHERE ${includes("proof.name", p)}))`
  };
  const constraints = [`($2::text = 'all' OR CASE WHEN $2 = 'system' THEN object.kind = 'system' ELSE object.kind <> 'system' END)`,
    `NOT EXISTS (SELECT 1 FROM unnest($4::text[]) term
      WHERE NOT EXISTS (SELECT 1 FROM unnest(keywords.fields) field WHERE strpos(${normalized("field")}, lower(term)) > 0)
        AND NOT EXISTS (SELECT 1 FROM unnest(codes.historical_insurance || codes.historical_registration) old
          WHERE ${normalized("old")} = lower(term)))`];
  let dayParam: string | undefined;
  if (applicability) {
    const { rounds, listed } = await catalogExecutionScope(db, applicability);
    const roundParam = "$" + parameters.push(rounds) + "::text[]";
    const listedParam = "$" + parameters.push(JSON.stringify(listed));
    dayParam = "$" + parameters.push(applicability.date) + "::text";
    constraints.push(`(${filters.region ? "" : "object.streamed OR "}(object.kind <> 'udi' AND object.snapshot#>>'{status,kind}' <> 'revoked' AND (
      (object.snapshot#>>'{status,kind}' = 'awarded' AND (object.snapshot#>>'{scope,round_id}' = ANY(${roundParam}) OR EXISTS (
        SELECT 1 FROM jsonb_to_recordset(${listedParam}) AS listed(round_id text, kind text, namespace text, value text)
        WHERE listed.round_id = object.snapshot#>>'{scope,round_id}' AND (
          (listed.kind, listed.namespace, listed.value) = (object.kind, object.namespace, object.value)
          OR (object.kind = 'product_spec' AND listed.kind = 'component' AND (listed.namespace, listed.value) =
            (object.snapshot#>>'{component,namespace}', object.snapshot#>>'{component,value}')))
      )))
      OR (object.kind = 'product_spec' AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(object.reviewed) entry
        WHERE entry->>'kind' = 'registration' AND entry#>>'{business,status}' = 'current'
          AND entry#>>'{source,url}' LIKE 'https://%' AND entry#>>'{source,location}' <> ''
          AND entry#>>'{business,valid_from}' <= ${dayParam} AND entry#>>'{business,valid_to}' >= ${dayParam}
      ))
    )))`);
  }
  const fieldParameters = new Map<string, string>();
  for (const key of webFilterNames) {
    const value = fields[key];
    if (!value) continue;
    const parameter = "$" + parameters.push(value) + "::text";
    fieldParameters.set(key, parameter);
    constraints.push(fieldSql[key](parameter));
  }
  if (fields.registration && fields.certificate) {
    const number = fieldParameters.get("registration")!;
    const name = fieldParameters.get("certificate")!;
    constraints.push(`((object.certificate_number = ${number} AND ${includes("object.certificate_name", name)}
      AND NOT EXISTS (SELECT 1 FROM (${reviewedCertificates}) proofs WHERE certificate->>'number' = ${number}))
      OR EXISTS (SELECT 1 FROM (${reviewedCertificates}) proofs
        WHERE certificate->>'number' = ${number} AND ${includes("certificate->>'product_name'", name)})
      OR (${number} = ANY(codes.historical_registration) AND (${includes(sourceCertificateName, name)} OR EXISTS (
        SELECT 1 FROM (${reviewedCertificates}) proofs WHERE certificate->>'number' = ANY(codes.registration)
          AND ${includes("certificate->>'product_name'", name)}))))`);
  }
  const exactTerm = `$3::text <> '' AND EXISTS (
    SELECT 1 FROM unnest(keywords.fields || codes.historical_insurance || codes.historical_registration) field WHERE ${normalized("field")} = ${normalized("$3")}
  )`;
  const fuzzyFields = {
    specification: ["object.specification", "object.original_specification"], manufacturer: ["object.udi->>'manufacturer_reference'"],
    name: ["object.snapshot->>'name'"], certificate: [sourceCertificateName],
    enterprise: ["object.enterprise", "object.registrant", "insurance.company"]
  };
  const exactFields = Object.entries(fuzzyFields).flatMap(([field, columns]) => {
    const parameter = fieldParameters.get(field);
    return parameter ? columns.map(column => `${normalized(column)} = ${normalized(parameter)}`) : [];
  });
  const exactReviewedCertificate = fieldParameters.get("certificate");
  if (exactReviewedCertificate) exactFields.push(`EXISTS (SELECT 1 FROM (${reviewedCertificates}) proofs
    WHERE ${normalized("certificate->>'product_name'")} = ${normalized(exactReviewedCertificate)})`);
  const exactReviewedEnterprise = fieldParameters.get("enterprise");
  if (exactReviewedEnterprise) exactFields.push(`EXISTS (SELECT 1 FROM (${reviewedNames}) proof
    WHERE ${normalized("proof.name")} = ${normalized(exactReviewedEnterprise)})`);
  const priority = `CASE WHEN ${exactTerm} THEN 0 WHEN $3::text <> '' THEN 1
    WHEN (${exactFields.join(" OR ") || "false"}) THEN 0 ELSE 1 END`;
  const id = fieldParameters.get("system_id");
  const di = fieldParameters.get("di");
  const insurance = fieldParameters.get("insurance");
  const pointQuery = id && udiRecordId.test(fields.system_id!) ? streamId(id)
    : di && udiArchiveIdentifier.test(fields.di!) ? streamDi(di)
    : insurance && insuranceCode.test(fields.insurance!) ? streamInsurance(insurance)
    : udiRecordId.test(keyword) ? streamId("$3")
    : insuranceCode.test(keyword) ? streamInsurance("$3::text")
    : udiArchiveIdentifier.test(keyword) ? streamDi("$3::text") : null;
  const { rows: selected, previous, next } = await objectPage(db, constraints.join(" AND "), parameters, filters,
    { join: searchJoin(dayParam, !!(keyword || fields.registration)), priority, select: dayParam
      ? ", codes.historical_registration AS matched_old_registrations, codes.historical_insurance AS matched_old_insurance" : undefined },
    guestPageSize, kind !== "system" && pointQuery ? archiveStream(pointQuery) : undefined);
  const legacy = selected.filter(row => row.kind !== "udi");
  const awards = await catalogAwards(db, [...new Set(legacy.map(row => row.snapshot.scope.round_id))]);
  const prices = await catalogPrices(db, legacy, awards, applicability);
  const pricesById = new Map(legacy.map((row, index) => [row.system_id, prices[index]]));
  const exactCode = fields.insurance ?? keyword;
  const insuranceArchive = kind !== "system" && insuranceCode.test(exactCode) && (await db.query(`
    SELECT 1 FROM orth_catalog.nhsa_observation_v1 WHERE code = $1
    UNION ALL
    SELECT 1 FROM orth_catalog.udi_effective_nhsa($1)
    LIMIT 1
  `, [exactCode])).rowCount;
  return {
    items: selected.map(row => {
      const result = webRow(row, pricesById.get(row.system_id) ?? missingPrices, undefined, fields.enterprise);
      const matches = historicalMatches(row, fields, keyword);
      return matches.length ? { ...result, historical_matches: matches } : result;
    }),
    ...(insuranceArchive && { insurance_archive_code: exactCode }),
    categories: await catalogSearchCategories(db, kind),
    previous: guestPageSize === undefined ? previous : null,
    next: guestPageSize === undefined ? next : null,
    ...(guestPageSize !== undefined && next && { guest_limited: true as const }),
    ...(applicability && { as_of: applicability.date, region: applicability.region })
  };
}

export async function catalogSearchCategories(db: Db, kind: WebFilters["kind"]) {
  const { rows: categories } = await db.query<{ category: string }>(`
    SELECT DISTINCT category FROM (
      SELECT snapshot->>'category' AS category FROM orth_catalog.catalog_system_v1
        WHERE $1::text IS DISTINCT FROM 'products'
      UNION ALL SELECT category FROM orth_catalog.catalog_web_identity_v1
        WHERE $1::text IS DISTINCT FROM 'system'
      UNION ALL SELECT classification->>'path' FROM orth_catalog.catalog_field_v1
        WHERE $1::text IS DISTINCT FROM 'system'
    ) AS published WHERE category IS NOT NULL AND category <> '' ORDER BY category
  `, [kind]);
  return categories.map(({ category }) => category);
}

function historicalMatches(row: ObjectRow, fields: WebSearchFields, keyword: string): WebHistoricalMatch[] {
  const terms = new Set(keyword.toLowerCase().split(/\s+/u));
  const matches: WebHistoricalMatch[] = [];
  for (const [kind, values] of [["insurance", row.matched_old_insurance], ["registration", row.matched_old_registrations]] as const) {
    for (const value of values ?? []) {
      if (fields[kind] !== value && !terms.has(value.normalize("NFKC").toLowerCase())) continue;
      const match = historicalMatch(row, kind, value);
      if (match) matches.push(match);
    }
  }
  return matches;
}

function historicalMatch(row: ObjectRow, kind: WebHistoricalMatch["kind"], value: string): WebHistoricalMatch | null {
  const reviewed = kind === "registration" ? row.reviewed.find(entry =>
    entry.kind === "registration" && entry.business.number === value && entry.source) : undefined;
  const id = "identifiers" in row.snapshot ? row.snapshot.identifiers.find(identifier => identifier.value === value &&
    identifier.scheme === (kind === "registration" ? "registration_number" : "nhsa_27")) : undefined;
  const evidence = id?.evidence.find(reference => "sheet_name" in reference && reference.url.startsWith("https://") &&
    (kind === "registration" || reference.url === historicalInsuranceSource));
  const source = reviewed?.source ?? (evidence ? sourceOf(evidence) : null);
  return source ? { kind, value, source } : null;
}

function archiveCertificates(row: ObjectRow): DossierCertificate[] {
  return publicIdentifiers(row, authorityOf(row)).registration.map(number => {
    const approved = row.reviewed.find(record => record.kind === "registration" && record.business.number === number);
    if (approved?.kind === "registration") return { ...approved.business, source: approved.source };
    const observed = directRegistrations(row.snapshot).find(identifier => identifier.value === number);
    const identifier = observed?.scheme === "registration_number" ? observed : undefined;
    const identity = row.certificate_number === number;
    const udi = row.udi?.registrations.includes(number) ? row.udi : null;
    const evidence = (identity ? row.certificate_evidence ?? row.identity_evidence : null) ?? identifier?.evidence[0];
    return {
      number,
      product_name: identity ? row.certificate_name : null,
      registrant: (identity ? row.registrant : null) ?? udi?.registrant ?? null,
      version: null,
      status: identifier?.id === "former-cert" ? "historical" : identifier?.id === "current-cert" ? "current" : "unverified",
      valid_from: identifier?.certificate?.valid_from ?? null,
      valid_to: identifier?.certificate?.valid_to ?? null,
      source: evidence ? sourceOf(evidence) : udi?.source ?? null
    };
  });
}

function certificateNames(row: ObjectRow) {
  const names = archiveCertificates(row).flatMap(({ product_name }) => product_name ? [product_name] : []);
  return [...new Set(names)].join(" · ") || null;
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
  for (const record of row.reviewed) {
    if (record.kind === "enterprise") add(record.business.name, record.business.role, record.source);
    if (record.kind === "registration" && record.business.status === "current") {
      add(record.business.registrant, "医疗器械注册人", record.source);
    }
  }
  return records.map(record => {
    if (record.role !== "医疗器械注册人") return record;
    const codes = [...new Set(authority.nmpa.flatMap(entry =>
      entry.registrant === record.name && entry.registrant_credit_code ? [entry.registrant_credit_code] : []))];
    return codes.length === 1 ? { ...record, credit_code: codes[0] } : record;
  });
}

async function exactObject(db: Db, kind: WebObjectKind, namespace: string, value: string, allowAlias = false, date?: string) {
  const view = objectSources.find(([sourceKind]) => sourceKind === kind)?.[1];
  if (!view && kind !== "udi") return null;
  const isUdi = kind === "udi" && namespace === "nmpa";
  const source = view ? objectProjection(kind, view) : isUdi
    ? [udiProjection(), archiveStream(streamId("$2")), objectProjection("product_spec", "catalog_specification_v1")].join(" UNION ALL ")
    : udiProjection();
  const { rows: [object] } = await db.query<ObjectRow>(`
    SELECT object.* ${date ? `, ${historicalRegistrations("$4::text")} AS matched_old_registrations` : ""}
    FROM (${source}) AS object
    ${date ? `CROSS JOIN LATERAL (SELECT ${registrationValues("$4::text")} AS registration) AS current_codes` : ""}
    WHERE (kind, namespace, value) = ($3, $1, $2) ${isUdi && allowAlias ? "OR alias_id = $2" : ""}
    ORDER BY (kind = $3) DESC, (value = $2) DESC
    LIMIT 1
  `, date ? [namespace, value, kind, date] : [namespace, value, kind]);
  return object ?? null;
}

export async function webCatalogPriceHistory(db: Db, kind: WebObjectKind, namespace: string, value: string, date: string) {
  const object = await exactObject(db, kind, namespace, value, true);
  if (!object) return null;
  if (object.kind === "udi") return { as_of: date, records: [] };
  const applicability = await loadCatalogApplicability(db, date, null);
  const awards = await catalogAwards(db, [object.snapshot.scope.round_id]);
  const [prices] = await catalogPrices(db, [object], awards, applicability);
  return catalogPriceHistory(db, object, awards, applicability, "current_prices" in prices ? prices.current_prices : undefined);
}

async function relatedComponents(db: Db, row: ObjectRow): Promise<WebCatalogArchive["related_components"]> {
  if (row.kind === "component" || row.kind === "udi") return [];
  const snapshot = row.snapshot;
  const via = "component" in snapshot ? snapshot.identifiers.flatMap(id =>
    id.scheme === "registration_number" && id.via_component ? [id.value] : []) : [];
  const references = "members" in snapshot ? snapshot.members.map(member => member.component) :
    "component" in snapshot && snapshot.component ? [snapshot.component] : [];
  if (!references.length) return [];
  const { rows } = await db.query<{ namespace: string; value: string; name: string; numbers: string[] }>(`
    SELECT source.namespace,source.value,source.snapshot->>'name' AS name,ARRAY(
      SELECT identifier->>'value' FROM jsonb_array_elements(source.snapshot->'identifiers') AS identifier
      WHERE ${directRegistration}
      UNION SELECT d.business->>'number' FROM orth_catalog.dossier_v1 d
      WHERE (d.object_kind,d.namespace,d.value,d.kind) = ('component',source.namespace,source.value,'registration')
    ) AS numbers
    FROM orth_catalog.catalog_component_v1 source
    WHERE EXISTS (SELECT 1 FROM jsonb_to_recordset($1) AS key(namespace text,value text)
      WHERE (key.namespace,key.value) = (source.namespace,source.value))
    ORDER BY source.namespace,source.value
  `, [JSON.stringify(references)]);
  const own = publicIdentifiers(row, authorityOf(row)).registration;
  return rows.map(({ namespace, value, name, numbers }) => ({
    object: { kind: "component", key: { namespace, value } }, name,
    certificates: numbers.filter(number => !own.includes(number) && (row.kind === "system" || via.includes(number)))
  }));
}

async function relatedSpecifications(db: Db, row: ObjectRow): Promise<WebCatalogArchive["related_specifications"]> {
  if (row.kind !== "component") return [];
  const { rows } = await db.query<{ namespace: string; value: string; name: string }>(`
    SELECT namespace,value,snapshot->>'name' AS name FROM orth_catalog.catalog_specification_v1
    WHERE (snapshot#>>'{component,namespace}',snapshot#>>'{component,value}') = ($1,$2)
    ORDER BY snapshot->>'model',snapshot->>'specification',namespace,value LIMIT 20
  `, [row.namespace, row.value]);
  return rows.map(({ namespace, value, name }) => ({ kind: "product_spec", key: { namespace, value }, name }));
}

export async function webCatalogArchive(db: Db, kind: WebObjectKind, namespace: string, value: string, currentDate?: string):
  Promise<WebCatalogArchive | null> {
  const object = await exactObject(db, kind, namespace, value, true, currentDate);
  if (!object) return null;
  const { snapshot } = object;
  const [price] = object.kind === "udi" ? [currentDate
    ? { ...missingPrices, current_prices: { kind: "none" as const, national: [], regional: [] } }
    : missingPrices]
    : await catalogPrices(db, [object], await catalogAwards(db, [snapshot.scope.round_id]),
      currentDate ? await loadCatalogApplicability(db, currentDate, null) : null);
  const specification = specificationOf(object);
  const authority = authorityOf(object);
  if (object.observed_insurance.length && object.udi) {
    const { rows } = await db.query<{ business: WebNhsaRecord }>(`
      SELECT DISTINCT ON (code) business FROM orth_catalog.identifier_stream_link_v1
      WHERE di = $1 AND system_id = $2
      ORDER BY code, reviewed_at DESC, batch_id, ordinal LIMIT 20
    `, [object.udi.di, object.system_id]);
    authority.nhsa.push(...rows.map(row => row.business));
  }
  const enterprises = enterpriseRecords(object, authority);
  const { rows: materials } = await db.query<ProductMaterial>(`
    SELECT id, kind, business->>'name' AS name, business->>'version' AS version,
      business->>'certificate_number' AS certificate_number, business->>'certificate_version' AS certificate_version
    FROM orth_catalog.dossier_v1 WHERE (object_kind,namespace,value) = ($1,$2,$3)
      AND kind IN ('instructions','manual','certificate-photo')
    ORDER BY kind, business->>'certificate_number'
  `, [object.kind, object.namespace, object.value]);
  const { rows: hospital } = await db.query<{ business: DossierHospital; source: WebSource | null }>(`
    SELECT business,source FROM orth_catalog.dossier_v1 WHERE (object_kind,namespace,value,kind) = ($1,$2,$3,'hospital')
    ORDER BY business->>'date' DESC,business->>'name',id
  `, [object.kind, object.namespace, object.value]);
  const identity = webRow(object, price, authority);
  const priceIds = new Set([
    ...price.national_price.candidates, price.alliance_price, price.latest_provincial_price, price.highest_provincial_price
  ].flatMap(quote => quote ? [quote.price_id] : []));
  const priceRecords = [];
  for (const id of priceIds) {
    const record = await catalogQuoteDetail(db, id, identity.key, false);
    if (!record) continue;
    const range = record.subject_kind;
    priceRecords.push(range === "component" || range === "product_spec" ? { ...record, subject: snapshot.name } : record);
  }
  return {
    object: identity,
    status: snapshot.status.kind,
    model: specification?.model ?? null,
    specification: object.governed_specification ?? specification?.specification ?? object.udi?.model_specification ?? null,
    ...(object.insurance_classification ? { insurance_classification: object.insurance_classification } : {}),
    authority_records: authority,
    historical_insurance_details: identity.historical_insurance.map(code => ({
      code, status: "historical", current_codes: currentDate || object.alias_id ? identity.insurance : []
    })),
    ...(object.matched_old_registrations && { historical_registration_details: object.matched_old_registrations.flatMap(value => {
      const match = historicalMatch(object, "registration", value);
      return match ? [match] : [];
    }) }),
    manufacturer: enterprises.find(record => record.name === identity.enterprise && record.role === identity.enterprise_role) ?? null,
    enterprise_records: enterprises,
    certificates: archiveCertificates(object),
    related_components: await relatedComponents(db, object),
    related_specifications: await relatedSpecifications(db, object),
    price_records: priceRecords,
    hospital_records: hospital.map(({ business, source }) => source ? { ...business, source } : business),
    materials: materials.map(({ certificate_number, certificate_version, ...file }) =>
      certificate_number ? { ...file, certificate_number, certificate_version } : file)
  };
}

async function registrationOverview(db: Db, number: string) {
  const { rows: [summary] } = await db.query<{
    product_name: string | null; registrant: string | null; evidence: WorkbookEvidence | null; public_source: WebSource | null;
  }>(`
    WITH objects AS NOT MATERIALIZED (${objects}), facts AS MATERIALIZED (
      SELECT namespace, value,
        CASE WHEN proof.certificate IS NOT NULL THEN proof.certificate->>'product_name'
             WHEN object.certificate_number = $1 THEN object.certificate_name END AS product_name,
        CASE WHEN proof.certificate IS NOT NULL THEN proof.certificate->>'registrant'
             WHEN object.certificate_number = $1 THEN object.registrant
             WHEN (object.udi->'registrations') ? $1 THEN object.udi->>'registrant' END AS registrant,
        CASE WHEN proof.certificate IS NULL AND object.certificate_number = $1
             THEN COALESCE(certificate_evidence, identity_evidence) END AS evidence,
        CASE WHEN proof.certificate IS NOT NULL THEN NULLIF(proof.source, 'null'::jsonb)
             WHEN (object.udi->'registrations') ? $1 THEN object.udi->'source' END AS public_source
      FROM objects AS object
      LEFT JOIN LATERAL (
        SELECT item->'business' AS certificate, item->'source' AS source FROM jsonb_array_elements(object.reviewed) item
        WHERE item->>'kind' = 'registration' AND item->'business'->>'number' = $1
      ) proof ON true
      WHERE ${registrationMatches("$1")}
    ), consensus AS (
      SELECT CASE WHEN min(product_name) = max(product_name) THEN min(product_name) END AS product_name,
             CASE WHEN min(registrant) = max(registrant) THEN min(registrant) END AS registrant
      FROM facts
    ), verified AS (
      SELECT CASE WHEN facts.product_name = consensus.product_name THEN facts.product_name END AS product_name,
             CASE WHEN facts.registrant = consensus.registrant THEN facts.registrant END AS registrant,
             facts.evidence,facts.public_source,facts.namespace,facts.value
      FROM facts CROSS JOIN consensus
    )
    SELECT product_name, registrant, evidence, public_source FROM verified
    WHERE product_name IS NOT NULL OR registrant IS NOT NULL
    ORDER BY ((product_name IS NOT NULL)::int + (registrant IS NOT NULL)::int) DESC,
      (evidence IS NOT NULL OR public_source IS NOT NULL) DESC, namespace, value
    LIMIT 1
  `, [number]);
  return summary;
}

function entityProduct(row: ObjectRow, enterprise?: string) {
  const specification = specificationOf(row);
  const authority = authorityOf(row);
  return {
    kind: row.kind, key: { namespace: row.namespace, value: row.value }, name: catalogName(row),
    model: specification?.model ?? null,
    specification: row.governed_specification ?? specification?.specification ?? row.udi?.model_specification ?? null,
    ...publicIdentifiers(row, authority),
    enterprise_roles: enterprise ? enterpriseRecords(row, authority)
      .flatMap(record => record.name === enterprise && record.role ? [record.role] : []) : []
  };
}

export async function webEntityArchive(db: Db, kind: WebEntityKind, value: string, page: WebPage,
  target?: WebObjectKey, guestPageSize?: number): Promise<WebEntityArchive | null> {
  if (kind === "registration" && target) {
    const object = await exactObject(db, target.kind, target.key.namespace, target.key.value);
    const certificate = object && archiveCertificates(object).find(record => record.number === value);
    if (!object || !certificate) return null;
    return { kind, number: value, product_name: certificate.product_name, registrant: certificate.registrant,
      source: certificate.source, certificate, items: [entityProduct(object)], previous: null, next: null };
  }
  const insurance = kind === "insurance" ? findOfficialInsuranceCode(value) : null;
  const observations = kind === "insurance" && insuranceCode.test(value)
    ? (await db.query<{ business: WebNhsaRecord }>(`
      SELECT business FROM (
        SELECT 0 AS priority, business, reviewed_at, batch_id, ordinal FROM orth_catalog.nhsa_observation_v1 WHERE code = $1
        UNION ALL
        SELECT 1 AS priority, business, reviewed_at, batch_id, ordinal FROM orth_catalog.udi_effective_nhsa($1)
      ) source_rows
      ORDER BY priority, reviewed_at DESC, batch_id, ordinal LIMIT 20
    `, [value])).rows.map(row => row.business)
    : [];

  const officialCompany = kind === "enterprise" ? findOfficialCompanyProducts(value) : [];
  const publishedCompany = `(object.enterprise = $1 OR object.registrant = $1
    OR EXISTS (SELECT 1 FROM (${reviewedNames}) proof WHERE proof.name = $1))`;
  const publishedHistory = "object.alias_id IS NOT NULL AND $1 = ANY(object.historical_insurance)";
  const observedInsurance = observations.length ? "OR $1 = ANY(object.observed_insurance)" : "";
  const condition = {
    enterprise: officialCompany.length ? `(${publishedCompany} OR ${matchesOfficialCompany("$2")})` : publishedCompany,
    registration: registrationMatches("$1"),
    insurance: `(${publishedHistory} ${observedInsurance} ${insurance ? `OR (${insuranceMatches("$2::jsonb")})` : ""})`
  }[kind];
  const parameters = officialCompany.length ? [value, JSON.stringify(officialCompany)] :
    insurance ? [value, JSON.stringify(insurance)] : [value];
  const streamed = observations.length ? archiveStream(streamInsurance("$1::text")) : undefined;
  const { rows, previous, next } = await objectPage(db, condition, parameters, page, undefined, guestPageSize, streamed);
  const first = page.boundary && (kind !== "enterprise" || !rows.length)
    ? (await objectPage(db, condition, parameters, { boundary: null, backwards: false }, undefined, undefined, streamed)).rows[0]
    : rows[0];
  if (!first) return kind === "insurance" && observations.length
    ? { kind, record: observations[0], observations, items: [], previous: null, next: null } : null;
  const products = { previous: guestPageSize === undefined ? previous : null, next: guestPageSize === undefined ? next : null,
    items: rows.map(row => entityProduct(row, kind === "enterprise" ? value : undefined)) };
  if (kind === "enterprise") return { ...products, kind, name: value };
  if (kind === "registration") {
    const single = rows.length === 1 && !page.boundary && !next;
    const certificate = single ? archiveCertificates(first).find(record => record.number === value) : undefined;
    if (certificate?.version) return { ...products, kind, number: value, product_name: certificate.product_name,
      registrant: certificate.registrant, source: certificate.source, certificate };
    const identifier = directRegistrations(first.snapshot).find(id => id.value === value);
    const reference = identifier?.evidence[0];
    const summary = await registrationOverview(db, value);
    const source = summary?.evidence ? sourceOf(summary.evidence)
      : summary?.public_source ?? (reference ? sourceOf(reference) : null);
    return { ...products, kind, number: value, product_name: summary?.product_name ?? null,
      registrant: summary?.registrant ?? null, source };
  }
  if (insurance) {
    const current = rows.find(row => row.namespace === insurance.namespace && row.value === insurance.value)
      ?? (await objectPage(db, insuranceMatches("$1::jsonb"), [JSON.stringify(insurance)], { boundary: null, backwards: false })).rows[0];
    const record = current && authorityOf(current).nhsa.find(entry => entry.code === value);
    if (record) return { ...products, kind, record, ...(observations.length && { observations }) };
  }
  if (observations.length) return { ...products, kind, record: observations[0], observations };
  const currentCodes = [...new Set(products.items.flatMap(row => row.insurance))];
  return { ...products, kind, record: { code: value, status: "historical", current_codes: currentCodes } };
}
