import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { SaxesParser } from "saxes";
import { openPromise } from "yauzl";

export const archiveDigest = /^[a-f0-9]{64}$/;
export const officialMd5 = /^[a-f0-9]{32}$/;
export const archiveByteLimit = 400 * 1024 * 1024;

export function validUdiDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value && !value.startsWith("0000");
}

export function officialUdiArchiveUrl(value: string) {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
      !["udi.nmpa.gov.cn", "udid.nmpa.gov.cn"].includes(url.hostname) ||
      url.pathname !== "/attachments/attachment/download.html" ||
      !/^[A-Fa-f0-9]+$/.test(url.searchParams.get("path") ?? "") || [...url.searchParams].length !== 1) {
    return null;
  }
  return url.href;
}

export interface UdiArchiveInput {
  kind: "full" | "day";
  date: string;
  file: string;
  original_url: string;
  sha256: string;
  md5: string;
  advertised_count?: number;
  nested_archive?: string;
  nested_sha256?: string;
}

export async function verifyUdiArchive(path: string, expected: Pick<UdiArchiveInput, "sha256" | "md5">) {
  const sha = createHash("sha256");
  const md5 = createHash("md5");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    if (bytes > archiveByteLimit) throw new Error("官方 ZIP 超过大小限制");
    sha.update(chunk);
    md5.update(chunk);
  }
  if (sha.digest("hex") !== expected.sha256 || md5.digest("hex") !== expected.md5) {
    throw new Error("官方 ZIP 与公告 MD5 或本地 SHA-256 不一致");
  }
}

