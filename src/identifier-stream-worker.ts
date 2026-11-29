import type { Pool, PoolClient } from "pg";
import type { WebNhsaRecord, WebSource } from "../contracts/catalog-web-v1.d.ts";
import { deviceKeyPattern, mapUdiDevice, udiIdentifier } from "./udi-mapping.ts";

type Batch = {
  id: string;
  parser_version: string;
  first_ordinal: number;
  next_ordinal: number;
  source: { name: string; publisher: string; version: string; scope?: string; url: string; checksum: string };
};
type SourceRow = {
  ordinal: number;
  position: { member?: string; record?: number; page?: number; sheet?: string; row?: number; cell?: string };
  fields: [string, string][];
};
type Projection = {
  ordinal: number;
  device_key?: string | null;
  di?: string | null;
  version_order?: number | null;
  correction_order?: number | null;
  code?: string | null;
  parent_code?: string | null;
  business?: object | null;
  issue?: string | null;
};

const adapterKinds = {
  "nmpa-udi-full/1": "full",
  "nmpa-udi-incremental/1": "incremental",
  "nmpa-udi-page/1": "page",
  "nmpa-udi-reconciliation/1": "reconciliation",
  "nhsa-27-observation/1": "observation",
  "nhsa-27-coverage/1": "coverage"
} as const;
type Kind = (typeof adapterKinds)[keyof typeof adapterKinds];
const codePattern = /^C[0-9]{26}$/;
const parentPattern = /^C[0-9]{19}$/;
const udiHost = (host: string) => host === "udi.nmpa.gov.cn" || host === "udid.nmpa.gov.cn";

function sourceLocation(position: SourceRow["position"]) {
  if (position.member) return `${position.member} · device #${position.record}`;
  if (position.sheet) return `${position.sheet} · 第 ${position.row} 行${position.cell ? " · " + position.cell : ""}`;
  if (position.page) return `第 ${position.page} 页第 ${position.row} 行${position.cell ? " · " + position.cell : ""}`;
  return `第 ${position.record} 条`;
}

function projectZip(row: SourceRow, fields: Record<string, string>, location: WebSource): Projection {
  if (!row.position.member || !row.position.member.toLowerCase().endsWith(".xml")) {
    return { ordinal: row.ordinal, issue: "ZIP 记录缺少 XML 分片坐标" };
  }
  const device = { ...fields, packingList: fields.packingList ? JSON.parse(fields.packingList) : undefined };
  const result = mapUdiDevice(device, location.location, location);
  const { business } = result;
  const di = business?.di ?? null;
  const deviceKey = fields.deviceRecordKey?.trim() ?? "";
  const code = codePattern.test(fields.ybbm ?? "") ? fields.ybbm : null;
  return {
    ordinal: row.ordinal, device_key: deviceKeyPattern.test(deviceKey) ? deviceKey : null, di,
    version_order: result.versionOrder, correction_order: result.correctionOrder, code,
    parent_code: code?.slice(0, 20), issue: result.issues.join("；").slice(0, 500) || null,
    business: business && {
      ...business, device_key: deviceKey, correction: fields.correctionNumber || null,
      correction_date: fields.correctionTime || null, retirement_date: fields.tsrq || null
    }
  };
}

function projectObservation(row: SourceRow, fields: Record<string, string>, location: WebSource,
  release: string, scope: string): Projection {
  const read = (...labels: string[]) => labels.map(label => fields[label]?.trim()).find(Boolean) ?? "";
  const code = read("code", "医保耗材编码", "国家医保耗材编码", "国家医保医用耗材编码", "国家医保医用耗材分类与代码",
    "国家医保代码", "医保编码", "国家医保编码27位");
  const declaredParent = read("classification_code", "20位分类编码");
  if (!codePattern.test(code) || (declaredParent && declaredParent !== code.slice(0, 20))) {
    return { ordinal: row.ordinal, issue: "缺少有效的 27 位文本码，或原文分类码与其前缀不一致" };
  }
  const parent = code.slice(0, 20);
  const di = read("udi_di", "UDI-DI", "最小销售单元产品标识");
  const quantity = read("package_quantity", "最小销售单元中使用单元的数量");
  const business: WebNhsaRecord & { source_di: string | null; package_scope: string; package_quantity: number | null;
    model_specification: string } = {
    code, classification_code: parent, aggregate_code: parent, category_code: parent.slice(0, 7),
    classification: read("classification", "分类"),
    insurance_name: read("insurance_name", "医保通用名", "医保耗材通用名"),
    product_name: read("product_name", "产品名称", "耗材名称", "组件名称"),
    company: read("company", "注册人", "医疗器械注册人", "注册人名称"),
    registration: read("registration_number", "注册证号", "医疗器械注册证编号", "注册证备案号"),
    model: read("model", "型号"), specification: read("specification", "规格", "model_specification", "规格型号"),
    model_specification: read("model_specification", "规格型号"), release_version: release,
    source: location, status: "observed", scope, source_di: udiIdentifier.test(di) ? di : null,
    package_scope: read("package_scope", "包装范围"), package_quantity: /^[1-9][0-9]{0,8}$/.test(quantity) ? Number(quantity) : null
  };
  return { ordinal: row.ordinal, code, parent_code: parent, di: business.source_di, business };
}

