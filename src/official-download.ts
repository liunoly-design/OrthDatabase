import type { IncomingMessage } from "node:http";
import { get } from "node:https";

export async function downloadOfficialDocument(url: string, signal: AbortSignal, label = "官方原件") {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    // The Hunan source rejects Node 24's default TLS group list.
    get(url, {
      ecdhCurve: "X25519:P-256:P-384",
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)])
    }, resolve).once("error", reject);
  }).catch((cause: unknown) => { throw new Error(`无法连接${label}`, { cause }); });
  if (response.statusCode !== 200) {
    response.destroy();
    throw new Error(`无法下载${label}（HTTP ${response.statusCode}）`);
  }

  const maxBytes = 32 * 1024 * 1024;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`${label}超过 32 MiB 下载上限`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
