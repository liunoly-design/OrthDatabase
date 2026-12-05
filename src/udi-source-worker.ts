import { copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { Pool, PoolClient } from "pg";
import { openPromise } from "yauzl";
import { attachmentPath, sha256 } from "./attachments.ts";
import { mapUdiDevice, udiMapping } from "./udi-mapping.ts";
import {
  archiveDigest, officialMd5, officialUdiArchiveUrl, readUdiXml, udiLocation, validUdiDate,
  verifyUdiArchive, withUdiZip
} from "./udi-source-archive.ts";
import type { UdiArchiveInput, UdiXmlHeader, UdiXmlRow } from "./udi-source-archive.ts";

const sourceTitle = "国家药监局 UDI 数据发布包";
export const fullUdiMapping = udiMapping + "+nmpa-xml/2";
const maxPartBytes = 128 * 1024 * 1024;
const fullByteLimit = 32 * 1024 * 1024 * 1024;
const dailyByteLimit = 256 * 1024 * 1024;

export function readUdiArchiveInput(value: unknown): UdiArchiveInput {
  const input = value as Partial<UdiArchiveInput> | null;
  if (!input || !validUdiDate(input.date) || (input.kind !== "full" && input.kind !== "day") ||
      typeof input.file !== "string" || basename(input.file) !== input.file ||
      typeof input.original_url !== "string" || input.original_url.length > 2048 ||
      typeof input.sha256 !== "string" || !archiveDigest.test(input.sha256) ||
      typeof input.md5 !== "string" || !officialMd5.test(input.md5)) {
    throw new Error("官方包清单须含类型、日期、文件名、下载地址、公告 MD5 和 SHA-256");
  }
  const advertised = input.advertised_count;
  if (advertised !== undefined && (input.kind !== "full" || typeof advertised !== "number" ||
      !Number.isSafeInteger(advertised) || advertised < 0 || advertised > 999_999_999)) {
    throw new Error("全量包公告标注数须为非负整数");
  }
  const url = officialUdiArchiveUrl(input.original_url);
  if (!url) throw new Error("官方包下载地址无效");
  const date = input.date.replaceAll("-", "");
  if (input.kind === "full") {
    if (input.file !== `UDID_FULL_RELEASE_${date}.zip` || input.nested_archive !== undefined || input.nested_sha256 !== undefined) {
      throw new Error("全量包名称与清单日期不符");
    }
  } else {
    const daily = `UDID_DAY_UPDATE_${date}.zip`;
    if (input.file === daily) {
      if (input.nested_archive !== undefined || input.nested_sha256 !== undefined) throw new Error("独立日包不能指定嵌套成员");
    } else if (!/^UDID_(?:WEEKLY_UPDATE_\d{8}_\d{8}|MONTH_UPDATE_\d{6})\.zip$/.test(input.file) ||
        input.nested_archive !== daily || typeof input.nested_sha256 !== "string" || !archiveDigest.test(input.nested_sha256)) {
      throw new Error("日包名称与日期不符，或缺少周包、月包内的日包路径及 SHA-256");
    } else if (input.file.startsWith("UDID_WEEKLY")) {
      const [first, last] = input.file.slice(-21, -4).split("_");
      if (date < first || date > last) throw new Error("日包日期不在周包范围内");
    } else if (input.file.slice(-10, -4) !== date.slice(0, 6)) {
      throw new Error("日包日期不在月包范围内");
    }
  }
  return { kind: input.kind, date: input.date, file: input.file, original_url: url, sha256: input.sha256, md5: input.md5,
    ...(input.nested_archive && { nested_archive: input.nested_archive, nested_sha256: input.nested_sha256 }),
    ...(advertised !== undefined && { advertised_count: advertised }) };
}

function xmlCount(value: unknown) {
  return typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : null;
}

function parseHeader(header: UdiXmlHeader, date: string, kind: UdiArchiveInput["kind"], part: number, parts: number) {
  const { fields, attributes } = header;
  const created = fields.creationDate;
  const count = xmlCount(fields.numberRkeyecordXML);
  const advertised = xmlCount(fields.numberRecordsDatabase);
  if (xmlCount(fields.downloadFilePart) !== part || xmlCount(fields.downloadFileTotalParts) !== parts ||
      attributes.type !== (kind === "full" ? "FULL" : "DELTA_INCREMENTAL") ||
      attributes.frequency !== (kind === "full" ? "monthly" : "daily") ||
      typeof created !== "string" || created.slice(0, 10) !== date || !/^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(created) ||
      count === null || advertised === null) throw new Error("XML 标头与发布类型、日期、分片或计数不符");
  return { created, count, advertised };
}

export interface UdiPart {
  part: number;
  member: string;
  created: string;
  advertised: number;
  declared: number;
  actual: number;
  repaired: number;
}

export interface UdiArchiveScan {
  actual: number;
  failed: number;
  repaired: number;
  counts: { before: number; on: number; after: number; invalid: number };
  parts: UdiPart[];
  expected_parts: number;
}

function sortedFields(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(sortedFields);
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, child]) => [key, sortedFields(child)]));
}

