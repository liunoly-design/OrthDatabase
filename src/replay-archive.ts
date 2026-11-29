import { createHash } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { mkdtemp, open, rename, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export function replayArchiveName(file: { name: string; sha256: string }) {
  return file.sha256 + extname(file.name);
}

export async function archiveReplayFile(input: string, archive: string, file: { name: string; sha256: string },
  maxBytes: number, signal?: AbortSignal, allowEmpty = false) {
  // Open read-only and reject symlinks, devices and pipes in the controlled intake directory.
  const handle = await open(input, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let temporary: string | undefined;
  try {
    const initial = await handle.stat();
    if (!initial.isFile() || (!allowEmpty && !initial.size) || initial.size > maxBytes) {
      throw new Error(`回放原件须为大于 0 且不超过 ${maxBytes / (1024 * 1024)} MiB 的文件: ${file.name}`);
    }
    temporary = await mkdtemp(join(archive, ".intake-"));
    const staged = join(temporary, "bytes");
    const sha = createHash("sha256");
    const md5 = createHash("md5");
    let bytes = 0;
    await pipeline(handle.createReadStream({ autoClose: false }), new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > maxBytes) { callback(new Error("回放原件大小超限")); return; }
        sha.update(chunk);
        md5.update(chunk);
        callback(null, chunk);
      }
    }), createWriteStream(staged), { signal });
    const final = await handle.stat();
    if (bytes !== initial.size || final.mtimeMs !== initial.mtimeMs || final.ctimeMs !== initial.ctimeMs ||
      sha.digest("hex") !== file.sha256) {
      throw new Error(`回放原件 SHA-256 与清单不一致或读取时变化: ${file.name}`);
    }
    const path = join(archive, replayArchiveName(file));
    await rename(staged, path);
    return { bytes, md5: md5.digest("hex"), path };
  } finally {
    await handle.close();
    if (temporary) await rm(temporary, { force: true, recursive: true });
  }
}
