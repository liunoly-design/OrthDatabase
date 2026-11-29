import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

const bundle = async () => (await build({
  entryPoints: ["src/application/web-catalog/index.tsx"], bundle: true, write: false, jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' }
})).outputFiles[0].text;
const script = bundle();
const row = { kind: "product_spec", key: { namespace: "test", value: "148" }, system_id: "hc-test-148",
  name: "GB-6 148 mm", insurance: [], historical_insurance: [], udi_di: [], registration: [],
  national_price: { kind: "unverified", candidates: [] }, price_notes: {} };
const archive = { object: row, status: "unknown", authority_records: { nhsa: [], nmpa: [] },
  certificates: [], enterprise_records: [], materials: [], hospital_records: [], related_components: [], related_specifications: [] };

async function render(data: object, tab: string, path = "/catalog/archive/product_spec/test/148") {
  const { window } = new JSDOM('<main id="catalog-web"></main>', {
    url: "https://catalog.test" + path + "?tab=" + tab, runScripts: "outside-only", pretendToBeVisual: true
  });
  window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

  const computedStyle = window.getComputedStyle.bind(window);
  window.getComputedStyle = element => computedStyle(element);
  window.fetch = async () => new Response(JSON.stringify(data));
  window.eval(await script);
  for (let attempt = 0; attempt < 100 && !window.document.querySelector(".catalog-identity"); attempt++) await setTimeout(20);
  return window;
}

const udiLabels = ["UDI-DI", "编码体系", "产品名称", "型号规格", "包装层级", "包装数量", "最小销售单元中使用数",
  "企业货号或编号", "药监分类编码", "注册证号", "注册人", "注册人统一社会信用代码", "产品标识发布日期", "公开版本", "版本发布日期"];
const fields = (root: ParentNode) => [...root.querySelectorAll(".catalog-field-table tbody tr")].map(item => ({
  label: item.querySelector('th[scope="row"]')?.textContent,
  value: item.querySelector("td")?.textContent,
  linked: !!item.querySelector("a")
}));

test("无 UDI 记录和旧接口缺键仍逐项显示固定字段及上级包装表头", async () => {
  const old = { object: { kind: row.kind, key: row.key, name: row.name, system_id: row.system_id } };
  for (const data of [archive, old]) {
    const window = await render(data, "udi");
    try {
      const panel = window.document.querySelector('[role="tabpanel"][aria-hidden="false"]');
      assert.ok(panel);
      assert.deepEqual(fields(panel).slice(0, 15), udiLabels.map(label => ({ label, value: "—", linked: false })));
      assert.equal(panel.querySelectorAll("thead th").length, 4);
      assert.equal(panel.querySelectorAll("a").length, 0);
    } finally { window.close(); }
  }
});

test("无医保的部件、空医院、空价格和资料仍展示各自固定字段", async () => {
  const old = { object: { ...row, kind: "component" } };
  const expected = {
    insurance: ["当前耗材医保编码", "编码状态", "医保通用名", "医保通用分类", "医保三级分类编码",
      "医保通用名编号", "医保汇总编码", "医保产品名称", "医保耗材企业", "注册备案号", "型号", "规格", "发布批次", "来源",
      "历史医保编码", "编码状态", "停用日", "关联现码"],
    hospital: ["医院名称", "医保定点医疗机构代码", "地方招采平台机构代码", "统一社会信用代码",
      "采购或执行范围", "执行日期", "业务发布主体"],
    procurement: ["国采中选价", "联盟集采价格", "最新省级价格", "最高省级价格", "价格编号", "价格类型", "金额",
      "计价对象", "计价口径", "采购轮次", "发布层级", "原计价单位", "伴随服务费", "执行地区", "执行起日", "执行止日", "适用范围"],
    manufacturer: ["企业名称", "企业角色", "统一社会信用代码", "官网", "公开来源"]
  };
  for (const [tab, labels] of Object.entries(expected)) {
    const window = await render(old, tab);
    try {
      const panel = window.document.querySelector('[role="tabpanel"][aria-hidden="false"]')!;
      assert.deepEqual(fields(panel).slice(0, labels.length), labels.map(label => ({ label, value: "—", linked: false })));
      assert.equal(panel.querySelectorAll("a").length, 0);
    } finally { window.close(); }
  }
  const window = await render(old, "materials");
  try {
    const panel = window.document.querySelector('[role="tabpanel"][aria-hidden="false"]')!;
    assert.deepEqual(fields(panel).map(({ label, value, linked }) => [label, value, linked]), [
      ["说明书", "—", false], ["产品手册", "—", false], ["注册证照片", "—", false], ["注册证档案", "—", false],
      ["集采档案", "查看", true], ["UDI 档案", "查看", true], ["医保档案", "查看", true],
      ["厂家档案", "查看", true], ["医院档案", "查看", true], ["对应部件", "—", false], ["对应品规", "—", false]
    ]);
    assert.equal(panel.querySelector('a[href*="entities/registration"]'), null);
    const certificates = fields(window.document.querySelector(".catalog-certificate")!);
    assert.deepEqual(certificates.map(({ label, value, linked }) => [label, value, linked]), [
      ["注册证号", "—", false], ["注册证产品名称", "—", false], ["注册人", "—", false], ["证照状态", "—", false],
      ["证书版本", "—", false], ["注册证有效期", "—", false], ["历史证号", "—", false],
      ["关联部件证照", "—", false]
    ]);
    const identifierTables = [...window.document.querySelectorAll(".catalog-identifier-groups table")];
    assert.equal(identifierTables.length, 2);
    for (const table of identifierTables) {
      assert.equal(table.querySelectorAll("thead th").length, 6);
      assert.equal(table.querySelectorAll("tbody tr").length, 4);
      assert.equal(table.querySelector("tbody td")?.textContent, "—");
    }
  } finally { window.close(); }
});