// Match the evidence fields in the sample release comparison.
const associationFields = [
  "zxxsdycpbs", "cpbsbmtxmc", "zczbhhzbapzbh", "ylqxzcrbarmc", "tyshxydm", "ggxh", "ybbm",
  "packingList", "packingInfoList", "zxxsdyzsydydsl", "tsrq"
];

function indexedRow({ raw, ordinal, repairs }: UdiXmlRow, member: string, part: number, input: UdiArchiveInput) {
  const location = udiLocation(member, ordinal, input.nested_archive);
  const result = mapUdiDevice(raw, location, { title: sourceTitle, url: input.original_url, location }, undefined, true);
  const { source, ...business } = result.business ?? {};
  const date = raw.cpbsfbrq;
  if (!validUdiDate(date)) result.issues.push("产品标识首次发布日期缺失或格式无效");
  const hasRepairs = Object.keys(repairs).length > 0;
  return {
    part, ordinal, record_key: typeof raw.deviceRecordKey === "string" ? raw.deviceRecordKey : null,
    version_order: result.versionOrder, correction_order: result.correctionOrder,
    fingerprint: sha256(JSON.stringify([sortedFields(raw), repairs])),
    association_basis: sha256(JSON.stringify(associationFields.map(key => sortedFields(raw[key])))),
    business: source ? business : null, di: result.business?.di ?? (typeof raw.zxxsdycpbs === "string" ? raw.zxxsdycpbs : null),
    package_dis: result.business?.packages.map(row => row.di) ?? [],
    reported_insurance: typeof raw.ybbm === "string" ? raw.ybbm : "",
    issues: result.issues, repairs: hasRepairs ? repairs : null
  };
}

type UdiImportProgress = (parts: number, expected: number, records: number) => void;

export async function scanUdiArchive(path: string, input: UdiArchiveInput,
  writeRows: (rows: ReturnType<typeof indexedRow>[]) => Promise<void>,
  progress?: UdiImportProgress): Promise<UdiArchiveScan> {
  const archive = await openPromise(path);
  const parts: UdiPart[] = [];
  const seen = new Set<number>();
  const counts = { before: 0, on: 0, after: 0, invalid: 0 };
  let expected = 0;
  let totalBytes = 0;
  let actual = 0;
  let failed = 0;
  let repaired = 0;
  const prefix = input.kind === "full" ? "FULL" : "INCREMENTAL";
  const memberName = new RegExp(`^UDID_${prefix}_DOWNLOAD_PART([1-9]\\d{0,4})_Of_([1-9]\\d{0,4})_${input.date}\\.xml$`);
  try {
    for await (const entry of archive.eachEntry()) {
      const match = memberName.exec(entry.fileName);
      if (!match) throw new Error(`未识别的 XML 分片：${entry.fileName}`);
      const part = Number(match[1]);
      const total = Number(match[2]);
      if (part > total || seen.has(part) || (expected && total !== expected)) {
        throw new Error(`分片编号重复或分片总数冲突：${entry.fileName}`);
      }
      expected = total;
      seen.add(part);
      totalBytes += entry.uncompressedSize;
      if (entry.uncompressedSize > maxPartBytes || totalBytes > (input.kind === "full" ? fullByteLimit : dailyByteLimit)) {
        throw new Error("官方 XML 超过解压大小限制");
      }
      let header: ReturnType<typeof parseHeader> | undefined;
      let rows: ReturnType<typeof indexedRow>[] = [];
      let partActual = 0;
      let partRepaired = 0;
      try {
        for await (const element of readUdiXml(await archive.openReadStreamPromise(entry))) {
          if (element.type === "header") {
            header = parseHeader(element, input.date, input.kind, part, total);
            continue;
          }
          partActual++;
          const date = element.raw.cpbsfbrq;
          counts[!validUdiDate(date) ? "invalid" : date < input.date ? "before" : date === input.date ? "on" : "after"]++;
          const row = indexedRow(element, entry.fileName, part, input);
          if (row.issues.length) failed++;
          if (row.repairs) partRepaired++;
          rows.push(row);
          if (rows.length === 1000) {
            await writeRows(rows);
            rows = [];
          }
        }
      } catch (error) {
        throw new Error(`读取分片 ${entry.fileName} 第 ${partActual + 1} 条时失败`, { cause: error });
      }
      if (rows.length) await writeRows(rows);
      if (!header) throw new Error(`分片缺少 XML 标头：${entry.fileName}`);
      actual += partActual;
      repaired += partRepaired;
      parts.push({ part, member: entry.fileName, created: header.created, advertised: header.advertised,
        declared: header.count, actual: partActual, repaired: partRepaired });
      progress?.(parts.length, expected, actual);
    }
  } finally {
    archive.close();
  }
  if (!parts.length) throw new Error("官方包无 XML 分片");
  return { parts: parts.sort((a, b) => a.part - b.part), expected_parts: expected, counts, actual, failed, repaired };
}

