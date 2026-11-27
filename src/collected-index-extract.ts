import { CFB, read, utils } from "xlsx";
import { fromBuffer, type ZipFile } from "yauzl";
import type { FileIndexSegment } from "../contracts/policy-analysis-v1.d.ts";
import { convertPolicy, PolicyConversionError } from "./policy-extract.ts";

export const collectedIndexVersion = "collected-source-paragraph/v1";
const tableLimit = 2 * 1024 * 1024;

export function isIndexWorkbook(name: string) {
  return /\.(?:xlsx|csv)$/i.test(name);
}

async function boundedWorkbook(content: Buffer) {
  const archiveLimit = 32 * 1024 * 1024;
  const zip = await new Promise<ZipFile>((resolve, reject) => {
    fromBuffer(content, { lazyEntries: true }, (error, file) => error ? reject(error) : resolve(file));
  }).catch(() => { throw new PolicyConversionError("XLSX 不是有效的压缩工作簿。"); });
  const archive = CFB.utils.cfb_new();
  const names = new Set<string>();
  let declared = 0;
  let expanded = 0;
  try {
    if (zip.entryCount > 200) throw new Error("entry count");
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName.endsWith("/")) continue;
      declared += entry.uncompressedSize;
      const name = entry.fileName;
      if (declared > archiveLimit || names.has(name.toLowerCase()) || /[\u0000-\u001f]/.test(name)) {
        throw new Error("archive entries");
      }
      names.add(name.toLowerCase());
      const stream = await zip.openReadStreamPromise(entry);
      const blocks: Buffer[] = [];
      for await (const chunk of stream) {
        expanded += chunk.length;
        if (expanded > archiveLimit) throw new Error("archive limit");
        blocks.push(chunk);
      }
      CFB.utils.cfb_add(archive, name, Buffer.concat(blocks));
    }
    if (!names.has("xl/workbook.xml") || !names.has("[content_types].xml")) throw new Error("workbook format");
    // Feed SheetJS a canonical ZIP built from the bounded streams.
    return CFB.write(archive, { fileType: "zip", type: "buffer", compression: false }) as Buffer;
  } catch {
    throw new PolicyConversionError("XLSX 无法读取或解包超过 32 MiB，请核对原件。");
  } finally {
    zip.close();
  }
}

async function workbookSegments(name: string, content: Buffer) {
  const csv = /\.csv$/i.test(name);
  const workbookBytes = csv ? content : await boundedWorkbook(content);
  let workbook;
  try {
    workbook = csv ? read(new TextDecoder("utf-8", { fatal: true }).decode(content), {
      type: "string", dense: true, raw: true, cellHTML: false, sheetRows: 5001
    }) : read(workbookBytes, { dense: true, cellHTML: false, sheetRows: 5001 });
  } catch {
    throw new PolicyConversionError("工作表无法读取，请核对真实格式及 CSV 编码。");
  }
  const segments: FileIndexSegment[] = [];
  let total = 0;
  function add(segment: Omit<FileIndexSegment, "paragraph_id">) {
    total += Buffer.byteLength(segment.body);
    if (segments.length >= 5000 || total > tableLimit) {
      throw new PolicyConversionError("表格索引超过 5000 段或 2 MiB，请分拆文件后登记。");
    }
    segments.push({ ...segment, paragraph_id: "p-" + (segments.length + 1) });
  }
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const rows = sheet["!data"] ?? [];
    const range = sheet["!fullref"] ?? sheet["!ref"];
    if (range && utils.decode_range(range).e.r >= 5000) {
      throw new PolicyConversionError("工作表行数超过处理上限，请分拆文件后登记。");
    }
    const section_title = csv ? name : sheetName.replaceAll("\0", "");
    add({ heading: true, section_title, body: section_title, source_position: "工作表 " + section_title });
    for (const rowKey of Object.keys(rows)) {
      const row = Number(rowKey);
      const cells = Object.entries(rows[row]).flatMap(([column, cell]) => {
        const value = cell.f ? "=" + cell.f : cell.w ?? cell.v;
        return value === undefined || value === "" ? [] :
          [{ coordinate: utils.encode_cell({ r: row, c: Number(column) }), text: String(value).replaceAll("\0", "") }];
      });
      if (cells.length) add({
        heading: false, section_title, body: cells.map(cell => cell.coordinate + " " + cell.text).join(" ｜ "),
        source_position: section_title + " · " + cells[0].coordinate + ":" + cells.at(-1)!.coordinate
      });
    }
  }
  if (!segments.some(segment => !segment.heading)) throw new PolicyConversionError("原件未提取到可读数据。");
  return { converter: csv ? "collected-csv-v1" : "collected-xlsx-v1", segments };
}

export async function convertCollected(name: string, content: Buffer, selector: string, title: string) {
  if (isIndexWorkbook(name)) return workbookSegments(name, content);
  const { converter, paragraphs } = await convertPolicy(name, content, selector, title);
  let section = title;
  const segments = paragraphs.map(part => {
    if (part.heading) section = part.text;
    return { paragraph_id: part.id, heading: part.heading, section_title: section, body: part.text, source_position: part.source_position };
  });
  return { converter, segments };
}
