import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { saveAttachment, sha256 } from "../../src/attachments.ts";
assert.equal(process.env.ORTH_DATA_DIR, resolve(".orth-data/attachments"));
const archive = await readFile("samples/national-joint-results.html.gz");
const national = gunzipSync(archive);
const hunan = await readFile("samples/hunan-joint-results.xls");
for (const [bytes, digest, format] of [
  [national, "196f5cbee0714cbb95d42a7a0538461135b1e88e535f549169d6cc07e06a0a8e", "html"],
  [hunan, "b6af63a9ad50d50b05025319225a000065c1b2ffc05505d49fa9e361a87bd7f5", "xls"]
]) {
  assert.equal(sha256(bytes), digest);
  await saveAttachment(process.env.ORTH_DATA_DIR, digest, bytes, format);
  console.log(format, digest);
}
