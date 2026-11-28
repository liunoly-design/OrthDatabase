import assert from "node:assert/strict";
import { test } from "node:test";
import { createApplicationApp } from "../src/application/app.ts";
import { httpBase } from "./catalog-integration.ts";
import { testDatabase } from "./postgres.ts";

test("创伤历史保留两个原始联盟、共同接续和新接续进度的公开边界", async (t) => {
  const database = await testDatabase(t);
  await database.migrate();
  const application = await database.login("orth_application");
  const app = await httpBase(t, createApplicationApp(application.pool));
  const response = await fetch(app + "/api/v1/procurement?category=骨科创伤");
  assert.equal(response.status, 200);
  const { events } = await response.json();
  assert.deepEqual([...new Set(events.map((event: { round_id: string }) => event.round_id))].sort(),
    ["LH-HD2023-12", "trauma-henan-alliance-2021", "trauma-jjj-3n-2022", "trauma-jjj-renewal-2026"]);
  const joint = events.find((event: { event_id: string }) => event.event_id === "trauma-renewal-hubei");
  assert.deepEqual(joint.evidence.predecessor_rounds.map((row: { round_id: string }) => row.round_id),
    ["trauma-henan-alliance-2021", "trauma-jjj-3n-2022"]);
  assert.match(joint.evidence.predecessor_rounds[0].evidence.url, /hbyxjzcg.cn.*\.pdf$/);
  const next = events.find((event: { event_id: string }) => event.event_id === "trauma-renewal-beijing-reporting");
  assert.equal(next.event_type, "historical_data_reporting");
  assert.equal(next.price_disclosure, "not_disclosed");
  assert.deepEqual(events.filter((event: { event_type: string }) => event.event_type === "demand_reporting")
    .map((event: { region: string; price_disclosure: string }) => [event.region, event.price_disclosure]).sort(),
  [["内蒙古自治区", "not_disclosed"], ["四川省", "not_disclosed"]]);
});

test("创伤部件预检只接受正式中选的原表部件价，并保留原列伴随服务", async () => {
  const { readTraumaRenewalRow } = await import("../src/trauma-award.ts");
  const { renewal, product } = traumaRows();
  const candidate = readTraumaRenewalRow(renewal, product);
  assert.deepEqual([candidate.amount, candidate.source.price_cell, candidate.source.trauma_award?.bundled_amount,
    candidate.source.trauma_award?.service_amount, candidate.source.trauma_award?.specification_code],
  ["321.00", "Y31", "518.00", "197.00", "C03110408003010092740000123"]);
  renewal.cells[22] = "招标范围内-未投标";
  assert.throws(() => readTraumaRenewalRow(renewal, product), /中选/);
});

function traumaRows() {
  const renewal = { number: 31, cells: Array<string>(26).fill("") };
  const product = { number: 4, cells: Array<string>(28).fill("") };
  Object.assign(renewal.cells, { 0: "锁定接骨板", 1: "002bf81d-f984-11ea-bf70-fa163e0a8baf",
    2: "C03110408003010092740000123", 5: "肱骨接骨板", 7: "03-钛合金", 9: "6孔", 10: "A",
    12: "国械注准20193131022", 22: "招标范围内-中选", 23: "518", 24: "321", 25: "197" });
  Object.assign(product.cells, { 1: "北京市富乐科技开发有限公司", 2: "北京市富乐科技开发有限公司",
    3: renewal.cells[1], 5: "锁定加压接骨板（含万向）", 11: renewal.cells[12], 24: renewal.cells[22],
    25: renewal.cells[23], 26: renewal.cells[24], 27: renewal.cells[25] });
  return { renewal, product };
}
