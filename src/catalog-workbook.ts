import { read, utils, type CellObject } from "xlsx";
import type {
  CatalogComponent, CatalogKey, CatalogMember, CatalogPrice, CatalogReconciliationRow, CatalogSpecification,
  CatalogStatus, CatalogSystem
} from "../contracts/catalog-v1.d.ts";
import type { PublishedPriceSnapshot, WorkbookEvidence } from "../contracts/price-v1.d.ts";
import type { SpecificationProposal } from "../contracts/specification-v1.d.ts";
import type { Candidate } from "./price-store.ts";
import { awardSheet, nationalSource, supplyScope, supplySource } from "./catalog-sources.ts";

export const catalogParserVersion = "joint-catalog-xlsx/1";
export const systemSheet = "系统表";
export const componentSheet = "产品表";
export const specificationSheet = "规格型号表";
export const catalogSheets = [systemSheet, componentSheet, specificationSheet, awardSheet] as const;

type SupplySheet = typeof systemSheet | typeof componentSheet | typeof specificationSheet;
type CatalogSheet = (typeof catalogSheets)[number];
type Price = Extract<CatalogPrice, { subject_kind: "component" | "kit_category" }>;
type FactKind = CatalogReconciliationRow["kind"];
type StagedDisposition = Exclude<CatalogReconciliationRow["disposition"], "reviewed" | "published">;

export interface CatalogSelection { kind: FactKind; value: string }
export interface CatalogCandidate extends CatalogSelection {
  snapshot: CatalogSystem | CatalogComponent | CatalogSpecification | Price;
  dependencies: CatalogSelection[];
}
type OriginalCells = Record<string, string | number | boolean>;
export interface CatalogSourceRow {
  sheet_name: CatalogSheet;
  row_number: number;
  kind: FactKind;
  value: string | null;
  original_cells: OriginalCells;
  disposition: StagedDisposition;
  reason: string | null;
  matched_system_codes?: string[];
  component_price_id?: string;
}

const namespace = supplyScope.round_id.toLowerCase();
const headings = {
  [systemSheet]: {
    B: "产品系统编码", C: "产品系统类型", D: "关节系统类别", F: "产品系统名称", H: "申报企业", I: "是否中选系统",
    J: "中选系统申报价格", K: "部件编号", L: "部件产品名称", O: "医疗器械注册人", Q: "注册证号",
    R: "旧版注册证号", S: "部件部位", X: "是否配件", Z: "是否中选部件", AA: "中选部件价格", AB: "数据处理"
  },
  [componentSheet]: {
    C: "部件编号", D: "部件产品名称", G: "医疗器械注册人", H: "注册证号", I: "旧版注册证号", T: "招标范围内是否中选", U: "数据处理"
  },
  [specificationSheet]: {
    A: "规格型号编号", B: "部件编号", C: "是否中选部件", E: "国家医用耗材代码单件产品名称",
    F: "国家医保编码（27位）", G: "原国家医保编码（27位）", N: "规格", O: "型号", P: "药监UDI码", Q: "注册证号"
  }
};
const key = (value: string): CatalogKey => ({ namespace, value });
const selection = (kind: FactKind, value: string): CatalogSelection => ({ kind, value });
const text = (value: OriginalCells[string] | undefined) =>
  typeof value === "string" && value.trim() ? value : null;

function positiveAmount(value: unknown) {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(value))) return null;
  const amount = Number(value);
  const formatted = amount.toFixed(2);
  return amount > 0 && Number(formatted) === amount && /^\d{1,10}\.\d{2}$/.test(formatted) ? formatted : null;
}

function workbookCell(cell: CellObject | undefined) {
  if (!cell) return undefined;
  if (cell.f) return { raw: "=" + cell.f, readable: undefined };
  const value = cell.v;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return { raw: value, readable: value };
  }
}

function readSupplySheet(workbook: Buffer, sheetName: SupplySheet) {
  const sheet = read(workbook, { sheets: sheetName, dense: true, cellHTML: false }).Sheets[sheetName];
  const data = sheet?.["!data"];
  const bounds = sheet?.["!ref"];
  if (!data || !bounds || !Object.entries(headings[sheetName]).every(([column, title]) =>
    workbookCell(data[0]?.[utils.decode_col(column)])?.readable === title)) {
    throw new Error(`无法识别供应清单${sheetName}表头`);
  }
  return { data, last: utils.decode_range(bounds).e.r };
}

