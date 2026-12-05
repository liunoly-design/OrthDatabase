import express from "express";
import type { Pool } from "pg";
import type { UdiSourceItem, UdiSourceLookup, UdiSourceScope } from "../../contracts/udi-source-v1.d.ts";
import type { UdiSourceAssociationLookup } from "../../contracts/udi-source-association-v1.d.ts";
import { udiArchiveIdentifier, udiIdentifier } from "../udi-mapping.ts";
import { publicSourceAssociation, sourceAssociations, type AssociationRow } from "./udi-source-associations.ts";
import { authorizeGuestArchive, guestObjectKey } from "./web-guest-access.ts";

type Hit = Omit<UdiSourceItem, "reported_nhsa_27" | "association_status" | "associations"> & {
  aliases: string[];
  reported_insurance: string;
  has_evidence: boolean;
  awaiting_review: boolean;
  associations: AssociationRow[];
};

const sample = `
  SELECT record_key, system_id, ARRAY[system_id] AS aliases, business, correction_order, reported_insurance,
    CASE WHEN business->>'di'=$1 THEN 'device' ELSE 'package' END AS matched_kind
  FROM orth_catalog.udi_source_sample_v1
  WHERE business->>'di'=$1 OR (business->'packages') @> jsonb_build_array(jsonb_build_object('di',$1::text))
`;

const production = `
  SELECT record_key,system_id,ARRAY[system_id,
    orth_catalog.udi_issuer_di_id(business->>'issuer',business->>'di')] AS aliases,
    business,correction_order,reported_insurance,matched_kind
  FROM orth_catalog.udi_production_lookup($1)
`;

const effective = `${production}
  UNION ALL
  SELECT device_key,system_id,ARRAY[system_id,alias_id],business,coalesce(correction_order,0),
    array_to_string(codes,' '),CASE WHEN di=$1 THEN 'device' ELSE 'package' END
  FROM orth_catalog.udi_effective_v1
  WHERE (di=$1 OR (cardinality(package_dis)>0 AND package_dis @> ARRAY[$1::text]))
    AND NOT EXISTS (SELECT FROM orth_catalog.udi_source_head_v1 WHERE scope='production')
`;

export function createUdiSourceQueryRouter(pool: Pool) {
  const router = express.Router();
  router.get(["/lookup", "/associations"], async (req, res) => {
    const { di, scope = "effective" } = req.query;
    if ((scope !== "sample" && scope !== "production" && scope !== "effective") ||
        typeof di !== "string" || !(scope === "sample" ? udiIdentifier : udiArchiveIdentifier).test(di)) {
      res.status(400).json({ error: "invalid_udi_source_query" });
      return;
    }
    const published = scope === "sample" ? sample : scope === "production" ? production : effective;
    const associationScope = scope === "sample" ? "sample" : "production";
    const { rows: [row] } = await pool.query<{ release_id: string | null; items: Hit[] }>(`
      WITH hits AS MATERIALIZED (${published})
      SELECT (SELECT release_id FROM orth_catalog.udi_source_head_v1 WHERE scope=$2),
        coalesce(jsonb_agg(to_jsonb(hit) ORDER BY hit.record_key),'[]') AS items
      FROM (
        SELECT h.record_key,h.system_id,h.aliases,h.business AS device,h.correction_order,h.reported_insurance,
          $1::text AS matched_di,h.matched_kind,
          EXISTS (SELECT FROM orth_catalog.identifier_stream_link_v1 link
                  WHERE $2='production' AND link.system_id=h.system_id AND link.di=h.business->>'di') AS has_evidence,
          $2='production' AND orth_catalog.udi_source_needs_association_review(h.record_key) AS awaiting_review,
          ARRAY(SELECT row_to_json(a) FROM (${sourceAssociations("$2", "h.business->>'di'")}) a
                WHERE a.record_key=h.record_key AND h.matched_kind='device' AND (SELECT count(*) FROM hits)=1
                ORDER BY a.namespace,a.value) AS associations
        FROM hits h
      ) hit
    `, [di, associationScope]);
    const udiKey = (value: string) => guestObjectKey({ kind: "udi", key: { namespace: "nmpa", value } });
    const hit = row.items[0];
    if (hit && !await authorizeGuestArchive(pool, req, res, udiKey(hit.system_id), hit.aliases.map(udiKey))) return;
    const items: UdiSourceItem[] = row.items.map(({ aliases: _aliases, reported_insurance, associations, has_evidence, awaiting_review, ...item }) => {
      const reported = [...new Set(reported_insurance.split(/[\s,，;；、]+/u).filter(value => /^C\d{26}$/.test(value)))];
      return { ...item, reported_nhsa_27: reported, association_status: associations.length || has_evidence
        ? "verified" : reported.length || awaiting_review ? "pending_review" : "unlinked",
        associations: associations.map(publicSourceAssociation) };
    });
    if (req.path === "/associations") {
      res.json({ contract_version: 1, scope, release_id: row.release_id,
        associations: items.flatMap(item => item.matched_kind === "device" ? item.associations : []) } satisfies UdiSourceAssociationLookup);
      return;
    }
    res.json({
      contract_version: 1, scope, release_id: row.release_id,
      status: items.length === 1 ? "matched" : items.length ? "ambiguous" : "not_found",
      items
    } satisfies UdiSourceLookup<UdiSourceScope>);
  });
  return router;
}
