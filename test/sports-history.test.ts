import assert from "node:assert/strict";
import { test } from "node:test";
import { createApplicationApp } from "../src/application/app.ts";
import { httpBase } from "./catalog-integration.ts";
import { testDatabase } from "./postgres.ts";

test("运动医学专题保留联合采购正式名称，接续信息公示不视为中选", async (t) => {
  const database = await testDatabase(t);
  await database.migrate();
  const role = await database.login("orth_application");
  const app = await httpBase(t, createApplicationApp(role.pool));
  const response = await fetch(app + "/api/v1/procurement?category=运动医学");
  assert.equal(response.status, 200);
  const { events, prices } = await response.json();
  const award = events.find((event: { event_type: string }) => event.event_type === "official_award");
  assert.equal(award?.round_id, "GH-HD2023-1");
  assert.equal(award.round_title, "国家组织人工晶体类及运动医学类医用耗材集中带量采购");
  assert.equal(award.announced_on, "2023-12-13");
  assert.equal(award.evidence.attachments.length, 2);
  for (const type of ["submission", "provisional_award", "agreement_signing"]) {
    assert.equal(events.find((event: { event_type: string; round_id: string }) =>
      event.event_type === type && event.round_id === award.round_id)?.price_disclosure, "not_disclosed");
  }
  const progress = events.filter((event: { round_id: string }) => event.round_id === "national-spine-lens-sports-renewal-2026");
  assert.ok(progress.length >= 3);
  assert.ok(progress.every((event: { price_disclosure: string }) => event.price_disclosure === "not_disclosed"));
  assert.deepEqual(prices, []);
  const supplement = events.find((event: { event_id: string }) => event.event_id === "sports-jiangsu-supplement-2025");
  assert.equal(supplement.effective_to, "2026-06-01");
  assert.match(supplement.evidence.execution_end_basis, /〔2024〕81号/);
  const page = await (await fetch(app + "/procurement?category=运动医学")).text();
  assert.match(page, /运动医学采购历史/);
  assert.match(page, /\/catalog\/quotes\?round_id=GH-HD2023-1/);
});

test("运动医学采价保留原表金额口径，不将晶体、数量或异证规格挂成部件价", async () => {
  const { readNationalSportsRow, readRegionalSportsRow } = await import("../src/sports-award.ts");
  const header = { number: 1, cells: ["产品类别序号", "申报产品类别", "竞价单元", "申报企业名称", "医疗器械人", "申报产品类别中选价格（元）"] };
  const row = { number: 1149, cells: ["31", "异种骨", "A", "上海骁博科技发展有限公司", "上海骁博科技发展有限公司", "217元/(1cm³)"] };
  const national = readNationalSportsRow("supply", header, row);
  assert.deepEqual([national.amount, national.effective_from, national.source.price_cell,
    national.source.sports_award?.unit, national.source.sports_award?.pack_quantity],
  ["217.00", null, "F1149", "元/1 cm³", null]);
  assert.throws(() => readNationalSportsRow("supply", header, { ...row, cells: ["11", "混合型粘弹剂", ...row.cells.slice(2)] }), /运动医学/);

  const cells = [
    "row", "app", "长春圣博玛生物材料有限公司", "PEEK带线锚钉（1根缝线）", "part", "聚醚醚酮带线锚钉542",
    "registration-id", "聚醚醚酮带线锚钉", "长春圣博玛生物材料有限公司", "国械注准20223130944", "", "", "招标范围内-中选", "990"
  ];
  const regionalHeader = { number: 3, cells: [
    "主键唯一标识", "申报企业编号", "申报企业", "产品类别", "部件编号\n（部件唯一标识）", "部件产品名称", "注册证ID",
    "注册证名称", "医疗器械注册人", "注册证号", "旧版注册证号", "毫升/立方厘米", "是否中选部件", "中选部件价格"
  ] };
  const spec = { number: 11, cells: ["spec", "part", "", "", "C1", "", "", "", "", "", "", "", "5.5mm", "M1", "", cells[9], ""] };
  const foreign = { number: 12, cells: spec.cells.map((value, i) => i === 15 ? "国械注准20223130945" : value) };
  const regional = readRegionalSportsRow("shenzhen", regionalHeader, { number: 4, cells }, [spec, foreign]);
  assert.deepEqual([regional.amount, regional.source.price_cell, regional.effective_from,
    regional.source.sports_award?.unit, regional.source.sports_award?.configurations.map(item => item.row_number)],
  ["990.00", "N4", "2024-05-31", "元", [11]]);
  assert.throws(() => readRegionalSportsRow("shenzhen",
    { ...regionalHeader, cells: regionalHeader.cells.map((value, i) => i === 13 ? "协议采购量" : value) },
    { number: 4, cells }, [spec]), /中选部件价格/);
});

test("运动医学档案区分采购规则单位、规格包装及部件价格口径", async () => {
  const { sportsConfigurationPackage, sportsPricingRule } = await import("../src/sports-procurement.ts");
  assert.deepEqual(sportsPricingRule("修复用缝线（超高分子量聚乙烯）"), { page: 68, unit: "元/根" });
  assert.deepEqual(sportsPricingRule("半月板修复缝合耗材（一体式）"), { page: 69, unit: "元/个" });
  assert.equal(sportsPricingRule("半月板修复缝合耗材（分体式）-施钉器"), null);
  assert.equal(sportsConfigurationPackage("2号Ultrabraid缝线和缝针，38”，10个/盒"), "10个/盒");
  assert.equal(sportsConfigurationPackage("4*21*24mm,2cm³,1个"), null);
});
