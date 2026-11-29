import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { read, utils, type CellObject } from "xlsx";
import type { ProductEvidence, SourceRow } from "./nhsa-mapping.ts";

export interface Extraction {
  headings: { title: string; position: string }[];
  rows: AsyncIterable<SourceRow> | Iterable<SourceRow>;
}

export class NhsaParseError extends Error {}

function rawCell(cell: CellObject | undefined) {
  if (cell?.f) return "=" + cell.f;
  if (cell?.v === undefined || cell.v === null) return null;
  if (typeof cell.v === "number" && cell.w && /^0\d+$/.test(cell.w)) return cell.w;
  return String(cell.v);
}

export function extractHistory(bytes: Buffer): Extraction {
  const sheetName = "规格型号表";
  const productsName = "产品表";
  let book;
  try {
    book = read(bytes, { sheets: [sheetName, productsName], dense: true, cellHTML: false, cellFormula: true });
  } catch {
    throw new NhsaParseError("无法解析 XLSX 工作簿");
  }
  const sheet = book.Sheets[sheetName];
  const data = sheet?.["!data"];
  const range = sheet?.["!ref"];
  if (!data || !range) throw new NhsaParseError("缺少「规格型号表」工作表");
  const bounds = utils.decode_range(range);
  if (bounds.e.r > 300_000 || bounds.e.c >= 160) throw new NhsaParseError("规格型号表超出支持的行列范围");
  const header = data[0] ?? [];
  const headings = Array.from({ length: bounds.e.c + 1 }, (_, column) => ({
    title: rawCell(header[column]) ?? "", position: utils.encode_col(column)
  }));
  const products = book.Sheets[productsName]?.["!data"];
  const productLookup = new Map<string, ProductEvidence | null>();
  const normalize = (value: string | null) => value?.normalize("NFKC").replace(/\s+/gu, "") ?? "";
  const productHeaders = products?.[0]?.map((cell) => normalize(rawCell(cell)));
  const component = productHeaders?.indexOf("部件编号") ?? -1;
  const applicant = productHeaders?.indexOf("申报企业") ?? -1;
  const registrant = productHeaders?.indexOf("医疗器械注册人") ?? -1;
  if (products && component >= 0 && (applicant >= 0 || registrant >= 0)) {
    for (let i = 1; i < products.length; i++) {
      const cells = products[i];
      const key = rawCell(cells?.[component])?.trim();
      if (!key || key.startsWith("=")) continue;
      const evidence = {
        row: i + 1,
        applicant: textEvidence(cells?.[applicant]),
        registrant: textEvidence(cells?.[registrant]),
        applicantCell: applicant >= 0 ? utils.encode_cell({ c: applicant, r: i }) : null,
        registrantCell: registrant >= 0 ? utils.encode_cell({ c: registrant, r: i }) : null
      };
      productLookup.set(key, productLookup.has(key) ? null : evidence);
    }
  }
  const sourceComponent = headings.findIndex(({ title }) => normalize(title) === "部件编号");
  function* rows() {
    for (const [index, cells] of data!.entries()) {
      if (!index || !cells) continue;
      const raw = headings.map((_, column) => rawCell(cells[column]));
      if (!raw.some((value) => value !== null && value.trim())) continue;
      const key = raw[sourceComponent]?.trim() ?? "";
      const product = productLookup.get(key);
      yield { location: { sheet: sheetName, row: index + 1 }, raw, product: product ?? undefined,
        issues: product === null ? ["同附件产品表部件编号重复，企业未带入"] : undefined };
    }
  }
  return { headings, rows: rows() };
}

function textEvidence(cell: CellObject | undefined) {
  const text = rawCell(cell)?.trim();
  return text && !text.startsWith("=") ? rawCell(cell) : null;
}

type Word = { x: number; end: number; y: number; center: number; text: string };
// Boundaries of the published NHSA A4 table's ten physical columns.
const boundaries = [108, 160, 210, 272, 300, 327, 367, 398, 454];
const columnCount = boundaries.length + 1;

