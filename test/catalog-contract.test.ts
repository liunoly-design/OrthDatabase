import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { read } from "xlsx";
import type { CatalogFixture, CatalogKey, CatalogPrice } from "../contracts/catalog-v1.d.ts";
import { extractCandidate, parseImportManifest } from "../src/price-import.ts";

const sample = (name: string) => JSON.parse(readFileSync(new URL(`../samples/${name}`, import.meta.url), "utf8"));
const fixture: CatalogFixture = sample("joint-catalog-v1.json");
const sameKey = (left: CatalogKey, right: CatalogKey) =>
  left.namespace === right.namespace && left.value === right.value;
const price = (id: string): CatalogPrice => {
  const found = fixture.prices.find(entry => entry.price_id === id);
  assert.ok(found, id);
  return found;
};

test("同一国采类别价关联八个具体系统，系统及组成均可回查官方行", () => {
  const id = "aj_f627116755ca95eb79f372547034d66a";
  const award = price(id);
  assert.equal(award.subject_kind, "kit_category");
  assert.equal(award.amount, "5896.00");
  assert.equal(award.unit, "元/套");
  assert.equal(award.source.price_cell, "G2");
  const systems = fixture.systems.filter(system => system.price_links.some(link => link.price_id === id));
  assert.deepEqual(systems.map(system => system.key.value), [
    "GH0101003122", "GH0101003123", "GH0101003124", "GH0101003125",
    "GH0101003126", "GH0101003127", "GH0101003128", "GH0101003129"
  ]);
  for (const system of systems) {
    assert.equal(system.status.kind, "awarded");
    assert.equal(system.evidence.sheet_name, "系统表");
    assert.equal(system.price_links[0].evidence.price_cell, `J${system.evidence.row_number}`);
    for (const member of system.members) {
      assert.ok(fixture.components.some(component => sameKey(component.key, member.component)));
      assert.ok(member.evidence.cells.includes(`K${member.evidence.row_number}`));
    }
  }
});

test("品规可回查股骨柄部件价，金额、单位和原文保持部件证据口径", () => {
  const componentPrice = price("cp_hb_gh_hd2024_1_9734");
  assert.equal(componentPrice.subject_kind, "component");
  assert.equal(componentPrice.amount, "2600.00");
  assert.equal(componentPrice.unit, null);
  assert.equal(componentPrice.effective_from, null);
  assert.ok(componentPrice.evidence.some(evidence => "price_cell" in evidence && evidence.price_cell === "AA9734"));
  const component = fixture.components.find(entry => sameKey(entry.key, componentPrice.component));
  assert.ok(component);
  assert.ok(component.price_ids.includes(componentPrice.price_id));
  assert.ok(component.identifiers.some(identifier => identifier.scheme === "registration_number" &&
    identifier.value === "国械注准20173130995"));
  const spec = fixture.specifications.find(entry => entry.model === "GB-6" && entry.specification === "125mm");
  assert.ok(spec?.component && sameKey(spec.component, componentPrice.component));
  assert.ok(spec.evidence.cells.includes("A99456"));
  assert.deepEqual(spec.price_ids, []);
});

test("无系统关联的原价、未中选系统和无独立价的配件分别表达", () => {
  const unmatched = fixture.prices.find(entry => entry.subject_kind === "kit_category" && entry.source.price_cell === "G24");
  assert.ok(unmatched);
  assert.equal(unmatched.amount, "5900.00");
  assert.equal(fixture.systems.some(system => system.price_links.some(link => link.price_id === unmatched.price_id)), false);
  assert.ok(fixture.systems.some(system => system.status.kind === "not_awarded" && system.status.source_text === "否"));
  const system = fixture.systems.find(entry => entry.key.value === "GH0101003129");
  const accessory = system?.members.find(member => member.accessory && member.status.kind === "outside_scope");
  assert.ok(accessory);
  assert.deepEqual(fixture.components.find(entry => sameKey(entry.key, accessory.component))?.price_ids, []);
  const standalone = price("cp_sz_gh_hd2021_1_5885");
  assert.equal(standalone.subject_kind, "component");
  assert.ok(fixture.components.some(entry => sameKey(entry.key, standalone.component) &&
    entry.price_ids.includes(standalone.price_id)));
  assert.equal(fixture.systems.some(entry => entry.members.some(member => sameKey(member.component, standalone.component))), false);
});