function* supplyRows({ data, last }: ReturnType<typeof readSupplySheet>) {
  for (let row = 1; row <= last; row++) {
    const recorded: OriginalCells = {};
    const fields: OriginalCells = {};
    for (const [index, cell] of (data[row] ?? []).entries()) {
      const value = workbookCell(cell);
      if (!value) continue;
      const column = utils.encode_col(index);
      recorded[column] = value.raw;
      if (value.readable !== undefined) fields[column] = value.readable;
    }
    yield { row: row + 1, fields, recorded };
  }
}

function evidence(sheet_name: CatalogSheet, row_number: number, columns: string[], priceColumn?: string): WorkbookEvidence {
  return { ...(sheet_name === awardSheet ? nationalSource : supplySource), sheet_name, row_number,
    cells: columns.map((column) => column + row_number),
    ...(priceColumn ? { price_cell: priceColumn + row_number } : {}) };
}

function status(raw: string | null): CatalogStatus {
  const source = raw?.trim() ?? "";
  let kind: CatalogStatus["kind"] = "unknown";
  if (source.includes("取消中选资格")) kind = "revoked";
  else if (source === "否" || source.startsWith("招标范围内-投标-未中标")) kind = "not_awarded";
  else if (source === "是" || source.startsWith("招标范围内-投标-中标")) kind = "awarded";
  else if (source.startsWith("招标范围内-未投标")) kind = "not_bid";
  else if (/^(?:非|未)招标范围/.test(source)) kind = "outside_scope";
  return { kind, source_text: raw };
}

type Registration = CatalogComponent["identifiers"][number];
function certificate(id: string, value: string, ref: WorkbookEvidence): Registration {
  return { id, scheme: "registration_number", value, certificate: { valid_from: null, valid_to: null }, evidence: [ref] };
}
function registration(value: string | null) {
  return value && /^[\p{L}\p{N}（）()－-]+$/u.test(value) ? value : null;
}

function sourceRow(sheet_name: CatalogSheet, row_number: number, kind: FactKind, value: string | null,
  original_cells: OriginalCells): CatalogSourceRow {
  return { sheet_name, row_number, kind, value, original_cells, disposition: "pending_review", reason: null };
}
function flag(row: CatalogSourceRow, disposition: StagedDisposition, reason: string) {
  row.disposition = disposition;
  row.reason = reason;
}
function stage(fact: CatalogSelection, snapshot: CatalogCandidate["snapshot"], dependencies: CatalogSelection[] = []): CatalogCandidate {
  return { ...fact, snapshot, dependencies };
}

function readComponents(workbook: Buffer) {
  const components = new Map<string, CatalogComponent>();
  const rows = new Map<string, CatalogSourceRow>();
  const voidedComponents = new Set<string>();
  const sourceRows: CatalogSourceRow[] = [];
  for (const { row, fields, recorded } of supplyRows(readSupplySheet(workbook, componentSheet))) {
    const code = text(fields.C);
    const name = text(fields.D);
    const result = sourceRow(componentSheet, row, "component", code, recorded);
    sourceRows.push(result);
    if (!code || !name) {
      flag(result, "invalid", "缺少文本部件编号或部件产品名称");
      continue;
    }
    if (text(fields.U) === "作废") {
      flag(result, "invalid", "产品表数据处理栏标记为「作废」");
      voidedComponents.add(code);
      components.delete(code);
      continue;
    }
    const ref = evidence(componentSheet, row, ["C", "D", "G", "H", "I", "T"]);
    const identifiers = (["H", "I"] as const).flatMap((column) => {
      const number = registration(text(fields[column]));
      return number ? [certificate(column === "H" ? "current-cert" : "former-cert", number, ref)] : [];
    });
    const component: CatalogComponent = { kind: "component", key: key(code), name, scope: supplyScope,
      status: status(text(fields.T)), evidence: ref, identifiers, price_ids: [] };
    const firstRow = rows.get(code);
    if (firstRow) {
      if (JSON.stringify(firstRow.original_cells) === JSON.stringify(recorded)) {
        flag(result, "duplicate", `与产品表第 ${firstRow.row_number} 行重复`);
      } else {
        flag(result, "conflict", `部件编号在产品表第 ${firstRow.row_number} 行有不同内容`);
        flag(firstRow, "conflict", `部件编号在产品表第 ${row} 行有不同内容`);
        components.delete(code);
      }
      continue;
    }
    rows.set(code, result);
    if (!voidedComponents.has(code)) components.set(code, component);
  }
  return { components, voidedComponents, sourceRows };
}

