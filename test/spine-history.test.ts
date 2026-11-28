import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { awardTableBytes, extractCandidate, parseImportManifest, preflightSpineAward } from "../src/price-import.ts";

function load(name: string) {
  return JSON.parse(readFileSync("samples/spine-" + name + ".json", "utf8"));
}

test("脊柱国采首轮按正式表列发布组套类别金额，保留部件缺项和骨水泥包装口径", () => {
  const original = gunzipSync(readFileSync("samples/spine-national-award.html.gz"));
  const source = load("national-award");
  function price(row_number: number) {
    const manifest = parseImportManifest({ ...source, row_number });
    return extractCandidate(manifest, awardTableBytes(manifest.source, original));
  }
  const first = price(2);
  assert.equal(first.amount, "3972.00");
  assert.equal(first.effective_from, null);
  assert.equal(first.source.price_cell, "F2");
  assert.equal(first.source.spine_award?.unit, "元/套");
  assert.equal(first.source.spine_award?.subject_kind, "kit_category");
  assert.equal(price(232).source.spine_award?.qualification, "不含融合器");
  assert.equal(price(233).source.spine_award?.qualification, "不含融合器,横连接");
  const cement = price(509);
  assert.equal(cement.amount, "488.00");
  assert.equal(cement.source.spine_award?.unit, "元/包");
  assert.equal(cement.source.spine_award?.qualification, "22.5g");
  assert.equal(cement.service_fee_basis, "骨水泥无伴随服务费");
  assert.throws(() => price(522), /有效|明细/);
});

test("北京组套 H/I 与部件 M 同时保留来源单元格、计价对象和服务费", () => {
  const systems = readFileSync("samples/spine-beijing-systems.xlsx");
  const template = load("beijing-systems");
  const included = extractCandidate(parseImportManifest(template), systems);
  const excluded = extractCandidate(parseImportManifest({
    ...template, spine_price_column: "I", service_fee_basis: "不含伴随服务费"
  }), systems);
  assert.deepEqual([included.amount, included.source.price_cell, included.service_fee_basis], ["4538.00", "H2", "含伴随服务费"]);
  assert.deepEqual([excluded.amount, excluded.source.price_cell, excluded.service_fee_basis], ["4458.00", "I2", "不含伴随服务费"]);
  assert.notEqual(included.price_id, excluded.price_id);
  assert.equal(included.source.spine_award?.subject_code, "GH0501000001");
  assert.throws(() => extractCandidate(parseImportManifest({ ...template, row_number: 737 }), systems), /包装规格/);
  const components = readFileSync("samples/spine-beijing-components.xlsx");
  const componentTemplate = load("beijing-components");
  const component = extractCandidate(parseImportManifest(componentTemplate), components);
  assert.deepEqual([component.amount, component.source.price_cell, component.source.spine_award?.subject_kind,
    component.source.spine_award?.unit, component.source.spine_award?.parent_system_code,
    component.service_fee_basis], ["674.00", "M2", "component", "元/个", "GH0501000001", "不含组套伴随服务费"]);
  const cement = extractCandidate(parseImportManifest({ ...componentTemplate, row_number: 8530 }), components);
  assert.deepEqual([cement.amount, cement.source.spine_award?.unit, cement.source.spine_award?.qualification], ["249.50", "元/包", "10g/包"]);
  assert.throws(() => parseImportManifest({ ...componentTemplate, attachment_url: "https://example.com/parts.xlsx" }), /已核验/);
});

test("脊柱原件预检完整区分空行、原表非当前范围及正式候选", () => {
  const components = readFileSync("samples/spine-beijing-components.xlsx");
  const { candidates, excluded, emptyRows } = preflightSpineAward(parseImportManifest(load("beijing-components")), components);
  assert.deepEqual([candidates.length, excluded.length, emptyRows], [7302, 1242, 0]);
  assert.ok(excluded.every(row => row.reason.includes("不是当前系统的中选部件价")));
  assert.equal(new Set(candidates.map(row => row.price_id)).size, candidates.length);
  assert.throws(() => preflightSpineAward(parseImportManifest(load("beijing-components")), Buffer.from("different")), /SHA-256/);
});