test("旧版记录缺键、0、否和明确不适用分别显示，补一个字段保持原位", async () => {
  const baseUdi = { di: "00000000000001", issuer: "GS1", product_name: "隔离演练", package_quantity: 0,
    model_specification: "148", raw_evidence: "PRIVATE-UDI" };
  const values: ReturnType<typeof fields>[] = [];
  for (const record of [baseUdi, { ...baseUdi, manufacturer_reference: "LOCAL-REF-148" }]) {
    const window = await render({ ...archive, authority_records: { nmpa: [record] } }, "udi");
    try {
      const panel = window.document.querySelector('[role="tabpanel"][aria-hidden="false"]')!;
      values.push(fields(panel));
      assert.equal(panel.textContent?.includes("PRIVATE-UDI"), false);
      assert.equal(panel.querySelector("a"), null);
    } finally { window.close(); }
  }
  assert.equal(values[0].find(field => field.label === "最小销售单元中使用数")?.value, "0");
  assert.equal(values[0].find(field => field.label === "包装数量")?.value, "—");
  assert.deepEqual(values[1], values[0].map(field =>
    field.label === "企业货号或编号" ? { ...field, value: "LOCAL-REF-148" } : field));

  const detail = { price_id: "fixture", amount: "0", category_price: false, tier: "national", subject: "隔离演练" };
  const window = await render(detail, "", "/catalog/quotes/fixture");
  try {
    const projected = new Map(fields(window.document).map(entry => [entry.label, entry.value]));
    assert.equal(projected.get("金额"), "0");
    assert.equal(projected.get("系统类别价"), "否");
    assert.equal(projected.get("联盟"), "不适用");
    assert.equal(projected.get("原计价单位"), "计价单位未披露");
  } finally { window.close(); }
});

test("注册证、厂家和历史医保关联页使用固定字段，缺键不生成链接", async () => {
  for (const [kind, data, labels] of [
    ["enterprise", { kind: "enterprise", name: "企业甲" }, ["企业名称", "企业角色", "统一社会信用代码", "官网", "公开来源"]],
    ["registration", { kind: "registration", number: "证123", source: { title: "登记来源样本", url: "https://official.test/registration" } },
      ["注册证号", "注册证产品名称", "注册人", "证照状态", "证书版本", "注册证有效期", "历史证号", "关联部件证照"]],
    ["insurance", { kind: "insurance", record: { code: "C00000000000000000000000000", status: "historical" } },
      ["历史医保编码", "编码状态", "停用日", "关联现码"]]
  ] as const) {
    const window = await render(data, "", "/catalog/entities/" + kind + "/old");
    try {
      const identity = window.document.querySelector(".catalog-identity")!;
      assert.deepEqual(fields(identity).map(item => item.label), labels);
      assert.equal(identity.querySelectorAll("a").length, 0);
      assert.doesNotMatch(identity.textContent ?? "", /公开登记出处|登记来源样本/);
      assert.equal(window.document.querySelectorAll("thead th").length > 0, true);
    } finally { window.close(); }
  }
});

test("较旧响应保留已发布证号、同 UDI 证号和医保汇总码，待核证号不进入现行编码", async () => {
  const legacy = {
    object: { ...row, registration: ["国械注准123"], insurance: ["C03440110714145018840000011"],
      historical_insurance: ["C03440210701011018840000653"], certificate_name: "已发布证书名称" },
    authority_records: {
      nhsa: [{ code: "C03440110714145018840000011", classification_code: "C0344011071414501884" }],
      nmpa: [{ di: "00000000000001", registration: "国械注准123" }]
    },
    historical_insurance_details: [{ code: "C03440210701011018840000653", status: "historical" }]
  };
  const window = await render(legacy, "insurance");
  try {
    const doc = window.document;
    const cert = doc.querySelector(".catalog-certificate")!;
    assert.equal(fields(cert).find(entry => entry.label === "注册证产品名称")?.value, "已发布证书名称");
    assert.equal(fields(cert).find(entry => entry.label === "注册证号")?.linked, true);
    assert.equal(doc.querySelector('.catalog-identifier-groups section[aria-label="现行编码"]')?.textContent?.includes("国械注准123"), false);
    const current = fields(doc.querySelector('[role="region"][aria-label="现行医保记录"],section[aria-label="现行医保记录"]')!);
    assert.equal(current.find(entry => entry.label === "医保三级分类编码")?.value, "—");
    assert.equal(current.find(entry => entry.label === "医保汇总编码")?.value, "C0344011071414501884");
  } finally { window.close(); }
  const udi = await render(legacy, "udi");
  try {
    assert.equal(fields(udi.document.querySelector('[role="tabpanel"][aria-hidden="false"]')!)
      .find(entry => entry.label === "注册证号")?.value, "国械注准123");
  } finally { udi.close(); }
  const unlinked = await render({ ...legacy, object: { ...legacy.object, registration: undefined } }, "udi");
  try {
    const registration = fields(unlinked.document.querySelector('[role="tabpanel"][aria-hidden="false"]')!)
      .find(entry => entry.label === "注册证号");
    assert.deepEqual(registration, { label: "注册证号", value: "国械注准123", linked: false });
  } finally { unlinked.close(); }
});