function componentPriceEvidence(row: number) {
  return evidence(systemSheet, row, ["B", "H", "K", "L", "O", "Q", "R", "Z", "AA"], "AA");
}

type AwardKeyFields = [applicant: string, category: string, amount: string];
const awardKey = (...fields: AwardKeyFields) => JSON.stringify(fields.map((field) => field.trim()));
const categoryFromAward = (name: string) => name.replace(/(?:髋关节)?产品系统$/, "");
const categoryBySystemType = new Map([["初次半髋", "半髋"], ["初次单髁", "单髁"]]);
type SystemGroup = {
  system: CatalogSystem; amount: string | null; rows: CatalogSourceRow[]; conflict: boolean; duplicateReason: string | null;
  outsideScope?: { note: string; evidence: WorkbookEvidence };
};

function readSystems(workbook: Buffer, components: Map<string, CatalogComponent>, voidedComponents: Set<string>) {
  const groups = new Map<string, SystemGroup>();
  const rows: CatalogSourceRow[] = [];
  const firstMemberByIdentity = new Map<string, number>();
  const pricesByComponent = new Map<string, { price: Extract<Price, { subject_kind: "component" }>; conflicting: boolean;
    rows: CatalogSourceRow[] }>();
  for (const { row, fields, recorded } of supplyRows(readSupplySheet(workbook, systemSheet))) {
    const code = text(fields.B);
    const result = sourceRow(systemSheet, row, "system", code, recorded);
    rows.push(result);
    const name = text(fields.F);
    const applicant = text(fields.H);
    const sourceCategory = text(fields.D);
    const systemType = text(fields.C);
    const category = sourceCategory ?? categoryBySystemType.get(systemType ?? "");
    const dataNote = text(fields.AB);
    const systemStatus = status(text(fields.I));
    if (!code || !name || !applicant || systemStatus.kind === "unknown") {
      flag(result, "invalid", "缺少系统编码、名称、申报企业或可识别的系统状态");
      continue;
    }
    if (!category) {
      flag(result, "invalid", "系统表 D 列未披露关节系统类别");
      continue;
    }
    const systemColumns = sourceCategory ? ["B", "D", "F", "H", "I", "J"] : ["B", "C", "D", "F", "H", "I", "J"];
    if (!sourceCategory) result.reason = `D 列未披露关节系统类别，C 列产品系统类型为「${systemType}」`;
    const awardAmount = positiveAmount(fields.J);
    const prior = groups.get(code);
    const group: SystemGroup = prior ?? { system: { key: key(code), name, applicant, category, status: systemStatus,
      scope: supplyScope, evidence: evidence(systemSheet, row, systemColumns),
      members: [], price_links: [] }, amount: awardAmount, rows: [], conflict: false, duplicateReason: null };
    groups.set(code, group);
    group.rows.push(result);
    if (dataNote?.includes("组套重复，保留产品系统编码为")) group.duplicateReason = dataNote;
    if (group.duplicateReason) continue;
    if (dataNote === "组套含有非招标范围主部件，不属于采购范围") {
      group.outsideScope ??= { note: dataNote, evidence: evidence(systemSheet, row, [...systemColumns, "AB"]) };
    }
    if (prior && (name !== group.system.name || applicant !== group.system.applicant ||
        category !== group.system.category || systemStatus.source_text !== group.system.status.source_text ||
        awardAmount !== group.amount)) {
      group.conflict = true;
    }

    const componentCode = text(fields.K);
    const role = text(fields.S);
    const memberStatus = status(text(fields.Z));
    const accessory = text(fields.X);
    if (!componentCode || !role || (accessory !== null && accessory !== "是" && accessory !== "否")) {
      flag(result, "invalid", "缺少部件编号、部位或配件标记无效");
      continue;
    }
    if (!components.has(componentCode)) {
      flag(result, "unmatched", voidedComponents.has(componentCode)
        ? `部件 ${componentCode} 在产品表标记为「作废」` : `产品表没有可核对的部件 ${componentCode}`);
      continue;
    }
    const { A: _rowId, AB: _processing, ...memberCells } = recorded;
    const memberIdentity = JSON.stringify(memberCells);
    const earlierRow = firstMemberByIdentity.get(memberIdentity);
    if (earlierRow !== undefined) {
      flag(result, "duplicate", `与系统表第 ${earlierRow} 行重复`);
      continue;
    }
    firstMemberByIdentity.set(memberIdentity, row);
    const member: CatalogMember = { component: key(componentCode), role,
      accessory: accessory === null ? null : accessory === "是", status: memberStatus,
      evidence: evidence(systemSheet, row, ["B", "K", "L", "S", "X", "Z"]) };
    group.system.members.push(member);

    if (fields.AA === undefined && recorded.AA === undefined) continue;
    const amount = positiveAmount(fields.AA);
    if (!amount || memberStatus.kind !== "awarded") {
      flag(result, "conflict", "中选部件价格无效或与部件的中选状态不符");
      continue;
    }
    const priorPrice = pricesByComponent.get(componentCode);
    if (priorPrice) {
      if (priorPrice.price.amount !== amount) priorPrice.conflicting = true;
      priorPrice.rows.push(result);
      continue;
    }
    const priceId = `cp_hb_gh_hd2024_1_${row}`;
    const originalRegistrations = [registration(text(fields.Q)), registration(text(fields.R))].filter((entry) => entry !== null);
    pricesByComponent.set(componentCode, { rows: [result], conflicting: false, price: {
      price_id: priceId, contract_version: 1, subject_kind: "component", currency: "CNY", component: key(componentCode),
      amount, price_type: "正式中选价", region: "湖北省", round_id: supplyScope.round_id, hospital_id: null,
      pack_quantity: null, unit: null, effective_from: null, effective_to: null, effective_to_exclusive: null,
      effective_to_basis: "unknown", service_fee_basis: "该部件价格行未单列",
      original_registration_numbers: [...new Set(originalRegistrations)],
      evidence: [componentPriceEvidence(row)]
    } });
  }
  for (const group of groups.values()) {
    if (group.duplicateReason) {
      for (const row of group.rows) flag(row, "duplicate", group.duplicateReason);
    } else if (group.outsideScope) {
      if (group.system.status.kind === "awarded") group.conflict = true;
      else {
        group.system.status = { kind: "outside_scope", source_text: group.outsideScope.note };
        group.system.evidence = group.outsideScope.evidence;
      }
    }
    if (group.conflict) {
      for (const row of group.rows) flag(row, "conflict", "相同系统编码的系统信息不一致");
    }
  }
  return { groups, pricesByComponent, rows };
}