function xmlText(text: string) {
  return text.replace(/&(amp|lt|gt|quot|apos);/g, (_, entity: string) =>
    ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[entity] ?? "");
}

function readColumns(words: Word[]) {
  const cells: Word[][] = Array.from({ length: columnCount }, () => []);
  for (const word of words) {
    const column = boundaries.findIndex((bound) => (word.x + word.end) / 2 < bound);
    cells[column === -1 ? columnCount - 1 : column].push(word);
  }
  return cells.map((cell) => {
    cell.sort((a, b) => a.y - b.y);
    const lines: Word[][] = [];
    for (const word of cell) {
      if (!lines.length || word.y - lines.at(-1)![0].y > 1.5) lines.push([]);
      lines.at(-1)!.push(word);
    }
    return lines.map((line) => line.sort((a, b) => a.x - b.x).map((word) => word.text).join("")).join("") || null;
  });
}

function pageRows(words: Word[], page: number) {
  const headerWord = words.find(({ x, text, y }) => x < 108 && y < 115 && ["耗材代码", "耗材编码", "医保20位汇总编码"].includes(text));
  if (!headerWord) return { headings: null, rows: [] };
  const headers = readColumns(words.filter((word) => Math.abs(word.y - headerWord.y) <= 5));
  // The first data column identifies individual rows, including malformed codes.
  // A category token at a different row position also retains rows lacking a code entirely.
  const data = words.filter((word) => word.y > headerWord.y + 10 && word.y < 810);
  const anchors = data.filter((word) => word.x >= 55 && word.end < 108)
    .map((word) => word.center);
  for (const word of data.filter(({ x, text }) => x >= 108 && x < 160 && /^\d{2}-/.test(text))) {
    if (!anchors.some((anchor) => Math.abs(anchor - word.center) <= 10)) anchors.push(word.center);
  }
  anchors.sort((a, b) => a - b);
  const rows: Word[][] = [];
  for (const anchor of anchors) {
    if (!rows.length || anchor - rows.at(-1)![0].center > 8) rows.push([{ center: anchor, text: "", x: 0, end: 0, y: 0 }]);
  }
  if (rows.length) {
    // Use the midpoint between code lines as the row boundary so wrapped cells stay intact.
    const first = rows[0][0].center - 13.5;
    const last = rows.at(-1)![0].center + 13.5;
    const midpoints = rows.slice(1).map((row, index) => (rows[index][0].center + row[0].center) / 2);
    for (const word of data) {
      if (word.center < first || word.center > last) continue;
      const index = midpoints.findIndex((midpoint) => word.center < midpoint);
      (index === -1 ? rows.at(-1)! : rows[index]).push(word);
    }
  }
  return { headings: headers, rows: rows.map((row, i) => ({ location: { page, row: i + 1 }, raw: readColumns(row.slice(1)) })) };
}

export async function* extractPdf(path: string) {
  // Poppler emits one word per line for -bbox. Read incrementally rather than buffering the full 3,745-page file.
  const child = spawn("pdftotext", ["-enc", "UTF-8", "-bbox", path, "-"], {
    stdio: ["ignore", "pipe", "ignore"], timeout: 120_000
  });
  const finished = new Promise<boolean>((resolve) => {
    child.once("error", () => resolve(false));
    child.once("close", (code) => resolve(code === 0));
  });
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  try {
    let page = 0;
    let words: Word[] = [];
    for await (const line of reader) {
      if (line.trimStart().startsWith("<page ")) {
        page++;
        words = [];
      } else if (line.trim() === "</page>") {
        yield { page, ...pageRows(words, page) };
      } else {
        const word = /<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">(.*)<\/word>/.exec(line);
        if (word) words.push({ x: +word[1], y: +word[2], end: +word[3], center: (+word[2] + +word[4]) / 2, text: xmlText(word[5]) });
      }
    }
    if (!await finished || !page) throw new NhsaParseError("无法读取 PDF 文字层，请核验文件格式和 pdftotext 可用性");
  } finally {
    reader.close();
    child.kill();
    await finished;
  }
}