export async function withUdiZip<T>(
  path: string, nested: { member: string; sha256: string } | null, read: (path: string) => Promise<T>
): Promise<T> {
  if (!nested) return read(path);
  const directory = await mkdtemp(join(tmpdir(), "orth-udi-day-"));
  try {
    const dailyPath = join(directory, "day.zip");
    const archive = await openPromise(path);
    try {
      let found = false;
      for await (const entry of archive.eachEntry()) {
        if (entry.fileName !== nested.member) continue;
        if (found || entry.uncompressedSize > 64 * 1024 * 1024) throw new Error("日包成员重复或过大");
        const hash = createHash("sha256");
        await pipeline(await archive.openReadStreamPromise(entry), async function* (source) {
          for await (const chunk of source) {
            hash.update(chunk);
            yield chunk;
          }
        }, createWriteStream(dailyPath));
        if (hash.digest("hex") !== nested.sha256) throw new Error("日包 SHA-256 不一致");
        found = true;
      }
      if (!found) throw new Error("外层 ZIP 缺少指定日包");
    } finally {
      archive.close();
    }
    return await read(dailyPath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

type XmlRecord = Record<string, unknown>;

interface XmlNode {
  name: string;
  text: string;
  attributes: Record<string, string>;
  children: XmlRecord;
  repeated?: Set<string>;
}

function appendChild(parent: XmlNode, name: string, value: unknown) {
  if (!Object.hasOwn(parent.children, name)) parent.children[name] = value;
  else if (parent.repeated?.has(name)) (parent.children[name] as unknown[]).push(value);
  else {
    (parent.repeated ??= new Set()).add(name);
    parent.children[name] = [parent.children[name], value];
  }
}

export interface UdiXmlRow {
  type: "row";
  ordinal: number;
  raw: XmlRecord;
  repairs: Record<string, number>;
}

export interface UdiXmlHeader {
  type: "header";
  fields: XmlRecord;
  attributes: Record<string, string>;
}

const forbiddenControls = /[\x00-\x08\x0b\x0c\x0e-\x1f\uFFFE\uFFFF]/g;
const markerStart = 0xf0000;
// Use supplementary private-use characters to locate byte repairs in individual records.
const controlMarkers = /[\u{F0000}-\u{F0021}]/gu;
const reservedCharacters = /[\u{F0000}-\u{F0021}]|&#(?:0*9830(?:[4-6]\d|7[0-3])|x0*f00(?:[01][0-9a-f]|2[01]));/iu;

export async function* readUdiXml(stream: Readable): AsyncGenerator<UdiXmlHeader | UdiXmlRow> {
  const parser = new SaxesParser();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const names: string[] = [];
  const nodes: XmlNode[] = [];
  let emitted: (UdiXmlHeader | UdiXmlRow)[] = [];
  let ordinal = 0;
  let header = false;
  let devices = false;
  let recordSize = 0;
  let repairs: Record<string, number> = {};
  let tail = "";

  const clean = (value: string) => value.replace(controlMarkers, marker => {
    const offset = marker.codePointAt(0)! - markerStart;
    const code = (offset < 32 ? offset : 0xfffe + offset - 32).toString(16).padStart(2, "0");
    repairs[code] = (repairs[code] ?? 0) + 1;
    return "�";
  });
  parser.on("doctype", () => { throw new Error("官方 XML 不应包含 DOCTYPE"); });
  parser.on("opentag", ({ name, attributes }) => {
    names.push(name);
    if (names.length === 1 && name !== "udid") throw new Error("官方 XML 缺少 udid 根元素");
    if (names.length === 2) {
      if (name === "header" && !header && !devices) header = true;
      else if (name === "devices" && header && !devices) devices = true;
      else throw new Error("官方 XML 的标头或记录区结构无效");
    }
    if (names.length === 3 && names[1] === "devices" && name !== "device") {
      throw new Error("官方 XML 包含未识别的记录元素");
    }
    if (nodes.length || (names.length === 2 && name === "header") || (names.length === 3 && name === "device")) {
      if (!nodes.length) { repairs = {}; recordSize = 0; }
      if (names.length > 43) throw new Error("官方 XML 嵌套层数过多");
      const values: Record<string, string> = Object.create(null);
      for (const [key, value] of Object.entries(attributes)) values[key] = clean(value);
      recordSize += name.length + Object.values(values).reduce((size, value) => size + value.length, 0);
      if (recordSize > 4 * 1024 * 1024) throw new Error("官方 XML 单条记录过大");
      nodes.push({ name, attributes: values, text: "", children: Object.create(null) });
    }
  });
  const readText = (text: string) => {
    const node = nodes.at(-1);
    if (!node) {
      if (text.trim()) throw new Error("官方 XML 在记录外包含未识别的文本");
      return;
    }
    recordSize += text.length;
    if (recordSize > 4 * 1024 * 1024) throw new Error("官方 XML 单条记录过大");
    node.text += clean(text);
  };
  parser.on("text", readText);
  parser.on("cdata", readText);
  parser.on("closetag", () => {
    const depth = names.length;
    const parentName = names.at(-2);
    names.pop();
    const node = nodes.pop();
    if (!node) return;
    const parent = nodes.at(-1);
    if (!parent) {
      if (Object.keys(repairs).length && depth === 2) throw new Error("官方 XML 标头包含非法控制字符");
      if (node.text.trim()) throw new Error("官方 XML 记录或标头包含未识别的文本");
      if (depth === 3 && Object.keys(node.attributes).length) node.children.$attributes = node.attributes;
      emitted.push(depth === 2 ? { type: "header", fields: node.children, attributes: node.attributes }
        : { type: "row", ordinal: ++ordinal, raw: node.children, repairs });
      return;
    }
    const hasElements = !!Object.keys(node.children).length;
    if (Object.keys(node.attributes).length) node.children.$attributes = node.attributes;
    const hasChildren = !!Object.keys(node.children).length;
    if (hasChildren && (!hasElements || node.text.trim())) node.children.$text = node.text;
    appendChild(parent, node.name, hasChildren ? node.children : node.text);
    if (parentName === "device" && node.name === "device") throw new Error("官方 XML 包含嵌套记录");
  });

  function write(text: string) {
    // Check the overlap to catch a numeric XML reference split between chunks.
    if (reservedCharacters.test(tail + text)) throw new Error("官方 XML 使用了保留的解析字符");
    tail = (tail + text).slice(-128);
    parser.write(text.replace(forbiddenControls, value => {
      const code = value.charCodeAt(0);
      return String.fromCodePoint(markerStart + (code < 32 ? code : 32 + code - 0xfffe));
    }));
  }
  for await (const chunk of stream) {
    write(decoder.decode(chunk, { stream: true }));
    yield* emitted;
    emitted = [];
  }
  write(decoder.decode());
  parser.close();
  if (!header || !devices) throw new Error("官方 XML 缺少标头或记录区");
  yield* emitted;
}

export function udiLocation(member: string, ordinal: number, nested?: string | null) {
  return `${nested ? nested + " / " : ""}${member} · device 第 ${ordinal} 条`;
}
