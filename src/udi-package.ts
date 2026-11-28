import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { SaxesParser } from "saxes";
import { openPromise } from "yauzl";

export interface UdiPackageSelection {
  member: string;
  ordinal: number;
  device: unknown;
}

interface NodeValue {
  name: string;
  text: string;
  children: Map<string, unknown[]>;
}

function deviceValue(xml: Buffer) {
  const pending: NodeValue[] = [];
  let device: unknown;
  const parser = new SaxesParser();
  parser.on("opentag", tag => {
    if (!pending.length && tag.name !== "device") throw new Error("Invalid device element");
    if (pending.length > 40) throw new Error("Device XML is too deeply nested");
    pending.push({ name: tag.name, text: "", children: new Map() });
  });
  const text = (value: string) => { pending.at(-1)!.text += value; };
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("closetag", () => {
    const node = pending.pop()!;
    const parent = pending.at(-1);
    if (node.name === "contactList") return;
    const value = node.children.size ? Object.fromEntries([...node.children]
      .map(([key, children]) => [key, children.length === 1 ? children[0] : children])) : node.text;
    if (!parent) device = value;
    else {
      const siblings = parent.children.get(node.name) ?? [];
      siblings.push(value);
      parent.children.set(node.name, siblings);
    }
  });
  parser.write(new TextDecoder("utf-8", { fatal: true }).decode(xml)).close();
  return device;
}

async function matchesDeviceRows(xml: Readable, selected: Map<number, UdiPackageSelection>) {
  const delimiter = Buffer.from("</device>");
  let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let ordinal = 0;
  const last = Math.max(...selected.keys());
  for await (const chunk of xml) {
    pending = Buffer.concat([pending, chunk]);
    let offset = 0;
    for (let end = pending.indexOf(delimiter, offset); end >= 0; end = pending.indexOf(delimiter, offset)) {
      const match = selected.get(++ordinal);
      if (match) {
        const part = pending.subarray(offset, end + delimiter.length);
        const start = part.lastIndexOf("<device>");
        if (start < 0 || part.length - start > 4 * 1024 * 1024 || !isDeepStrictEqual(deviceValue(part.subarray(start)), match.device)) {
          return false;
        }
      }
      if (ordinal === last) return true;
      offset = end + delimiter.length;
    }
    pending = pending.subarray(offset);
    if (pending.length > 4 * 1024 * 1024) return false;
  }
  return false;
}

export async function verifyUdiPackage(path: string, rows: UdiPackageSelection[]) {
  const files = new Map<string, Map<number, UdiPackageSelection>>();
  for (const row of rows) {
    const selected = files.get(row.member) ?? new Map();
    selected.set(row.ordinal, row);
    files.set(row.member, selected);
  }
  const archive = await openPromise(path);
  let uncompressed = 0;
  try {
    for await (const entry of archive.eachEntry()) {
      const selected = files.get(entry.fileName);
      if (!selected) continue;
      uncompressed += entry.uncompressedSize;
      if (entry.uncompressedSize > 128 * 1024 * 1024 || uncompressed > 768 * 1024 * 1024 ||
          !await matchesDeviceRows(await archive.openReadStreamPromise(entry), selected)) return false;
      files.delete(entry.fileName);
    }
    return files.size === 0;
  } finally {
    archive.close();
  }
}

export async function verifyNestedUdiPackage(
  path: string, nested: { member: string; sha256: string }, rows: UdiPackageSelection[]
) {
  // Spool only the named daily member, without treating ZIP entry names as local paths.
  const temporary = await mkdtemp(join(tmpdir(), "orth-udi-day-"));
  let archive: Awaited<ReturnType<typeof openPromise>> | undefined;
  try {
    archive = await openPromise(path);
    for await (const entry of archive.eachEntry()) {
      if (entry.fileName !== nested.member) continue;
      if (entry.uncompressedSize > 64 * 1024 * 1024) return false;
      const destination = join(temporary, "day.zip");
      const hash = createHash("sha256");
      const stream = await archive.openReadStreamPromise(entry);
      const output = createWriteStream(destination);
      await pipeline(stream, async function* (source) {
        for await (const chunk of source) {
          hash.update(chunk);
          yield chunk;
        }
      }, output);
      return hash.digest("hex") === nested.sha256 && await verifyUdiPackage(destination, rows);
    }
    return false;
  } finally {
    archive?.close();
    await rm(temporary, { recursive: true, force: true });
  }
}