async function insertRows(client: PoolClient, batch: string, rows: ReturnType<typeof indexedRow>[]) {
  await client.query(`
    INSERT INTO orth_governance.udi_archive_record
      (batch_id, part, ordinal, record_key, version_order, correction_order, fingerprint, association_basis,
        di, package_dis, business, reported_insurance, issues, repairs)
    SELECT $1, part, ordinal, record_key, version_order, correction_order,
      decode(fingerprint,'hex'), decode(association_basis,'hex'), di, package_dis, business, reported_insurance, issues, repairs
    FROM jsonb_to_recordset($2) AS r(part int, ordinal int, record_key text, version_order int, correction_order int,
      fingerprint text, association_basis text, di text, package_dis text[], business jsonb, reported_insurance text,
      issues text[], repairs jsonb)
  `, [batch, JSON.stringify(rows)]);
}

export async function importUdiArchive(pool: Pool, dataDir: string, originalDir: string, value: unknown, operator: string,
  progress?: UdiImportProgress) {
  const input = readUdiArchiveInput(value);
  if (!operator.trim()) throw new Error("请输入采集操作人");
  await mkdir(dataDir, { recursive: true });
  const directory = await mkdtemp(join(resolve(dataDir), ".udi-import-"));
  try {
    const staging = join(directory, "original.zip");
    await copyFile(join(originalDir, input.file), staging);
    await verifyUdiArchive(staging, input);
    const nested = input.nested_archive ? { member: input.nested_archive, sha256: input.nested_sha256! } : null;
    const digest = nested?.sha256 ?? input.sha256;
    return await withUdiZip(staging, nested, async path => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [JSON.stringify(["udi-source-production-import", input.kind, input.date, digest])]);
        const { rows: [found] } = await client.query<{ id: string }>(`
          SELECT id FROM orth_governance.udi_archive_batch WHERE kind=$1 AND release_date=$2 AND digest=$3
        `, [input.kind, input.date, digest]);
        const batch = found?.id ?? (await client.query<{ id: string }>(`
          INSERT INTO orth_governance.udi_archive_batch (kind, release_date, digest, mapping)
          VALUES ($1, $2, $3, $4) RETURNING id
        `, [input.kind, input.date, digest, fullUdiMapping])).rows[0].id;
        if (!found) {
          const scanned = await scanUdiArchive(path, input, rows => insertRows(client, batch, rows), progress);
          const { parts, ...scan } = scanned;
          await client.query(`
            INSERT INTO orth_governance.udi_archive_part (batch_id, part, member, created, advertised, declared, actual, repaired)
            SELECT $1, part, member, created, advertised, declared, actual, repaired
            FROM jsonb_to_recordset($2) AS p(part int, member text, created text, advertised int, declared int, actual int, repaired int)
          `, [batch, JSON.stringify(parts)]);
          await client.query("UPDATE orth_governance.udi_archive_batch SET scan=$2 WHERE id=$1", [batch, scan]);
        }
        // Publish and archive registration serialize at commit. Parsing another day need not delay an accepted release.
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('orthdatabase.udi-source.production', 0))");
        await client.query(`
          INSERT INTO orth_governance.udi_archive_origin
            (batch_id, original_url, file_name, outer_sha256, outer_md5, nested_archive, operator_name, advertised_count)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING
        `, [batch, input.original_url, input.file, input.sha256, input.md5, input.nested_archive ?? null, operator,
          input.advertised_count ?? null]);
        await rename(staging, attachmentPath(dataDir, input.sha256, "zip"));
        const { rows: [receipt] } = await client.query(`
          SELECT id AS batch_id, kind, release_date::text AS release_date, digest AS content_sha256, mapping AS mapping_version, scan
          FROM orth_governance.udi_archive_batch WHERE id=$1
        `, [batch]);
        await client.query("COMMIT");
        return { ...receipt, replayed: Boolean(found) };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
