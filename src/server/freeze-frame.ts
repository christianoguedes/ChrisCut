/**
 * Freeze frame: the frame under the playhead of a video clip becomes a still
 * (an image clip) put at a cut in the middle of the clip, and everything after
 * the cut moves later (src/core/edit.ts: freezePoint, freezeFrame).
 *
 * The still is made by the render itself, never by a path of its own: a
 * one-clip project of the video's own size, rendered as one still image from
 * the original file (`draft: false`), so the frame chosen, the rotation, the
 * HDR tone map and the colours are the final export's. It is a PNG in the
 * project's stills folder (named in the app's language, `folderName("stills")`):
 * project content the `.chris` points at, not cache, so cleaning the cache never
 * breaks a project. Same file and time → same name: a still already made (and
 * its asset) is reused.
 *
 *   POST /api/freeze { clipId, t }  → { assetId, clipId }   (one project change, one undo)
 *   freeze_frame (assistant tool)   the same function
 */
import { existsSync } from "node:fs";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { even } from "../core/layout.js";
import { FREEZE_SECONDS, freezeFrame, freezePoint, type Sources } from "../core/edit.js";
import { frameTimecode } from "../core/markup.js";
import type { MediaInfo, ProbeCache } from "../core/probe.js";
import type { LoadedProject } from "../core/project-io.js";
import { t } from "../i18n/index.js";
import { render } from "../render/render.js";
import { ProjectSchema, type Project } from "../schema/project.js";
import { errorResult, textResult, type ChatExtension } from "./chat-extensions.js";
import { fileFingerprint } from "./file-fingerprint.js";
import { localizedPath } from "./localized-paths.js";
import { crc32 } from "./zip.js";

export interface FreezeHost {
  /** The open project as it is now. */
  loaded(): LoadedProject;
  probes: ProbeCache;
  /** What is known of every asset (probe), by asset id. */
  media(): Map<string, MediaInfo>;
  /**
   * Registers a file as an asset and lets `edit` change the project with it, in ONE project change
   * through the same path as PUT /api/project (one Ctrl+Z). `edit` may throw to change nothing.
   */
  addAsset(file: string, edit: (project: Project, assetId: string, sources: Sources) => Project, reason: string): Promise<string>;
}

/** Why a freeze cannot happen, in the app's language (null: it can). */
export function freezeRefusal(p: Project, sources: Sources, clipId: string, tt: number): string | null {
  const c = p.clips.find((x) => x.id === clipId);
  if (!c) return t("freeze.noClip", { id: clipId });
  if (freezePoint(p, sources, clipId, tt)) return null;
  const asset = p.assets.find((a) => a.id === c.asset);
  if (asset?.type !== "video") return t("freeze.notVideo");
  if (p.tracks.find((tr) => tr.id === c.track)?.locked) return t("freeze.locked");
  return t("freeze.outside");
}

export class FreezeFrames {
  /** Clips being frozen now: a second request for the same clip waits for nothing and is refused. */
  private busy = new Set<string>();

  constructor(private readonly host: FreezeHost) {}

  /**
   * Freezes the frame of clip `clipId` at timeline time `tt`: makes (or reuses) the still and applies
   * freezeFrame with it in one project change. Throws a message in the app's language when it cannot.
   */
  async freeze(clipId: string, tt: number, seconds = FREEZE_SECONDS): Promise<{ assetId: string; clipId: string }> {
    if (this.busy.has(clipId)) throw new FreezeError(409, t("freeze.busy"));
    this.busy.add(clipId);
    try {
      const lp = this.host.loaded();
      const media = this.host.media();
      const refusal = freezeRefusal(lp.project, media, clipId, tt);
      if (refusal) throw new FreezeError(400, refusal);
      const fp = freezePoint(lp.project, media, clipId, tt)!;
      const clip = lp.project.clips.find((c) => c.id === clipId)!;
      const asset = lp.project.assets.find((a) => a.id === clip.asset)!;
      const info = media.get(asset.id);
      if (!info || info.kind !== "video") throw new FreezeError(400, t("freeze.notVideo"));
      const file = await this.still(lp, asset.path, info, fp.sourceTime);
      let stillId = "";
      const assetId = await this.host.addAsset(
        file,
        (project, stillAsset, sources) => {
          // The project may have changed while the still was made: the freeze is worked out on the one saved.
          const r = freezeFrame(project, sources, clipId, tt, stillAsset, seconds);
          if (!r) throw new FreezeError(409, freezeRefusal(project, sources, clipId, tt) ?? t("freeze.outside"));
          stillId = r.stillId;
          return r.project;
        },
        "freeze-frame",
      );
      return { assetId, clipId: stillId };
    } finally {
      this.busy.delete(clipId);
    }
  }

