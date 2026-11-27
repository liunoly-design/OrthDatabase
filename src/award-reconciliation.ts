import { read, utils, type CellObject, type WorkSheet } from "xlsx";

export const monitorParserVersion = "joint-results-xls-reconciliation/1";

type Disposition = "candidate" | "duplicate" | "archive_only" | "anomaly";
interface ReconciledRow {
  row_number: number;
  cells: Record<string, string>;
  disposition: Disposition;
  reason?: string;
  related_row_number?: number;
}
interface ReconciledSheet {
  sheet_name: string;
  used_range: string | null;
  kind: "award_results" | "unrecognized" | "empty";
  header_rows: number[];
  counts: ReturnType<typeof countRows>;
  rows: ReconciledRow[];
}

function countRows(rows: ReconciledRow[]) {
  const counts = { source_rows: rows.length, candidate_rows: 0, duplicate_rows: 0, archive_only_rows: 0, anomaly_rows: 0 };
  for (const { disposition } of rows) counts[`${disposition}_rows`]++;
  return counts;
}

export function assertAwardWorkbook(bytes: Buffer) {
  // This source serves a BIFF8 workbook. Access notices can be HTML with an .xls URL.
  if (bytes.subarray(0, 8).toString("hex") !== "d0cf11e0a1b11ae1") throw new Error("正式中选附件不是有效的 XLS 文件");
}

function sourceRows(sheet: WorkSheet) {
  const rows = new Map<number, [string, CellObject][]>();
  for (const [address, cell] of Object.entries(sheet)) {
    if (address.startsWith("!") || (!cell.f && !String(cell.v ?? "").trim())) continue;
    const { r, c } = utils.decode_cell(address);
    const entry: [string, CellObject] = [utils.encode_col(c), cell];
    const row = rows.get(r + 1);
    if (row) row.push(entry);
    else rows.set(r + 1, [entry]);
  }
  return [...rows.entries()].sort(([left], [right]) => left - right);
}

function registrantParents(sheet: WorkSheet) {
  const merges = (sheet["!merges"] ?? []).filter(({ s, e }) => s.c === e.c && s.r >= 4 && s.r < e.r);
  const positions = new Set(merges.map(({ s, e }) => `${s.c}:${s.r}:${e.r}`));
  const parents = new Map<number, number>();
  for (const { s, e } of merges) {
    if (s.c !== 0 || ![1, 2, 3, 4, 6, 7].every(column => positions.has(`${column}:${s.r}:${e.r}`))) continue;
    for (let row = s.r + 2; row <= e.r + 1; row++) parents.set(row, s.r + 1);
  }
  return parents;
}

function candidateRow(cells: Map<string, CellObject>) {
  const integer = (column: string) => {
    const value = cells.get(column)?.v;
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  };
  const text = (column: string) => {
    const value = cells.get(column)?.v;
    return typeof value === "string" ? value.trim() : "";
  };
  const group = text("C");
  const price = cells.get("G")?.v;
  const amount = typeof price === "number" ? price.toFixed(2) : "";
  if (cells.get("G")?.f || typeof price !== "number" || !(price > 0) ||
      !/^\d{1,10}\.\d{2}$/.test(amount) || Number(amount) !== price) return "missing_or_invalid_price";
  if (!integer("A") || !integer("D") || !["A", "B"].includes(group) ||
      !["B", "E", "F", "H"].every(column => text(column)) ||
      [...cells].some(([column, cell]) => !/^[A-H]$/.test(column) || cell.f || cell.t === "e")) return "missing_or_invalid_award_scope";
  return null;
}

function reconcileSheet(sheetName: string, sheet: WorkSheet): ReconciledSheet {
  const original = sourceRows(sheet);
  const hasAwardHeader = sheetName === "Sheet1" &&
    sheet.A2?.v === "国家组织人工关节集中带量采购协议期满接续中选结果" &&
    ["序号", "产品系统类别", "竞价单元", "中选排名", "申报企业", "医疗器械注册人", "申报产品系统类别", "履约情况"]
      .every((label, column) => sheet[utils.encode_col(column) + "3"]?.v === label) &&
    sheet.G4?.v === "中选价格" &&
    !original.some(([row, cells]) => row <= 4 && cells.some(([column, cell]) => !/^[A-H]$/.test(column) || cell.f));
  const parents = hasAwardHeader ? registrantParents(sheet) : new Map<number, number>();
  const subjects = new Map<string, { row: ReconciledRow; facts: string }[]>();
  const rows: ReconciledRow[] = [];
  for (const [rowNumber, entries] of original) {
    if (hasAwardHeader && rowNumber <= 4) continue;
    const row: ReconciledRow = {
      row_number: rowNumber,
      cells: Object.fromEntries(entries.map(([column, cell]) =>
        [column + rowNumber, cell.f ? "=" + cell.f : cell.w ?? String(cell.v ?? "")])),
      disposition: "archive_only"
    };
    rows.push(row);
    if (!hasAwardHeader) {
      row.reason = "unrecognized_sheet";
      continue;
    }
    const parent = parents.get(rowNumber);
    if (parent && entries.length === 1 && entries[0][0] === "F" &&
        typeof entries[0][1].v === "string" && !entries[0][1].f) {
      row.reason = "registrant_continuation";
      row.related_row_number = parent;
      continue;
    }
    const cells = new Map(entries);
    const failure = candidateRow(cells);
    if (failure) {
      row.disposition = "anomaly";
      row.reason = failure;
      continue;
    }
    row.disposition = "candidate";
    const value = (column: string) => String(cells.get(column)?.v ?? "").trim();
    const subject = JSON.stringify([value("B"), value("E")]);
    const entry = { row, facts: JSON.stringify(Array.from("BCDEFGH", value)) };
    const group = subjects.get(subject);
    if (group) group.push(entry);
    else subjects.set(subject, [entry]);
  }

  for (const [first, ...rest] of subjects.values()) {
    const conflicting = rest.find(entry => entry.facts !== first.facts);
    if (conflicting) {
      for (const { row, facts } of [first, ...rest]) {
        row.disposition = "anomaly";
        row.reason = "conflicting_award_rows";
        row.related_row_number = facts === first.facts ? conflicting.row.row_number : first.row.row_number;
      }
    } else {
      for (const { row } of rest) {
        row.disposition = "duplicate";
        row.reason = "duplicate_award_row";
        row.related_row_number = first.row.row_number;
      }
    }
  }
  return {
    sheet_name: sheetName,
    used_range: sheet["!ref"] ?? null,
    kind: hasAwardHeader ? "award_results" : original.length ? "unrecognized" : "empty",
    header_rows: hasAwardHeader ? [1, 2, 3, 4] : [],
    counts: countRows(rows),
    rows
  };
}

export function reconcileAwardWorkbook(bytes: Buffer) {
  assertAwardWorkbook(bytes);
  const book = read(bytes, { type: "buffer", cellHTML: false });
  const sheets = book.SheetNames.map(name => reconcileSheet(name, book.Sheets[name]));
  return { counts: countRows(sheets.flatMap(sheet => sheet.rows)), sheets };
}

export type AwardReconciliation = ReturnType<typeof reconcileAwardWorkbook>;