function project(row: SourceRow, batch: Batch, kind: Kind): Projection {
  const fields = Object.fromEntries(row.fields);
  const { source } = batch;
  const location = { url: source.url, title: `${source.publisher} · ${source.version}`,
    location: sourceLocation(row.position) };
  if (kind === "full" || kind === "incremental") return projectZip(row, fields, location);
  if (kind === "observation") return projectObservation(row, fields, location, source.version, source.scope!);
  if (kind === "page") {
    if (!deviceKeyPattern.test(fields.deviceRecordKey ?? "") || !udiIdentifier.test(fields.primaryDeviceId ?? "")) {
      return { ordinal: row.ordinal, issue: "页面记录缺少有效的设备键或文本 DI" };
    }
    return { ordinal: row.ordinal, device_key: fields.deviceRecordKey, di: fields.primaryDeviceId,
      issue: "页面清单缺少可核实的官方版本及包装详情，待复核", business: { source: location } };
  }
  if (kind === "coverage") {
    const count = fields.observed_27_count;
    if (!parentPattern.test(fields.code_20 ?? "") || !/^\d{1,9}$/.test(count ?? "") ||
      !["present", "absent"].includes(fields.reported_parent ?? "")) {
      return { ordinal: row.ordinal, issue: "分类覆盖记录缺少 20 位码、原月报状态或实测条数" };
    }
    return { ordinal: row.ordinal, parent_code: fields.code_20, business: {
      ...fields, source: location, observed_27_count: Number(count)
    } };
  }
  return { ordinal: row.ordinal, business: { ...fields, source: location } };
}

async function stage(client: PoolClient, batch: Batch, kind: Kind, signal?: AbortSignal) {
  await client.query(`
    INSERT INTO orth_governance.identifier_stream_batch (batch_id, kind, next_ordinal)
    VALUES ($1,$2,$3) ON CONFLICT (batch_id) DO NOTHING
  `, [batch.id, kind, batch.first_ordinal]);
  while (true) {
    signal?.throwIfAborted();
    await client.query("BEGIN");
    try {
      const { rows: [status] } = await client.query<{ next_ordinal: number; complete: boolean }>(`
        SELECT next_ordinal, complete FROM orth_governance.identifier_stream_batch WHERE batch_id = $1 FOR UPDATE
      `, [batch.id]);
      if (status.complete) {
        await client.query("COMMIT");
        return;
      }
      const { rows } = await client.query<SourceRow>(`
        SELECT ordinal, position, fields
        FROM orth_governance.stream_intake_row
        WHERE batch_id = $1 AND disposition = 'imported' AND ordinal >= $2
        ORDER BY ordinal LIMIT 200
      `, [batch.id, status.next_ordinal]);
      const records = rows.map(row => {
        try {
          return project(row, batch, kind);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          return { ordinal: row.ordinal, issue: "原始包装字段无法解析" };
        }
      });
      if (records.length) await client.query(`
        INSERT INTO orth_governance.identifier_stream_record
          (batch_id, ordinal, device_key, di, version_order, correction_order, code, parent_code, business, issue)
        SELECT $1, ordinal, device_key, di, version_order, correction_order, code, parent_code, business, issue
        FROM jsonb_to_recordset($2) AS r(ordinal integer, device_key text, di text, version_order integer,
          correction_order integer, code text, parent_code text, business jsonb, issue text)
      `, [batch.id, JSON.stringify(records)]);
      await client.query(`
        UPDATE orth_governance.identifier_stream_batch SET next_ordinal = $2, complete = $3 WHERE batch_id = $1
      `, [batch.id, rows.length ? rows.at(-1)!.ordinal + 1 : batch.next_ordinal, !rows.length]);
      await client.query("COMMIT");
      if (!rows.length) return;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
}

export async function stageIdentifierStream(pool: Pool, id: string, signal?: AbortSignal) {
  const client = await pool.connect();
  try {
    const { rows: [batch] } = await client.query<Batch>(`
      SELECT id, parser_version, source, first_ordinal, next_ordinal
      FROM orth_governance.stream_intake_status WHERE id = $1 AND state = 'complete'
    `, [id]);
    if (!batch || !Object.hasOwn(adapterKinds, batch.parser_version)) return;
    const kind = adapterKinds[batch.parser_version as keyof typeof adapterKinds];
    const { source } = batch;
    if (["full", "incremental", "page", "reconciliation"].includes(kind) && !udiHost(new URL(source.url).hostname)) {
      throw new Error("UDI 批次须登记药监局正式来源");
    }
    if ((kind === "full" || kind === "incremental") &&
        (!source.name.endsWith(".zip") || source.checksum !== "verified")) {
      throw new Error("UDI ZIP 必须与官方校验值一致");
    }
    if ((kind === "observation" || kind === "coverage") && !source.scope) {
      throw new Error("医保批次须声明原发文或索引统计范围");
    }
    await stage(client, batch, kind, signal);
    return kind;
  } finally {
    client.release();
  }
}