  /**
   * The PNG of the video's frame at `sourceTime`, at the file's own size: made once, then reused.
   * Each still carries its source's fingerprint (a PNG text chunk), so two videos with the same name
   * (`C0001.MP4` from two cards) never share a still: the second takes `<name>-2.png`.
   */
  private async still(lp: LoadedProject, assetPath: string, info: MediaInfo, sourceTime: number): Promise<string> {
    const folder = localizedPath(lp.dir, "stills");
    const source = path.resolve(lp.dir, assetPath);
    const mark = await fileFingerprint(source);
    const stem = path.basename(assetPath).replace(/\.[^.]*$/, "") || "video";
    const base = `${stem}-${frameTimecode(sourceTime, info.fps > 0 ? info.fps : lp.project.format.fps)}`;
    let file = "";
    for (let n = 1; ; n++) {
      file = path.join(folder, n === 1 ? `${base}.png` : `${base}-${n}.png`);
      if (!existsSync(file)) break;
      if ((await sourceMarkOf(file)) === mark) return file;
    }
    await mkdir(folder, { recursive: true });
    const fps = lp.project.format.fps;
    const width = Math.min(8192, even(info.width));
    const height = Math.min(8192, even(info.height));
    const project = ProjectSchema.parse({
      format: { aspect: width >= height ? "16:9" : "9:16", width, height, fps, background: "#000000" },
      assets: [{ id: "v", type: "video", path: source }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c", asset: "v", track: "v1", start: 0, in: sourceTime, duration: 1 / fps, transform: { fit: "fill" }, audio: { muted: true } }],
    });
    // Written next to its final name, then moved: a half-written still is never taken for a made one.
    const tmp = path.join(folder, `.${stem}-${randomUUID().slice(0, 8)}.png`);
    try {
      await render({ ...lp, project }, { still: true, draft: false, output: tmp, range: { start: 0, end: 1 / fps }, probeCache: this.host.probes });
      await writeFile(tmp, withSourceMark(await readFile(tmp), mark));
      await rename(tmp, file);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
    return file;
  }

  /** The assistant's tool. */
  extension(): ChatExtension {
    return {
      tools: {
        freeze_frame: {
          description:
            "Freeze frame: the frame of a video clip at a timeline time becomes a still (an image clip, made from the original file at its full size) held for `seconds` (default 3). The clip is cut there, the still goes in the cut, and EVERYTHING that starts at or after that time moves later by `seconds`, on every track (clips and captions; a clip on another track that spans the cut, like music, keeps playing through). At the clip's first frame there is no cut: the still goes in front of it. The still is silent and carries the video's look at that instant (position, zoom, rotation, opacity, crop, flips, key, backdrop, cutout) without keyframes: zoom or animate it like any photo (a punch-in on the still is the classic \"stop and point\"). To open room for something else (an intro, a new shot) use shift_timeline, not this. Video clips only (not images, audio or animations), not on a locked track. One undo step. Returns { asset, clip } (the still's).",
          shape: {
            clip: z.string().min(1).describe("Clip id (a video clip)"),
            time: z.number().min(0).describe("Timeline seconds inside the clip: the frame frozen"),
            seconds: z.number().min(0.1).max(60).optional().describe("How long the still lasts (default 3)"),
          },
          run: async (i) => {
            try {
              const r = await this.freeze(String(i.clip), Number(i.time), typeof i.seconds === "number" ? i.seconds : FREEZE_SECONDS);
              return textResult(JSON.stringify({ asset: r.assetId, clip: r.clipId }));
            } catch (e) {
              return errorResult((e as Error).message);
            }
          },
        },
      },
      label: (name, i) => (name === "freeze_frame" ? t("freeze.tool", { time: (Math.round(Number(i.time) * 100) / 100).toString() }) : undefined),
    };
  }
}

/** A refusal with the HTTP status the route answers. */
export class FreezeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The PNG text chunk's keyword that holds the fingerprint of the video a still was made from. */
const SOURCE_KEY = "ChrisCut-Source";

/** `png` with a `tEXt` chunk `ChrisCut-Source=<mark>` right after its header chunk (IHDR). */
export function withSourceMark(png: Buffer, mark: string): Buffer {
  const ihdrEnd = 8 + 12 + png.readUInt32BE(8);
  const body = Buffer.from(`tEXt${SOURCE_KEY}\0${mark}`, "latin1");
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(body.length - 4, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return Buffer.concat([png.subarray(0, ihdrEnd), chunk, png.subarray(ihdrEnd)]);
}

/** The source mark of a still, read from the chunks before its picture data (null: none, or not a PNG). */
export async function sourceMarkOf(file: string): Promise<string | null> {
  const fh = await open(file, "r");
  try {
    const head = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    let at = 8;
    while (at + 8 <= bytesRead) {
      const len = head.readUInt32BE(at);
      const type = head.toString("latin1", at + 4, at + 8);
      if (type === "IDAT" || at + 8 + len > bytesRead) return null;
      if (type === "tEXt") {
        const text = head.toString("latin1", at + 8, at + 8 + len);
        if (text.startsWith(SOURCE_KEY + "\0")) return text.slice(SOURCE_KEY.length + 1);
      }
      at += 12 + len;
    }
    return null;
  } finally {
    await fh.close();
  }
}
