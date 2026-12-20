/**
 * A small streaming .zip writer (no dependencies): text files are deflated,
 * media files are stored (they are already compressed). ZIP64 is used when a
 * file, or the archive, passes 4 GB. Names are UTF-8.
 */
import { createReadStream, createWriteStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";

const DEFLATE_EXT = /\.(json|srt|md|txt|html?|css|js|mjs|svg|xml|ass|vtt|csv)$/i;
/** Deflated files are read whole: keep that to small files. */
const DEFLATE_MAX = 32 * 1024 * 1024;
const MAX32 = 0xffffffff;

// zlib.crc32 exists since Node 22.2 / 20.15; a table version for older ones. Also used for PNG chunks (freeze-frame.ts).
let table: Uint32Array | undefined;
export function crc32(buf: Buffer, prev = 0): number {
  const native = (zlib as unknown as { crc32?: (b: Buffer, v?: number) => number }).crc32;
  if (native) return native(buf, prev);
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = (prev ^ MAX32) >>> 0;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ MAX32) >>> 0;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

interface Entry {
  name: Buffer;
  method: number;
  flags: number;
  time: number;
  date: number;
  crc: number;
  csize: number;
  usize: number;
  offset: number;
}

/** Every file under `dir` (recursively), relative paths with "/". */
async function listFiles(dir: string, rel = ""): Promise<string[]> {
  const out: string[] = [];
  const items = (await readdir(path.join(dir, rel), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  for (const it of items) {
    const r = rel ? `${rel}/${it.name}` : it.name;
    if (it.isDirectory()) out.push(...(await listFiles(dir, r)));
    else if (it.isFile()) out.push(r);
  }
  return out;
}

/**
 * Writes `out` with every file of `dir`, inside a top folder named `root`
 * (default: like `dir`; unzipping gives back the folder). `onProgress` gets
 * bytes read so far.
 */
export async function zipDirectory(
  dir: string,
  out: string,
  o: { root?: string; signal?: AbortSignal; onProgress?: (bytes: number, total: number) => void } = {},
): Promise<void> {
  const files = await listFiles(dir);
  const sizes = await Promise.all(files.map(async (f) => (await stat(path.join(dir, ...f.split("/")))).size));
  const total = sizes.reduce((a, b) => a + b, 0);
  const root = o.root ?? path.basename(dir);
  const ws = createWriteStream(out);
  let offset = 0;
  let done = 0;
  const write = (b: Buffer) =>
    new Promise<void>((resolve, reject) => {
      offset += b.length;
      ws.write(b, (e) => (e ? reject(e) : resolve()));
    });
  const entries: Entry[] = [];
  try {
    for (const [i, rel] of files.entries()) {
      if (o.signal?.aborted) throw new Error("cancelado");
      const abs = path.join(dir, ...rel.split("/"));
      const st = await stat(abs);
      const { time, date } = dosDateTime(st.mtime);
      const name = Buffer.from(`${root}/${rel}`, "utf8");
      const e: Entry = { name, method: 0, flags: 0x0800, time, date, crc: 0, csize: 0, usize: sizes[i], offset };
      if (DEFLATE_EXT.test(rel) && sizes[i] <= DEFLATE_MAX) {
        // Small text file: deflated in memory, sizes known up front.
        const data = await readFile(abs);
        const comp = zlib.deflateRawSync(data);
        e.method = 8;
        e.crc = crc32(data);
        e.usize = data.length;
        e.csize = comp.length;
        await write(localHeader(e, false));
        await write(comp);
        done += data.length;
      } else {
        // Media: stored, streamed; CRC and sizes go in a data descriptor after the data.
        const zip64 = sizes[i] >= MAX32;
        e.flags |= 0x0008;
        await write(localHeader(e, zip64));
        let crc = 0;
        let n = 0;
        for await (const chunk of createReadStream(abs, { signal: o.signal, highWaterMark: 1 << 20 }) as AsyncIterable<Buffer>) {
          crc = crc32(chunk, crc);
          n += chunk.length;
          done += chunk.length;
          if (!ws.write(chunk)) await new Promise((r) => ws.once("drain", r));
          offset += chunk.length;
          o.onProgress?.(done, total);
        }
        e.crc = crc;
        e.usize = e.csize = n;
        const dd = Buffer.alloc(zip64 ? 24 : 16);
        dd.writeUInt32LE(0x08074b50, 0);
        dd.writeUInt32LE(crc, 4);
        if (zip64) {
          dd.writeBigUInt64LE(BigInt(n), 8);
          dd.writeBigUInt64LE(BigInt(n), 16);
        } else {
          dd.writeUInt32LE(n, 8);
          dd.writeUInt32LE(n, 12);
        }
        await write(dd);
      }
      entries.push(e);
      o.onProgress?.(done, total);
    }
    // Central directory.
    const cdStart = offset;
    for (const e of entries) await write(centralHeader(e));
    const cdSize = offset - cdStart;
    const needs64 = entries.length >= 0xffff || cdStart >= MAX32 || cdSize >= MAX32;
    if (needs64) {
      const eocd64At = offset;
      const z = Buffer.alloc(56);
      z.writeUInt32LE(0x06064b50, 0);
      z.writeBigUInt64LE(44n, 4);
      z.writeUInt16LE(45, 12);
      z.writeUInt16LE(45, 14);
      z.writeBigUInt64LE(BigInt(entries.length), 24);
      z.writeBigUInt64LE(BigInt(entries.length), 32);
      z.writeBigUInt64LE(BigInt(cdSize), 40);
      z.writeBigUInt64LE(BigInt(cdStart), 48);
      await write(z);
      const loc = Buffer.alloc(20);
      loc.writeUInt32LE(0x07064b50, 0);
      loc.writeBigUInt64LE(BigInt(eocd64At), 8);
      loc.writeUInt32LE(1, 16);
      await write(loc);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Math.min(entries.length, 0xffff), 8);
    end.writeUInt16LE(Math.min(entries.length, 0xffff), 10);
    end.writeUInt32LE(Math.min(cdSize, MAX32), 12);
    end.writeUInt32LE(Math.min(cdStart, MAX32), 16);
    await write(end);
    await new Promise<void>((resolve, reject) => ws.end((e?: Error | null) => (e ? reject(e) : resolve())));
  } catch (e) {
    ws.destroy();
    throw e;
  }
}

function localHeader(e: Entry, zip64: boolean): Buffer {
  const extra = zip64 ? Buffer.alloc(20) : Buffer.alloc(0);
  if (zip64) {
    extra.writeUInt16LE(0x0001, 0);
    extra.writeUInt16LE(16, 2); // sizes follow in the data descriptor
  }
  const b = Buffer.alloc(30);
  b.writeUInt32LE(0x04034b50, 0);
  b.writeUInt16LE(zip64 ? 45 : 20, 4);
  b.writeUInt16LE(e.flags, 6);
  b.writeUInt16LE(e.method, 8);
  b.writeUInt16LE(e.time, 10);
  b.writeUInt16LE(e.date, 12);
  const streamed = (e.flags & 0x0008) !== 0;
  b.writeUInt32LE(streamed ? 0 : e.crc, 14);
  b.writeUInt32LE(streamed ? (zip64 ? MAX32 : 0) : e.csize, 18);
  b.writeUInt32LE(streamed ? (zip64 ? MAX32 : 0) : e.usize, 22);
  b.writeUInt16LE(e.name.length, 26);
  b.writeUInt16LE(extra.length, 28);
  return Buffer.concat([b, e.name, extra]);
}

function centralHeader(e: Entry): Buffer {
  const big: bigint[] = [];
  if (e.usize >= MAX32) big.push(BigInt(e.usize));
  if (e.csize >= MAX32) big.push(BigInt(e.csize));
  if (e.offset >= MAX32) big.push(BigInt(e.offset));
  let extra = Buffer.alloc(0);
  if (big.length) {
    extra = Buffer.alloc(4 + 8 * big.length);
    extra.writeUInt16LE(0x0001, 0);
    extra.writeUInt16LE(8 * big.length, 2);
    big.forEach((v, i) => extra.writeBigUInt64LE(v, 4 + 8 * i));
  }
  const b = Buffer.alloc(46);
  b.writeUInt32LE(0x02014b50, 0);
  b.writeUInt16LE(45, 4);
  b.writeUInt16LE(big.length ? 45 : 20, 6);
  b.writeUInt16LE(e.flags, 8);
  b.writeUInt16LE(e.method, 10);
  b.writeUInt16LE(e.time, 12);
  b.writeUInt16LE(e.date, 14);
  b.writeUInt32LE(e.crc, 16);
  b.writeUInt32LE(Math.min(e.csize, MAX32), 20);
  b.writeUInt32LE(Math.min(e.usize, MAX32), 24);
  b.writeUInt16LE(e.name.length, 28);
  b.writeUInt16LE(extra.length, 30);
  b.writeUInt32LE(Math.min(e.offset, MAX32), 42);
  return Buffer.concat([b, e.name, extra]);
}
