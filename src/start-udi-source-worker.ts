import { readFile } from "node:fs/promises";
import { attachmentRoot, connect } from "./database.ts";
import { importUdiArchive } from "./udi-source-worker.ts";

const [manifest, originals, operator = process.env.ORTH_OPERATOR_USER] = process.argv.slice(2);
if (!manifest || !originals || !operator) {
  throw new Error("用法：node src/start-udi-source-worker.ts <清单.json> <原包目录> <操作人>");
}
const input = JSON.parse(await readFile(manifest, "utf8"));
const pool = connect("ORTH_WORKER_DATABASE_URL");
try {
  const result = await importUdiArchive(pool, attachmentRoot(), originals, input, operator, (parts, expected, records) => {
    if (parts === 1 || parts % 64 === 0 || parts === expected) {
      console.error(`已读 ${parts}/${expected} 个 XML 分片、${records} 条记录`);
    }
  });
  console.log(JSON.stringify(result));
} finally {
  await pool.end();
}
