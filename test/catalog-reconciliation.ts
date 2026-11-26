import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import type { Pool } from "pg";
import { read, utils } from "xlsx";

type Cells = Record<string, string | number | boolean>;

export async function verifyWorkbookRows(pool: Pool, replayId: string, original: Buffer) {
  for (const [sheet, codeColumn, total, uniqueCodes] of [
    ["系统表", "B", 27_757, 5_996],
    ["产品表", "C", 7_814, 7_814],
    ["规格型号表", "A", 233_369, 233_369]
  ] as const) {
    const worksheet = read(original, { sheets: sheet, dense: true, cellHTML: false }).Sheets[sheet];
    const contents = worksheet["!data"]!;
    assert.equal(utils.decode_range(worksheet["!ref"]!).e.r, total);
    const identifiers = new Set<string>();
    const awarded = new Set<string>();
    for (let from = 2; from <= total + 1; from += 2_000) {
      const until = Math.min(from + 2_000, total + 2);
      const { rows } = await pool.query<{ row_number: number; value: string | null; original_cells: Cells;
        disposition: string; reason: string | null }>(`
        SELECT row_number, value, original_cells, disposition, reason FROM orth_governance.catalog_replay_row
        WHERE replay_id = $1 AND sheet_name = $2 AND row_number >= $3 AND row_number < $4
        ORDER BY row_number
      `, [replayId, sheet, from, until]);
      assert.equal(rows.length, until - from, sheet + " 第 " + from + " 行起");
      for (const [index, row] of rows.entries()) {
        const rowNumber = from + index;
        const cells: Cells = {};
        for (const [column, cell] of (contents[rowNumber - 1] ?? []).entries()) {
          const value = cell?.f ? "=" + cell.f : cell?.v;
          if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
            cells[utils.encode_col(column)] = value;
          }
        }
        const sourceId = cells[codeColumn];
        assert.equal(row.row_number, rowNumber, sheet);
        assert.deepEqual(row.original_cells, cells, sheet + " 第 " + rowNumber + " 行");
        const id = typeof sourceId === "string" && sourceId.trim() ? sourceId : null;
        assert.equal(row.value, id);
        if (id) {
          identifiers.add(id);
          if (sheet === "系统表" && cells.I === "是") awarded.add(id);
        }
        if (row.disposition !== "pending_review") assert.ok(row.reason, sheet + " 第 " + rowNumber + " 行");
      }
    }
    assert.equal(identifiers.size, uniqueCodes, sheet);
    if (sheet === "系统表") assert.equal(awarded.size, 1_078);
  }

  // Validate every staged relationship against both original workbook rows.
  const { rows: [check] } = await pool.query(`
    WITH candidates AS NOT MATERIALIZED (
      SELECT kind, value, snapshot FROM orth_governance.catalog_candidate WHERE replay_id = $1
    ), members AS (
      SELECT system.value AS code, member->'component'->>'value' AS component,
             (member->'evidence'->>'row_number')::int AS row_number
      FROM candidates AS system
      CROSS JOIN LATERAL jsonb_array_elements(system.snapshot->'members') AS member
      WHERE system.kind = 'system'
    ), specifications AS (
      SELECT value AS code, snapshot#>>'{component,value}' AS component, (snapshot#>>'{evidence,row_number}')::int AS row_number
      FROM candidates WHERE kind = 'product_spec' AND snapshot#>>'{component,value}' IS NOT NULL
    )
    SELECT
      (SELECT count(*)::int FROM members) AS member_count,
      (SELECT count(*)::int FROM specifications) AS specification_count,
      (SELECT count(*)::int FROM members AS link
       WHERE NOT EXISTS (
         SELECT FROM orth_governance.catalog_replay_row AS listing
         JOIN candidates AS component ON component.kind = 'component' AND component.value = link.component
         JOIN orth_governance.catalog_replay_row AS product ON product.replay_id = $1
           AND product.sheet_name = '产品表' AND product.value = link.component
           AND product.row_number = (component.snapshot#>>'{evidence,row_number}')::int
         WHERE listing.replay_id = $1 AND listing.sheet_name = '系统表' AND listing.row_number = link.row_number
           AND listing.original_cells->>'B' = link.code AND listing.original_cells->>'K' = link.component
           AND product.original_cells->>'C' = link.component
       )) AS member_mismatches,
      (SELECT count(*)::int FROM specifications AS link
       WHERE NOT EXISTS (
         SELECT FROM orth_governance.catalog_replay_row AS specification
         JOIN candidates AS component ON component.kind = 'component' AND component.value = link.component
         JOIN orth_governance.catalog_replay_row AS product ON product.replay_id = $1
           AND product.sheet_name = '产品表' AND product.value = link.component
           AND product.row_number = (component.snapshot#>>'{evidence,row_number}')::int
         WHERE specification.replay_id = $1 AND specification.sheet_name = '规格型号表' AND specification.row_number = link.row_number
           AND specification.original_cells->>'A' = link.code AND specification.original_cells->>'B' = link.component
           AND product.original_cells->>'C' = link.component
       )) AS specification_mismatches
  `, [replayId]);
  assert.ok(check.member_count > 0 && check.specification_count > 0);
  assert.equal(check.member_mismatches, 0);
  assert.equal(check.specification_mismatches, 0);
  console.log(`湖北 268,940 行逐行对账，${check.member_count} 条系统部件与 ${check.specification_count} 条品规部件关联回查原行。`);
}

