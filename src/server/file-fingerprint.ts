/**
 * A media file's identity by content, cheap enough for multi-gigabyte footage:
 * the size plus three 1 MiB samples (start, middle, end). The caches that are
 * expensive to rebuild (the footage index, the visual log) are keyed by it, so
 * renaming or moving a file inside or outside the project keeps its analysis
 * (`fileKeyOf` in core/speech.ts, path + size + mtime, does not survive that).
 */
import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";

const SAMPLE = 1 << 20;
const memo = new Map<string, { size: number; mtimeMs: number; value: string }>();

export async function fileFingerprint(file: string): Promise<string> {
  const st = await stat(file);
  const hit = memo.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.value;
  const hash = createHash("sha256").update(String(st.size));
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(SAMPLE);
    const offsets = st.size <= SAMPLE * 3 ? [0] : [0, Math.floor(st.size / 2) - SAMPLE / 2, st.size - SAMPLE];
    const length = st.size <= SAMPLE * 3 ? Math.min(st.size, SAMPLE * 3) : SAMPLE;
    const b = length > SAMPLE ? Buffer.alloc(length) : buf;
    for (const at of offsets) {
      const { bytesRead } = await fh.read(b, 0, length, at);
      hash.update(b.subarray(0, bytesRead));
    }
  } finally {
    await fh.close();
  }
  const value = hash.digest("hex").slice(0, 32);
  memo.set(file, { size: st.size, mtimeMs: st.mtimeMs, value });
  return value;
}