function priceSnapshot(candidate: Candidate): Extract<PublishedPriceSnapshot, { subject_kind: "kit_category" }> {
  const { price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source } = candidate;
  return { contract_version: 1, price_id, record_version: 1, record_status: "published", supersedes_price_id: null,
    round_id: supplyScope.round_id, amount, currency: "CNY", unit: "元/套", price_type: "正式中选价",
    subject_kind: "kit_category", product_system, applicant, product_spec_id: null, kit_version_id: null,
    pack_quantity: null, region, hospital_id: null, effective_from, effective_to: null, service_fee_basis, source };
}

function matchCategoryPrices(groups: Iterable<SystemGroup>, awards: Candidate[], conflicts: ReadonlyMap<string, string>) {
  const byScope = new Map<string, CatalogSystem[]>();
  for (const { system, amount, conflict, duplicateReason } of groups) {
    if (conflict || duplicateReason || system.status.kind !== "awarded" || !amount) continue;
    const groupKey = awardKey(system.applicant, system.category, amount);
    const matches = byScope.get(groupKey);
    if (matches) matches.push(system);
    else byScope.set(groupKey, [system]);
  }
  return awards.map((award) => {
    const matches = byScope.get(awardKey(award.applicant, categoryFromAward(award.product_system), award.amount)) ?? [];
    const original = award.original_rows.at(-1)!;
    const cells = Object.fromEntries(original.cells.map((value, index) => [utils.encode_col(index), value]));
    const row = sourceRow(awardSheet, original.number, "price", award.price_id, cells);
    row.matched_system_codes = matches.map((system) => system.key.value).sort();
    const conflict = conflicts.get(award.price_id);
    if (conflict) {
      flag(row, "conflict", conflict);
      return { row, price: null };
    }
    if (!matches.length) flag(row, "unmatched", "湖北 20241115 版无同企业、同类别、同金额且标为中选的系统");
    for (const system of matches) {
      const linkEvidence = { ...system.evidence, price_cell: `J${system.evidence.row_number}` };
      system.price_links.push({ price_id: award.price_id, evidence: linkEvidence });
    }
    return { row, price: stage(selection("price", award.price_id), priceSnapshot(award)) };
  });
}

