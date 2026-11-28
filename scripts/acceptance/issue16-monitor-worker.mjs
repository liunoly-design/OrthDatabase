import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { runMonitor } from "../../dist/worker/collection-monitor.js";
import { connect } from "../../dist/worker/database.js";
import { monitoredSource } from "../../dist/worker/monitor-source.js";

assert.equal(process.env.ORTH_ACCEPTANCE_PROFILE, "issue16-official");
const url = new URL(process.env.ORTH_WORKER_DATABASE_URL);
assert.equal(url.host, "127.0.0.1:45670");
assert.equal(url.pathname, "/orth16_official");
assert.equal(url.username, "orth37_worker");
const notice = await readFile(process.argv[2]);
const workbook = await readFile("samples/hunan-joint-results.xls");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
assert.equal(sha256(notice), "e7e1d9647948caaa841563fffca28f15cab9a80f0b203088d06aa16ff10c14d1");
assert.equal(sha256(workbook), "b6af63a9ad50d50b05025319225a000065c1b2ffc05505d49fa9e361a87bd7f5");

const pool = connect("ORTH_WORKER_DATABASE_URL");
try {
  const result = await runMonitor({
    pool, dataDir: process.env.ORTH_DATA_DIR, due: false,
    readDocument: async location => {
      if (location === monitoredSource.notice_url) return notice;
      assert.equal(location, monitoredSource.attachment_url);
      return workbook;
    }
  });
  assert.equal(result?.status, "succeeded");
  console.log(JSON.stringify(result));
} finally {
  await pool.end();
}
