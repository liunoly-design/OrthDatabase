import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import type { Pool } from "pg";
import { sha256 } from "./attachments.ts";
import { mixedMappingVersion, replayMappings, type ReplayGroup } from "./mixed-replay-mapping.ts";

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("回放清单对象无效");
  return input as Record<string, unknown>;
}
function string(input: unknown, max: number, required = true): string {
  if (typeof input !== "string" || input.length > max || input.includes("\0") || (required && !input.trim())) {
    throw new Error("回放清单文本无效");
  }
  return input;
}
function url(input: unknown) {
  const value = string(input, 2_048);
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("原件地址须使用 HTTPS");
  return value;
}
function key(input: unknown) {
  const value = string(input, 64);
  if (!/^[a-z0-9_-]+$/.test(value)) throw new Error("回放来源键无效");
  return value;
}
function fingerprint(input: unknown, length: number) {
  const value = string(input, length);
  if (value.length !== length || !/^[a-f0-9]+$/.test(value)) throw new Error("原件指纹格式无效");
  return value;
}
function list(input: unknown, max: number): unknown[] {
  if (!Array.isArray(input) || !input.length || input.length > max) throw new Error("回放清单数量超限或缺失");
  return input;
}
function source(input: unknown) {
  const entry = object(input);
  const name = string(entry.name, 180);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:zip|pdf|html|xlsx|xls|json|txt|md|docx|csv)$/.test(name)) {
    throw new Error("请提供可留档的本地原件文件名");
  }
  return {
    key: key(entry.key), name, sha256: fingerprint(entry.sha256, 64), version: string(entry.version, 120),
    url: url(entry.url), notice: entry.notice ? url(entry.notice) : null,
    advertised_md5: entry.advertisedMd5 ? fingerprint(entry.advertisedMd5, 32) : null
  };
}
function row(input: unknown, index: number, sources: Map<string, ReturnType<typeof source>>) {
  const entry = object(input);
  const sourceKey = key(entry.source);
  const source = sources.get(sourceKey);
  if (!source) throw new Error("回放原始记录缺少已登记原件");
  const group = string(entry.group, 40);
  if (!Object.hasOwn(replayMappings, group)) throw new Error("回放记录来源类型无效");
  const fields = list(entry.fields, 2_000).map(pair => {
    if (!Array.isArray(pair) || pair.length !== 2) throw new Error("回放原始字段必须保留字段名和值");
    return [string(pair[0], 500), string(pair[1], 100_000, false)];
  });
  const location = string(entry.location, 1_000);
  const rowNumber = / · 第 (\d{1,8}) 行$/.exec(location)?.[1];
  const code = string(entry.code, 200, false);
  const mapping: (typeof replayMappings)[ReplayGroup] & { code?: RegExp; fields: Record<string, string> } = replayMappings[group as ReplayGroup];
  const validCode = !mapping.code || mapping.code.test(code);
  const targets = fields.flatMap(([field, value], i) => {
    const target = Object.hasOwn(mapping.fields, field) ? (mapping.fields as Record<string, string>)[field] : null;
    return value && target && validCode ? [{ index: i, field: target, object: mapping.object, position: mapping.position }] : [];
  });
  return {
    ordinal: index + 1, source_key: sourceKey, group, code, location, row_number: rowNumber ? Number(rowNumber) : null, fields,
    name: string(entry.name ?? "", 1_000, false), company: string(entry.company ?? "", 500, false),
    category: string(entry.category ?? "", 300, false), version: string(entry.version ?? source.version, 120), targets
  };
}

async function archiveFile(inputDir: string, temporary: string, archive: string, entry: ReturnType<typeof source>) {
  const input = join(inputDir, entry.name);
  const original = await stat(input);
  const maxBytes = 400 * 1024 * 1024;
  if (!original.isFile() || !original.size || original.size > maxBytes) {
    throw new Error("回放原件须为大于 0 且不超过 400 MiB 的文件");
  }
  const staged = join(temporary, entry.key);
  await copyFile(input, staged);
  const sha = createHash("sha256");
  const md5 = createHash("md5");
  let bytes = 0;
  for await (const chunk of createReadStream(staged)) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error("回放原件超过 400 MiB");
    sha.update(chunk);
    md5.update(chunk);
  }
  if (sha.digest("hex") !== entry.sha256) throw new Error("回放原件 SHA-256 与清单不一致");
  await rename(staged, join(archive, entry.sha256 + extname(entry.name)));
  return { ...entry, md5: md5.digest("hex") };
}

export async function importMixedReplay(pool: Pool, dataDir: string, manifestPath: string, inputDir: string) {
  if ((await stat(manifestPath)).size > 32 * 1024 * 1024) throw new Error("回放清单超过 32 MiB");
  const manifest = object(JSON.parse(await readFile(manifestPath, "utf8")));
  const sources = list(manifest.files, 100).map(source);
  const sourcesByKey = new Map(sources.map(entry => [entry.key, entry]));
  if (sourcesByKey.size !== sources.length) throw new Error("回放原件键重复");
  const originals = list(manifest.rows, 20_000).map((entry, index) => row(entry, index, sourcesByKey));
  const prior = new Map<string, number>();
  const positions = new Set<string>();
  const rows = originals.map(entry => {
    const position = JSON.stringify([entry.source_key, entry.group, entry.location, entry.code]);
    if (positions.has(position)) throw new Error("清单重复声明同一原件位置");
    positions.add(position);
    const identity = JSON.stringify([entry.source_key, entry.group, entry.version, entry.code]);
    const duplicate = entry.code ? prior.get(identity) : undefined;
    if (entry.code && duplicate === undefined) prior.set(identity, entry.ordinal);
    return { ...entry, duplicate_of: duplicate ?? null };
  });
  const id = sha256(JSON.stringify([mixedMappingVersion, sources, rows]));
  const archive = join(dataDir, "mixed-replay");
  await mkdir(archive, { recursive: true });
  const temporary = await mkdtemp(join(archive, ".intake-"));
  const verified = [];
  try {
    for (const entry of sources) verified.push(await archiveFile(inputDir, temporary, archive, entry));
  } finally {
    await rm(temporary, { force: true, recursive: true });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rowCount } = await client.query(`
      INSERT INTO orth_governance.mixed_replay(id, mapping_version) VALUES ($1, $2) ON CONFLICT DO NOTHING
    `, [id, mixedMappingVersion]);
    if (rowCount) {
      await client.query(`
        INSERT INTO orth_governance.mixed_replay_source (batch_id,key,name,sha256,md5,advertised_md5,version,url,notice)
        SELECT $1,key,name,sha256,md5,advertised_md5,version,url,notice
        FROM jsonb_to_recordset($2) AS f(key text,name text,sha256 text,md5 text,advertised_md5 text,version text,url text,notice text)
      `, [id, JSON.stringify(verified)]);
      for (let index = 0; index < rows.length; index += 500) {
        await client.query(`
          INSERT INTO orth_governance.mixed_replay_row
            (batch_id,ordinal,source_key,"group",code,location,row_number,name,company,category,version,fields,targets,duplicate_of)
          SELECT $1,ordinal,source_key,"group",code,location,row_number,name,company,category,version,fields,targets,duplicate_of
          FROM jsonb_to_recordset($2) AS r(ordinal integer,source_key text,"group" text,code text,location text,
            row_number integer,name text,company text,category text,version text,fields jsonb,targets jsonb,duplicate_of integer)
        `, [id, JSON.stringify(rows.slice(index, index + 500))]);
      }
    }
    await client.query("COMMIT");
    return { id, replayed: !rowCount, rows: rows.length };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