function verifiedTraceByRow(officialTrace: SpecificationProposal[]) {
  const specByRow = new Map<number, Extract<SpecificationProposal, { kind: "specification" }>>();
  for (const proposal of officialTrace) {
    if (proposal.kind !== "specification") continue;
    for (const ref of proposal.specification.evidence) {
      if ("row_number" in ref && ref.sha256 === supplySource.sha256 && ref.sheet_name === specificationSheet) {
        specByRow.set(ref.row_number, proposal);
      }
    }
  }
  return specByRow;
}

function* readSpecifications(workbook: Buffer, components: Map<string, CatalogComponent>, voidedComponents: Set<string>,
  officialTrace: SpecificationProposal[]) {
  const sheet = readSupplySheet(workbook, specificationSheet);
  const firstByCode = new Map<string, number>();
  const repeatedCodes = new Map<string, number>();
  for (let index = 1; index <= sheet.last; index++) {
    const code = text(workbookCell(sheet.data[index]?.[0])?.readable);
    if (!code) continue;
    const first = firstByCode.get(code);
    if (first === undefined) firstByCode.set(code, index + 1);
    else repeatedCodes.set(code, first);
  }
  firstByCode.clear();
  const byTraceRow = verifiedTraceByRow(officialTrace);
  for (const { row, fields, recorded } of supplyRows(sheet)) {
    const code = text(fields.A);
    const componentCode = text(fields.B);
    const component = componentCode ? components.get(componentCode) : undefined;
    const result = sourceRow(specificationSheet, row, "product_spec", code, recorded);
    const record = { result, candidate: null as CatalogCandidate | null };
    // A missing product name is common. The same row explicitly identifies its product-table component.
    const name = text(fields.E) ?? component?.name;
    if (componentCode && voidedComponents.has(componentCode)) {
      flag(result, "unmatched", `部件 ${componentCode} 在产品表标记为「作废」`);
      yield record;
      continue;
    }
    if (!component) flag(result, "unmatched", `产品表没有可核对的部件 ${componentCode ?? "（未披露编号）"}`);
    if (!code || !name) {
      if (result.disposition !== "unmatched" || !code) flag(result, "invalid", "缺少文本品规编号或可核实的产品名称");
      yield record;
      continue;
    }
    const firstRow = repeatedCodes.get(code);
    if (firstRow !== undefined) {
      flag(result, "conflict", `品规编号重复，最早出现在规格型号表第 ${firstRow} 行`);
      yield record;
      continue;
    }
    const specification: CatalogSpecification = { kind: "product_spec", key: key(code), name,
      model: text(fields.O), specification: text(fields.N), scope: supplyScope, status: status(text(fields.C)),
      component: component?.key ?? null, identifiers: [],
      evidence: evidence(specificationSheet, row, ["A", "B", "C", "E", "N", "O"]), price_ids: [] };
    const linkedEvidence = evidence(specificationSheet, row, ["A", "B"]);
    const certificateValue = registration(text(fields.Q));
    if (certificateValue) specification.identifiers.push(certificate("current-cert", certificateValue,
      evidence(specificationSheet, row, ["A", "N", "O", "Q"])));
    if (component) {
      specification.identifiers.push({ id: "procurement-component", scheme: "platform_component_code",
        ...component.key, evidence: [component.evidence, linkedEvidence] });
      const currentCert = component.identifiers.find((identifier) => identifier.id === "current-cert");
      const formerCert = component.identifiers.find((identifier) => identifier.id === "former-cert");
      if (currentCert && formerCert && certificateValue === currentCert.value && certificateValue !== formerCert.value) {
        specification.identifiers.push({ ...formerCert, via_component: "procurement-component",
          evidence: [...formerCert.evidence, evidence(specificationSheet, row, ["A", "B", "Q"])] });
      }
    }
    for (const column of ["F", "G"] as const) {
      const value = text(fields[column]);
      if (value && /^C\d{26}$/.test(value) && (column === "F" || value !== fields.F)) {
        specification.identifiers.push({ id: column === "F" ? "insurance" : "former-insurance", scheme: "nhsa_27", value,
          evidence: [evidence(specificationSheet, row, ["A", "B", column, "N", "O", "Q"])] });
      }
    }
    const trace = byTraceRow.get(row);
    const udi = text(fields.P);
    const confirmed = trace?.identifiers.find((identifier) => identifier.scheme === "udi_di" && identifier.value === udi);
    if (confirmed && trace?.specification.model === specification.model &&
        trace.specification.specification === specification.specification && trace.specification.name === name &&
        trace.identifiers.some((identifier) => identifier.scheme === "registration_number" && identifier.value === certificateValue)) {
      specification.identifiers.push(confirmed);
    } else if (udi && result.disposition === "pending_review") {
      result.reason = "药监UDI码保留原文，待核对药监局产品标识与包装";
    }
    record.candidate = stage(selection("product_spec", code), specification,
      component ? [selection("component", component.key.value)] : []);
    yield record;
  }
}

