import assert from "node:assert/strict";

const app = new URL(process.env.ORTH_APPLICATION_API_ORIGIN);
assert.equal(app.origin, "http://127.0.0.1:45671");
async function request(path, label, filters = {}) {
  const url = new URL(path, app);
  url.search = new URLSearchParams(filters);
  console.log(JSON.stringify({ label, path: url.pathname, filters }));
  const response = await fetch(url);
  assert.equal(response.status, 200);
  return response.json();
}
const prices = "/api/v1/prices";
const q = "天津正天";
const page = await request(prices, "chinese_fuzzy", { q });
assert.ok(page.next_cursor);
await request(prices, "cursor", { q, after: page.next_cursor });
await request(prices, "multi_filters", {
  q: "髋关节", region: "湖南省", round_id: "GH-HD2024-1", published_group: "扩容组 2"
});
await request("/api/v1/catalog/search", "exact_code", { di: "00000000000463" });
await request(prices, "no_match", { q: "不存在的容量测试企业" });
