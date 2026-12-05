import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createApplicationApp } from "../../src/application/app.ts";
import { attachmentRoot, connect } from "../../src/database.ts";
import { createGovernanceApi, governanceApiPath } from "../../src/governance-api.ts";

const priceId = process.env.ORTH_RELEASE_SNAPSHOT_ID;
assert.ok(/^aj_[a-f0-9]{32}$/.test(priceId ?? ""));
const appPool = connect("ORTH_APPLICATION_DATABASE_URL");
const pool = connect("ORTH_GOVERNANCE_DATABASE_URL");
const publisherPool = connect("ORTH_PUBLISHER_DATABASE_URL");
const operator = { user: process.env.ORTH_OPERATOR_USER, password: process.env.ORTH_OPERATOR_PASSWORD };
const headers = { Authorization: "Basic " + Buffer.from(operator.user + ":" + operator.password).toString("base64") };
const servers = [];
async function listen(app) {
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}
async function read(url, options) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), ...options });
  assert.equal(response.status, 200, url);
  return response;
}

try {
  const app = await listen(createApplicationApp(appPool));
  const governance = await listen(createGovernanceApi({
    pool, publisherPool, operator, dataDir: attachmentRoot()
  })) + governanceApiPath;
  const price = await (await read(app + "/api/v1/prices/" + priceId)).json();
  const origin = await (await read(governance + "/prices/" + priceId + "/origin", { headers })).json();
  assert.equal(price.price_id, priceId);
  assert.equal(price.amount, "5896.00");
  assert.equal(origin.price_id, priceId);
  assert.ok(origin.documents.length >= 1);
  const attachments = [];
  for (const document of origin.documents) {
    const candidate = origin.candidates.find(record => document.path === "/candidates/" + record.price_id + "/attachment");
    assert.ok(candidate);
    const download = await read(governance + document.path, { headers });
    const digest = createHash("sha256").update(Buffer.from(await download.arrayBuffer())).digest("hex");
    assert.equal(digest, candidate.source.sha256);
    const { sheet_name, row_number } = candidate.source;
    attachments.push({ title: document.title, sha256: digest, sheet_name, row_number });
  }
  assert.ok(attachments.some(file => file.sheet_name === "Sheet1" && file.row_number === 5));
  console.log(JSON.stringify({ price, origin: origin.history, attachments }, null, 2));
} finally {
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  await Promise.all([appPool.end(), pool.end(), publisherPool.end()]);
}
