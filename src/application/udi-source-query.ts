import express from "express";
import type { Pool } from "pg";
import type { UdiSourceItem, UdiSourceLookup } from "../../contracts/udi-source-v1.d.ts";
import { udiArchiveIdentifier, udiIdentifier } from "../udi-mapping.ts";

import { lookupUdiSourceAssociations } from "./udi-source-associations.ts";

export function createUdiSourceQueryRouter(pool: Pool) {
  const router = express.Router();
  router.get("/associations", (req, res) => lookupUdiSourceAssociations(pool, req, res));
  router.get("/lookup", async (req, res) => {
    const { di, scope } = req.query;
    if ((scope !== "sample" && scope !== "production") || typeof di !== "string" || !(scope === "sample" ? udiIdentifier : udiArchiveIdentifier).test(di)) {
      res.status(400).json({ error: "invalid_udi_source_query" });
      return;
    }
    const published = scope === "sample" ? `
      SELECT record_key, system_id, business, correction_order, reported_insurance,
        CASE WHEN business->>'di' = $1 THEN 'device' ELSE 'package' END AS matched_kind
      FROM orth_catalog.udi_source_sample_v1
      WHERE business->>'di' = $1 OR (business->'packages') @> jsonb_build_array(jsonb_build_object('di', $1::text))
    ` : "SELECT * FROM orth_catalog.udi_production_lookup($1)";
    const { rows: [row] } = await pool.query<{ release_id: string | null;
      items: (Omit<UdiSourceItem, "reported_nhsa_27"> & { reported_insurance: string })[] }>(`
      SELECT (SELECT release_id FROM orth_catalog.udi_source_head_v1 WHERE scope = $2),
        coalesce(jsonb_agg(to_jsonb(hit) ORDER BY hit.record_key), '[]'::jsonb) AS items
      FROM (
        SELECT record_key, system_id, business AS device, correction_order, reported_insurance,
          $1::text AS matched_di, matched_kind FROM (${published}) published
      ) AS hit
    `, [di, scope]);
    const items = row.items.map(({ reported_insurance, ...item }) => ({
      ...item,
      reported_nhsa_27: [...new Set(reported_insurance.split(/[\s,，;；、]+/u).filter(value => /^C\d{26}$/.test(value)))]
    }));
    res.json({
      contract_version: 1, scope, release_id: row.release_id,
      status: items.length === 1 ? "matched" : items.length ? "ambiguous" : "not_found",
      items
    } satisfies UdiSourceLookup<typeof scope>);
  });
  return router;
}
