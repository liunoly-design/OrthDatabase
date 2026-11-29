import { provincialScope } from "./provincial-price-scope.ts";
import { constants, createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { basename } from "node:path";
import { TextDecoder } from "node:util";
import { sha256 } from "./attachments.ts";

export const manifestLimit = 64 * 1024;
export const fileLimit = 1024 ** 4;
export const rowLimit = 256 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const maxOrdinal = 1_000_000_000;

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("应为 JSON 对象");
  return input as Record<string, unknown>;
}

function string(input: unknown, max: number, allowEmpty = false) {
  if (typeof input !== "string" || input.length > max ||
    (!allowEmpty && !input.trim()) || input.includes("\0") || /[\uD800-\uDFFF]/u.test(input)) {
    throw new Error("文本字段缺失或无效");
  }
  return input;
}

function ordinal(input: unknown) {
  if (typeof input !== "number" || !Number.isSafeInteger(input) || input < 1 || input > maxOrdinal) {
    throw new Error("行号或序号无效");
  }
  return input;
}

function https(input: unknown) {
  const value = new URL(string(input, 2_048));
  if (value.protocol !== "https:" || value.username || value.password) throw new Error("原件地址须使用 HTTPS");
  return value.href;
}

function digest(input: unknown, length: number) {
  const value = string(input, length).toLowerCase();
  if (value.length !== length || !/^[a-f0-9]+$/.test(value)) throw new Error("原件指纹格式无效");
  return value;
}

function localFile(input: unknown) {
  const file = object(input);
  const name = string(file.name, 180);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:zip|pdf|html|xlsx|xls|xml|json|ndjson|txt|md|docx|csv|sqlite3)$/.test(name)) {
    throw new Error("请提供受控目录下的本地文件名");
  }
  return { name, sha256: digest(file.sha256, 64) };
}

function memberName(input: unknown) {
  const value = string(input, 500);
  if (value.includes("\\") || value.split("/").some(part => !part || part === "." || part === "..") ||
    /[\x00-\x1f:]/.test(value)) throw new Error("解包位置须为原包内的相对路径");
  return value;
}

export async function readStreamManifest(path: string) {
  const name = basename(path);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,174}\.json$/.test(name)) throw new Error("流式清单须为本地 JSON 文件");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes: Buffer;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size || stat.size > manifestLimit) throw new Error("清单须为 64 KiB 以内的 JSON 文件");
    const buffer = Buffer.alloc(manifestLimit + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read({ buffer, offset: length, length: buffer.length - length });
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== stat.size) throw new Error("清单长度不符，请检查清单是否在读取时变化");
    bytes = buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
  const input = object(JSON.parse(utf8.decode(bytes)));
  if (input.format !== "orth-stream-intake/1") throw new Error("流式清单格式无效");
  const original = object(input.source);
  const source = {
    ...localFile(original), publisher: string(original.publisher, 200), version: string(original.version, 120),
    url: https(original.url), notice: original.notice == null ? null : https(original.notice),
    official_md5: original.officialMd5 == null ? null : digest(original.officialMd5, 32),
    official_sha256: original.officialSha256 == null ? null : digest(original.officialSha256, 64),
    ...(original.scope == null ? {} : { scope: string(original.scope, 500) })
  };
  const provincial = input.provincialPrice == null ? null : provincialScope(input.provincialPrice, !!source.notice);
  const parserVersion = string(input.parserVersion, 120);
  const range = object(input.shard);
  const shard = { id: string(range.id, 100), first: ordinal(range.first), last: ordinal(range.last),
    member: range.member == null ? null : memberName(range.member) };
  if (shard.last < shard.first) throw new Error("分片范围无效");
  const derived = input.records == null ? null : localFile(input.records);
  const records = derived ?? { name: source.name, sha256: source.sha256 };
  if (!records.name.endsWith(".ndjson")) throw new Error("流式记录文件须为 NDJSON");
  if (!derived && shard.member) throw new Error("包内分片须声明派生记录文件");
  const release = [source.publisher, source.version, source.url, parserVersion];
  return {
    id: sha256(JSON.stringify([release, shard.id])),
    scope: sha256(JSON.stringify([release, source.sha256])),
    binding: sha256(JSON.stringify(provincial ? [source, parserVersion, shard, derived, provincial] : [source, parserVersion, shard, derived])),
    source, parserVersion, shard, records, derived: derived !== null, provincial,
    manifest: { name, sha256: sha256(bytes) }
  };
}