export function prepareCatalogReplay(workbook: Buffer, awards: Candidate[], officialTrace: SpecificationProposal[],
  awardConflicts: ReadonlyMap<string, string>) {
  const { components, voidedComponents, sourceRows } = readComponents(workbook);
  const { groups, pricesByComponent, rows: systemRows } = readSystems(workbook, components, voidedComponents);
  const national = matchCategoryPrices(groups.values(), awards, awardConflicts);
  const componentPrices = Array.from(pricesByComponent.values()).flatMap(({ price, conflicting, rows }) => {
    if (conflicting) {
      for (const row of rows) flag(row, "conflict", "同一部件在系统表的独立报价金额不一致");
      return [];
    }
    for (const row of rows) row.component_price_id = price.price_id;
    for (const row of rows.slice(1)) price.evidence.push(componentPriceEvidence(row.row_number));
    const trace = officialTrace.find((proposal) => proposal.kind === "component_price" &&
      proposal.price.price_id === price.price_id && proposal.price.amount === price.amount &&
      proposal.price.component.value === price.component.value && proposal.price.component.namespace === price.component.namespace);
    if (trace?.kind === "component_price") {
      price.evidence.push(...trace.price.evidence.filter((ref) => "page" in ref));
    }
    return [stage(selection("price", price.price_id), price)];
  });
  return {
    rows: [...sourceRows, ...systemRows, ...national.map(({ row }) => row)],
    candidates: [
      ...Array.from(components.values(), (component) => stage(selection("component", component.key.value), component)),
      ...Array.from(groups.values()).filter(({ conflict, duplicateReason }) => !conflict && !duplicateReason).map(({ system }) => {
        const components = [...new Set(system.members.map(({ component }) => component.value))];
        return stage(selection("system", system.key.value), system, [
          ...components.map((code) => selection("component", code)),
          ...system.price_links.map(({ price_id }) => selection("price", price_id))
        ]);
      }),
      ...national.flatMap(({ price }) => price ? [price] : []), ...componentPrices
    ],
    specifications: readSpecifications(workbook, components, voidedComponents, officialTrace)
  };
}
