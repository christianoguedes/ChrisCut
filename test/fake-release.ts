/**
 * A fake GitHub release for the updater's tests (docs/PLAN-AUTO-UPDATE.md):
 * `update.json` at the "latest" address and, under `download/v<version>/`, the
 * pack (with HTTP Range, or without when `noRange`) and its index, made from
 * a folder standing for the new app. Records every request, can cut the next
 * pack answer after some bytes, and can serve a tampered pack.
 */
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { EMPTY_NOTES, type ReleaseNotes, type UpdateManifest } from "../src/core/app-update.js";
import { buildPack } from "../src/server/app-update-pack.js";

export const PLATFORM = `${process.platform}-${process.arch}`;

/** Writes an app folder: a string is a file's text, `{ link }` a symbolic link, null an empty folder. */
export async function writeTree(root: string, files: Record<string, string | { link: string } | null>): Promise<void> {
  for (const [p, c] of Object.entries(files)) {
    const f = path.join(root, ...p.split("/"));
    if (c === null) {
      await mkdir(f, { recursive: true });
      continue;
    }
    await mkdir(path.dirname(f), { recursive: true });
    if (typeof c === "string") await writeFile(f, c);
    else await symlink(c.link, f);
  }
}

export interface FakeRelease {
  url: string;
  feedUrl: string;
  manifest: UpdateManifest | null;
  /** Requests for the pack: their Range header and the bytes sent. */
  packRequests: { range?: string; sent: number }[];
  requests: string[];
  /** Answer the pack whole, ignoring Range. */
  noRange: boolean;
  /** Cut the next pack answer after this many bytes. */
  cutAfter: number | null;
  /** Answer with a different byte at this offset of the pack. */
  tamperAt: number | null;
  packSize: number;
  close(): Promise<void>;
}

export async function fakeRelease(o: {
  dir: string;
  version: string;
  newApp: string;
  notes?: Partial<ReleaseNotes>;
  history?: string[];
  changes?: number;
  platform?: string;
}): Promise<FakeRelease> {
  const out = path.join(o.dir, "release-out");
  const platform = o.platform ?? PLATFORM;
  const built = await buildPack(o.newApp, out, { version: o.version, platform, quality: 4 });
  const pack = await readFile(built.pack.file);
  const index = await readFile(built.indexFile.file);
  const files = new Map<string, Buffer>([
    [path.basename(built.pack.file), pack],
    [path.basename(built.indexFile.file), index],
  ]);
  const rel: FakeRelease = {
    url: "",
    feedUrl: "",
    manifest: null,
    packRequests: [],
    requests: [],
    noRange: false,
    cutAfter: null,
    tamperAt: null,
    packSize: pack.length,
    close: async () => {},
  };
  const server = http.createServer((req, res) => {
    const url = (req.url ?? "").split("?")[0];
    rel.requests.push(url);
    if (url === "/latest/update.json") {
      if (!rel.manifest) return void res.writeHead(404).end("Not Found");
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify(rel.manifest));
    }
    const m = /^\/download\/v([\d.]+)\/(.+)$/.exec(url);
    const body = m && m[1] === o.version ? files.get(decodeURIComponent(m[2])) : undefined;
    if (!body) return void res.writeHead(404).end("Not Found");
    let data = body;
    if (body === pack && rel.tamperAt !== null) {
      data = Buffer.from(body);
      data[rel.tamperAt] ^= 0xff;
    }
    const range = /^bytes=(\d+)-(\d+)?$/.exec(req.headers.range ?? "");
    let start = 0;
    let end = data.length - 1;
    let status = 200;
    const headers: Record<string, string> = { "accept-ranges": rel.noRange ? "none" : "bytes" };
    if (range && !rel.noRange) {
      start = Number(range[1]);
      end = range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
      status = 206;
      headers["content-range"] = `bytes ${start}-${end}/${data.length}`;
    }
    const chunk = data.subarray(start, end + 1);
    if (body === pack) {
      const cut = rel.cutAfter;
      rel.cutAfter = null;
      rel.packRequests.push({ range: req.headers.range, sent: cut !== null ? Math.min(cut, chunk.length) : chunk.length });
      if (cut !== null && cut < chunk.length) {
        // A connection that drops: the promised length, then the socket closes.
        res.writeHead(status, { ...headers, "content-length": String(chunk.length) });
        res.write(chunk.subarray(0, cut), () => setTimeout(() => res.socket?.destroy(), 20));
        return;
      }
    }
    res.writeHead(status, { ...headers, "content-length": String(chunk.length) });
    res.end(chunk);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  rel.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  rel.feedUrl = `${rel.url}/latest/update.json`;
  rel.close = () => new Promise<void>((r) => server.close(() => r()));
  rel.manifest = {
    format: 1,
    version: o.version,
    date: "2026-12-20",
    notes: { ...EMPTY_NOTES, ...o.notes },
    changes: o.changes ?? 3,
    history: o.history ?? [o.version],
    url: `${rel.url}/tag/v${o.version}`,
    download: `${rel.url}/download/v${o.version}/`,
    platforms: {
      [platform]: {
        pack: { name: path.basename(built.pack.file), size: built.pack.size, sha256: built.pack.sha256 },
        index: { name: path.basename(built.indexFile.file), size: built.indexFile.size, sha256: built.indexFile.sha256 },
      },
    },
  };
  return rel;
}

/** A highlight in the four languages (the same text, marked by language). */
export const highlight = (title: string, text = `${title}: more`) => ({
  title: { en: title, pt: `${title} (pt)`, es: `${title} (es)`, zh: `${title} (zh)` },
  text: { en: text, pt: `${text} (pt)`, es: `${text} (es)`, zh: `${text} (zh)` },
});