function originalPosition(input: unknown, shardMember: string | null) {
  const entry = object(input);
  if (entry.member !== undefined) {
    const member = memberName(entry.member);
    if (shardMember && member !== shardMember) throw new Error("包内位置不在清单声明的分片");
    return { member, record: ordinal(entry.record) };
  }
  if (shardMember) throw new Error("缺少包内分片位置");
  if (entry.sheet !== undefined || entry.page !== undefined) {
    if (entry.sheet !== undefined && entry.page !== undefined) throw new Error("原页与工作表只能选一种");
    return {
      ...(entry.sheet === undefined ? { page: ordinal(entry.page) } : { sheet: string(entry.sheet, 300) }),
      row: ordinal(entry.row),
      ...(entry.cell === undefined ? {} : { cell: string(entry.cell, 100) })
    };
  }
  return { record: ordinal(entry.record) };
}

export type IntakeRow = ReturnType<typeof parseLine>;

function parseLine(line: Buffer, length: number, offset: number, index: number, shardMember: string | null) {
  let position: ReturnType<typeof originalPosition> | null = null;
  let fields: string[][] | null = null;
  let key: string | null = null;
  let reason: string | null = null;
  try {
    if (length > rowLimit) throw new Error("派生记录单行超过 256 KiB");
    let entry: Record<string, unknown>;
    try {
      entry = object(JSON.parse(utf8.decode(line)));
    } catch {
      throw new Error("派生记录不是有效的 UTF-8 JSON 对象");
    }
    position = originalPosition(entry.position, shardMember);
    if (!Array.isArray(entry.fields) || !entry.fields.length || entry.fields.length > 2_000) {
      throw new Error("缺少可核对的原始字段");
    }
    fields = entry.fields.map(pair => {
      if (!Array.isArray(pair) || pair.length !== 2) throw new Error("原始字段须保留字段名和值");
      return [string(pair[0], 500), string(pair[1], 100_000, true)];
    });
    key = entry.key == null ? null : string(entry.key, 500);
    reason = entry.issue == null ? null : string(entry.issue, 500);
  } catch (error) {
    reason = (error as Error).message;
  }
  return {
    ordinal: index, byte_offset: offset, byte_length: length, position, fields, record_key: key, reason,
    position_hash: reason ? null : sha256(JSON.stringify(position)),
    key_hash: !reason && key ? sha256(key) : null,
    content_hash: reason ? null : sha256(JSON.stringify(fields)),
    observation_hash: reason ? null : sha256(JSON.stringify([key, fields]))
  };
}

export async function* streamIntakeRows(path: string, offset: number, index: number, shardMember: string | null,
  signal?: AbortSignal) {
  // Retain a fixed prefix of the current line. An oversized line is rejected once and its full byte span is kept.
  const buffer = Buffer.alloc(rowLimit);
  let length = 0;
  for await (const chunk of createReadStream(path, { start: offset, signal })) {
    const bytes = chunk as Buffer;
    let start = 0;
    while (start < bytes.length) {
      const newline = bytes.indexOf(10, start);
      const end = newline === -1 ? bytes.length : newline;
      if (length < rowLimit) bytes.copy(buffer, length, start, Math.min(end, start + rowLimit - length));
      length += end - start;
      if (newline === -1) break;
      yield { row: parseLine(buffer.subarray(0, length), length, offset, index++, shardMember),
        nextOffset: offset + length + 1 };
      offset += length + 1;
      length = 0;
      start = end + 1;
    }
  }
  if (length) yield { row: parseLine(buffer.subarray(0, length), length, offset, index, shardMember),
    nextOffset: offset + length };
}