test("旧湖南价格与国家类别价使用各自原编码和证据", () => {
  const legacy = sample("hunan-joint-results.published.json");
  const retained = price("aj_8ccf6bc8657afcaaa14a3a3e901056fc");
  assert.deepEqual(retained, legacy);
  assert.equal(retained.subject_kind, "kit_category");
  assert.equal(retained.region, "湖南省");
  assert.equal(retained.source.price_cell, "G5");
  assert.equal(fixture.legacy_price_path, `/prices/${retained.price_id}`);
});

test("国家报价样例的金额、企业和类别与留档官方价格表逐格一致", () => {
  const bytes = gunzipSync(readFileSync(new URL("../samples/national-joint-results.html.gz", import.meta.url)));
  for (const entry of fixture.prices) {
    if (entry.subject_kind !== "kit_category" || entry.source.attachment_format !== "html") continue;
    const input = parseImportManifest({
      ...entry.source,
      region: entry.region,
      effective_from: entry.effective_from,
      service_fee_basis: entry.service_fee_basis
    });
    const imported = extractCandidate(input, bytes);
    assert.equal(imported.source_price_id, entry.price_id);
    assert.equal(imported.product_system, entry.product_system);
    assert.equal(imported.applicant, entry.applicant);
    assert.equal(imported.amount, entry.amount);
  }
});

const supply = process.env.ORTH_TEST_SUPPLY_WORKBOOK;
test("回放官方供应清单复核所有样例系统、组成、部件和品规的原表位置", { skip: !supply }, () => {
  const bytes = readFileSync(supply!);
  const workbook = read(bytes, { dense: true, cellHTML: false });
  const digest = createHash("sha256").update(bytes).digest("hex");
  const sourceRow = (evidence: CatalogFixture["systems"][number]["evidence"]) => {
    assert.equal(evidence.sha256, digest);
    return workbook.Sheets[evidence.sheet_name]["!data"]![evidence.row_number - 1]!;
  };
  const memberRows = new Map(fixture.systems.map(system => [system.key.value, [] as [number, unknown][]]));
  for (const [index, row] of workbook.Sheets["系统表"]["!data"]!.entries()) {
    const key = String(row?.[1]?.v ?? "").trim();
    memberRows.get(key)?.push([index + 1, row?.[10]?.v]);
  }
  for (const system of fixture.systems) {
    const row = sourceRow(system.evidence);
    assert.equal(row[1]?.v, system.key.value);
    assert.equal(row[5]?.v, system.name);
    assert.equal(row[8]?.v, system.status.source_text);
    assert.deepEqual(system.members.map(member => [member.evidence.row_number, member.component.value]),
      memberRows.get(system.key.value));
    for (const member of system.members) {
      const memberRow = sourceRow(member.evidence);
      assert.equal(memberRow[1]?.v, system.key.value);
      assert.equal(memberRow[10]?.v, member.component.value);
      assert.equal(memberRow[25]?.v ?? null, member.status.source_text);
      assert.equal(memberRow[18]?.v, member.role);
      assert.equal(memberRow[23]?.v, member.accessory ? "是" : "否");
    }
  }
  for (const component of fixture.components.filter(entry => entry.scope.source_region === "湖北省")) {
    const row = sourceRow(component.evidence);
    assert.equal(row[2]?.v, component.key.value);
    for (const identifier of component.identifiers) {
      assert.ok([row[7]?.v, row[8]?.v].includes(identifier.value));
    }
  }
  for (const specification of fixture.specifications) {
    const row = sourceRow(specification.evidence);
    assert.equal(row[0]?.v, specification.key.value);
    assert.equal(row[1]?.v, specification.component?.value);
  }
});
