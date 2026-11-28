import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { read, utils, write } from "xlsx";
import { runMonitor } from "../../dist/worker/collection-monitor.js";
import { connect } from "../../dist/worker/database.js";
import { monitoredSource as source } from "../../dist/worker/monitor-source.js";

const [mode, ...extra] = process.argv.slice(2);
assert.ok(["official", "rehearsal-1", "rehearsal-2", "rehearsal-failure"].includes(mode) && extra.length === 0);
assert.equal(process.env.ORTH_ACCEPTANCE_PROFILE, "collection-web-integration");
const url = new URL(process.env.ORTH_WORKER_DATABASE_URL);
const official = mode === "official";
assert.equal(url.host, "127.0.0.1:45660");
assert.equal(url.username, "orth_collection_worker");
assert.equal(url.pathname, official ? "/orth_collection_web_preview" : "/orth_collection_web_rehearsal");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const xls = await readFile("samples/hunan-joint-results.xls");
assert.equal(digest(xls), "b6af63a9ad50d50b05025319225a000065c1b2ffc05505d49fa9e361a87bd7f5");
const notice = official ? await readFile(process.env.ORTH_HUNAN_NOTICE)
  : Buffer.from(`<html><title>隔离演练 ${mode}</title><a href="${source.attachment_url}">国家组织人工关节集中带量采购协议期满接续中选结果</a></html>`);
if (official) assert.equal(digest(notice), "e7e1d9647948caaa841563fffca28f15cab9a80f0b203088d06aa16ff10c14d1");
let attachment = xls;
if (!official) {
  const sheet = read(xls).Sheets.Sheet1;
  sheet.A1 = { t: "s", v: "附件（隔离演练，非官方换版）" };
  sheet.E5 = { t: "s", v: "隔离演练制造商（测试）" };
  sheet.F5 = { t: "s", v: "隔离演练制造商（测试）" };
  sheet.G5 = { t: "n", v: mode === "rehearsal-2" ? 1200 : 1000 };
  if (mode === "rehearsal-2") sheet.G7 = { t: "s", v: "隔离演练：异常原表值" };
  attachment = Buffer.from(write(utils.book_new(sheet, "Sheet1"), { type: "buffer", bookType: "biff8" }));
}

const pool = connect("ORTH_WORKER_DATABASE_URL");
try {
  const result = await runMonitor({ pool, dataDir: process.env.ORTH_DATA_DIR, due: false,
    readDocument: async url => {
      if (url === source.notice_url) return notice;
      assert.equal(url, source.attachment_url);
      if (mode === "rehearsal-failure") throw new Error("隔离演练：附件服务不可用");
      return attachment;
    }
  });
  assert.ok(result, "Queue the one-shot replay from the operations Web first");
  console.log(JSON.stringify(result));
  if (result.status === "failed") process.exitCode = 1;
} finally {
  await pool.end();
}
