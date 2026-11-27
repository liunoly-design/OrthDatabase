import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import type { CatalogFixture } from "../contracts/catalog-v1.d.ts";

export const sample: CatalogFixture = JSON.parse(await readFile(new URL("../samples/joint-catalog-v1.json", import.meta.url), "utf8"));
export const replay = sample.systems[0].evidence.sha256;
export const review = "b".repeat(64);

export interface SourceRow {
  sheet_name: string;
  row_number: number;
  kind: "component" | "product_spec";
  value: string;
  original_cells: Record<string, string | number | boolean>;
}
const company = "天津正天医疗器械有限公司";

// Fixed public cells of the version referenced by the published fixture.
export const sourceRows: SourceRow[] = [
  { sheet_name: "产品表", row_number: 5840, kind: "component", value: "cc20e421-0a13-11ea-99e3-fa163e0a8baf",
    original_cells: { B: company, F: "髋关节假体", G: company, H: "国械注准20173130995", J: "髋关节" } },
  { sheet_name: "产品表", row_number: 1009, kind: "component", value: "0e2a4ca3-da00-11e9-953f-fa163e0a8baf",
    original_cells: { B: company, F: "人工髋关节假体", G: company, H: "国械注准20183130522", J: "配件" } },
  { sheet_name: "规格型号表", row_number: 99454, kind: "product_spec", value: "7d1c83c1-da96-11e9-953f-fa163e0a8baf",
    original_cells: { F: "C03440210701011018840000657", H: "03-骨科材料", I: "44-初次髋关节", J: "02-一体式股骨柄",
      Q: "国械注准20173130995" } }
];

export async function seedWebCatalog(owner: Pool, rows = sourceRows, skipPrices: string[] = []) {
  await owner.query(`
    INSERT INTO orth_governance.catalog_replay (replay_id, parser_version, evidence_version, scope, supply_source, award_source)
    VALUES ($1, 'joint-catalog-xlsx/1', $1, '{}', jsonb_build_object('sha256', $1::text), '{}')
  `, [replay]);
  await owner.query(`
    INSERT INTO orth_governance.catalog_review
      (review_id, replay_id, items, submitted_by, reviewed_at, reviewed_by, published_at, published_by)
    SELECT $1, $2, jsonb_agg(jsonb_build_object('kind', kind, 'value', fact#>>'{key,value}')),
      'test', now(), 'test', now(), 'test'
    FROM (SELECT 'system' AS kind, jsonb_array_elements($3::jsonb->'systems') AS fact UNION ALL
      SELECT 'component', jsonb_array_elements($3::jsonb->'components') UNION ALL
      SELECT 'product_spec', jsonb_array_elements($3::jsonb->'specifications')) AS facts
  `, [review, replay, JSON.stringify(sample)]);
  for (const [kind, records] of [["system", sample.systems], ["component", sample.components], ["product_spec", sample.specifications]] as const) {
    await owner.query(`
      INSERT INTO orth_catalog.catalog_fact (kind, namespace, value, snapshot, review_id)
      SELECT $2, fact#>>'{key,namespace}', fact#>>'{key,value}', fact, $3
      FROM jsonb_array_elements($1::jsonb) AS facts(fact)
    `, [JSON.stringify(records), kind, review]);
  }
  await owner.query(`
    INSERT INTO orth_governance.catalog_replay_row
      (replay_id, sheet_name, row_number, kind, value, original_cells, disposition)
    SELECT $1, sheet_name, row_number, kind, value, original_cells, 'pending_review'
    FROM jsonb_to_recordset($2) AS r(sheet_name text, row_number int, kind text, value text, original_cells jsonb)
  `, [replay, JSON.stringify(rows)]);

  for (const price of sample.prices) {
    if (skipPrices.includes(price.price_id)) continue;
    if (price.subject_kind === "kit_category") {
      await owner.query(`
        INSERT INTO orth_governance.import_candidate
          (price_id, source_price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source,
           original_rows, reviewed_by, reviewed_at)
        VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$8,'[]','test',now())
      `, [price.price_id, price.amount, price.product_system, price.applicant, price.region, price.effective_from,
        price.service_fee_basis, price.source]);
      assert.equal((await owner.query("SELECT orth_catalog.publish_price($1, 'test') AS published", [price.price_id])).rows[0].published, true);
    } else if (price.subject_kind === "component") {
      const { contract_version, currency, subject_kind, ...original } = price;
      await owner.query("INSERT INTO orth_catalog.component_price (price_id, snapshot) VALUES ($1,$2)", [price.price_id, original]);
    }
  }
}