export async function verifyAwardRows(pool: Pool, replayId: string, original: Buffer) {
  const { window } = new JSDOM(original.toString("utf8"));
  const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
  const withoutWhitespace = (cell: string) => cell.replace(/\s+/g, "");
  const sourceRows = [...window.document.querySelectorAll("tr")].slice(1)
    .map(row => [...row.cells].map(cell => normalize(cell.textContent ?? "")));
  window.close();

  const { rows: availableSystems } = await pool.query<{ value: string; cells: Cells }>(`
    SELECT candidate.value, listing.original_cells AS cells
    FROM orth_governance.catalog_candidate AS candidate
    JOIN orth_governance.catalog_replay_row AS listing ON listing.replay_id = candidate.replay_id
      AND listing.sheet_name = '系统表' AND listing.row_number = (candidate.snapshot#>>'{evidence,row_number}')::int
    WHERE candidate.replay_id = $1 AND candidate.kind = 'system' AND candidate.snapshot#>>'{status,kind}' = 'awarded'
  `, [replayId]);
  const { rows: staged } = await pool.query<{ row_number: number; original_cells: Record<string, string>;
    matched_system_codes: string[] }>(`
    SELECT row_number, original_cells, matched_system_codes
    FROM orth_governance.catalog_replay_row
    WHERE replay_id = $1 AND sheet_name = '附件中选结果表' ORDER BY row_number
  `, [replayId]);

  assert.equal(sourceRows.length, 167);
  assert.equal(staged.length, sourceRows.length);
  const unmatched: string[] = [];
  let linkedSystems = 0;
  for (const [index, source] of sourceRows.entries()) {
    const { row_number, original_cells, matched_system_codes } = staged[index];
    assert.equal(row_number, index + 2);
    assert.deepEqual(Array.from("ABCDEFGH", column => withoutWhitespace(original_cells[column])),
      source.map(withoutWhitespace), "天津原表第 " + row_number + " 行");
    const [, title, , , applicant, , amount] = source;
    const category = title.replace(/髋关节产品系统$|产品系统$/, "");
    const expected = availableSystems.filter(({ cells }) => {
      const sourceCategory = cells.D || (cells.C === "初次半髋" || cells.C === "初次单髁" ? cells.C.slice(2) : "");
      return cells.I === "是" && String(cells.H).trim() === applicant &&
        String(sourceCategory).trim() === category && Number(cells.J) === Number(amount);
    }).map(({ value }) => value).sort();
    assert.deepEqual(matched_system_codes, expected, "天津报价 G" + row_number + " 的中选系统");
    if (!expected.length) unmatched.push("G" + row_number);
    linkedSystems += expected.length;
  }
  assert.deepEqual(unmatched, ["G24", "G63", "G167"]);
  console.log(`天津 167 条原价逐格对账，其中 164 条报价的 ${linkedSystems} 项中选系统关联核对企业、类别、金额和中选标记。`);
}
