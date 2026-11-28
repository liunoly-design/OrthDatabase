import { collectPrice } from "./collect-price.ts";
import { runMonitor } from "./collection-monitor.ts";
import { attachmentRoot, connect } from "./database.ts";

const [manifestFile, resultsFile, supplyFile, ...extra] = process.argv.slice(2);
if (manifestFile === "--monitor" && (resultsFile === undefined || resultsFile === "--due") && !supplyFile) {
  const pool = connect("ORTH_WORKER_DATABASE_URL");
  const stop = new AbortController();
  const interrupt = () => stop.abort(new Error("巡查因 Worker 停止而中断"));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const result = await runMonitor({ pool, dataDir: attachmentRoot(), due: resultsFile === "--due", signal: stop.signal });
    console.log(JSON.stringify(result));
    if (result?.status === "failed") process.exitCode = 1;
  } finally {
    await pool.end();
  }
} else {
  if (!manifestFile || manifestFile.startsWith("--") || extra.length) {
    throw new Error("Usage: npm run start:worker -- <manifest.json> [results.xls|results.xlsx|results.html] [supply.xlsx] or --monitor [--due]");
  }
  const result = await collectPrice(manifestFile, resultsFile, "ORTH_WORKER_DATABASE_URL", supplyFile);
  console.log(JSON.stringify(result));
}
