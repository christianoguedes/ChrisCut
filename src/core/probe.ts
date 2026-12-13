/** Media inspection with ffprobe. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { compositionAudio, resolveSounds, type CompositionSound } from "./composition-audio.js";
import { runFfprobe } from "./ffmpeg.js";
import { compositionEntry, compositionFingerprint, isHyperframesPath, parseComposition, rememberedFingerprint } from "./hyperframes.js";
import { declaredVariables, type VariableDecl } from "./hf-variables.js";
import { isRemotionPath, markerEntry, probeRemotion, readMarker, remotionMarkerFile } from "./remotion.js";
// proxy.ts only imports this file's types: no import cycle.
import { CACHE_DIR } from "./proxy.js";

export interface MediaInfo {
  path: string;
  kind: "video" | "image" | "audio";
  /** Seconds. Infinity-free: images report 0. */
  duration: number;
  /** Display size (rotation already applied). 0 for audio. */
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  videoCodec?: string;
  audioCodec?: string;
  /** Rotation from container metadata (degrees). */
  rotation: number;
  /** True for HDR (PQ / HLG) sources: tone mapped to SDR in the proxy and the render. */
  hdr: boolean;
  /** Video transfer characteristic (e.g. "smpte2084", "arib-std-b67", "bt709"). */
  transfer?: string;
  /** YUV matrix ("bt709", "bt470bg", "bt2020nc"...); undefined when the file does not say. */
  colorSpace?: string;
  /** Variable frame rate (phones): the proxy is made constant. */
  vfr: boolean;
  size: number;
  mtimeMs: number;
  /** HyperFrames composition: rendered to a WebM with alpha (its "proxy"), used by preview and render. */
  /**
   * An animation (HyperFrames, or Remotion with `engine: "remotion"`): its
   * file (the composition .html, or the remotion.chris.json marker), folder
   * fingerprint and declared variables. Rendered alike to a WebM with alpha.
   */
  hyperframes?: { entry: string; key: string; variables?: VariableDecl[]; engine?: "remotion"; composition?: string };
  /** The playable file has transparency (VP9 alpha): decode with libvpx-vp9. */
  alpha?: boolean;
  /** HyperFrames animation: its sounds (`file`: absolute path of the media file). */
  sounds?: (CompositionSound & { file: string })[];
}

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff"]);
const IMAGE_CODECS = new Set(["png", "mjpeg", "webp", "bmp", "gif", "tiff"]);

interface FfStream {
  codec_type: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  color_transfer?: string;
  color_space?: string;
  tags?: Record<string, string>;
  side_data_list?: { rotation?: number }[];
  disposition?: { attached_pic?: number };
}

function parseRate(r?: string): number {
  if (!r) return 0;
  const [n, d] = r.split("/").map(Number);
  return d ? n / d : n || 0;
}

/** avg_frame_rate far from r_frame_rate means the frame rate varies (typical of phones). */
function isVfr(v: FfStream | undefined): boolean {
  const avg = parseRate(v?.avg_frame_rate);
  const r = parseRate(v?.r_frame_rate);
  return avg > 0 && r > 0 && Math.abs(avg - r) / r > 0.01;
}

/** How many times ffprobe ran (a project opened again should not need it: see ProbeCache.persist). */
export const probeStats = { ffprobe: 0 };

/** Length (s) of a sound file inside an animation, or null (see `soundLength`; a ProbeCache remembers them). */
type SoundLength = (file: string) => Promise<number | null>;

/** A HyperFrames composition, described from its HTML (no ffprobe). */
async function probeComposition(file: string, length: SoundLength): Promise<MediaInfo> {
  const entry = compositionEntry(file);
  const html = await readFile(entry, "utf8");
  const c = parseComposition(html);
  const fp = await compositionFingerprint(entry);
  const sounds = await compositionSounds(entry, html, c.duration, length);
  const decls = declaredVariables(html);
  return {
    path: entry,
    kind: "video",
    duration: c.duration,
    width: c.width,
    height: c.height,
    fps: c.fps,
    hasAudio: sounds.length > 0,
    rotation: 0,
    hdr: false,
    colorSpace: "bt709",
    vfr: false,
    size: fp.size,
    mtimeMs: fp.mtimeMs,
    hyperframes: { entry, key: fp.key, ...(decls.length ? { variables: decls } : {}) },
    alpha: true,
    ...(sounds.length ? { sounds } : {}),
  };
}

/** Absolute path of a composition-relative sound path, or null when it is not a file inside the folder. */
export function soundFile(entry: string, src: string): string | null {
  const root = path.dirname(entry);
  const abs = path.resolve(root, ...src.split("/"));
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return abs;
}

/** Length (s) of a file's sound, or null when it has none or cannot be read. */
async function soundLength(file: string): Promise<number | null> {
  try {
    probeStats.ffprobe++;
    const out = await runFfprobe(["-print_format", "json", "-show_format", "-show_streams", "-select_streams", "a", file]);
    const data = JSON.parse(out) as { streams: FfStream[]; format: { duration?: string } };
    if (!data.streams.length) return null;
    const d = Number(data.format.duration ?? data.streams[0].duration ?? 0);
    return d > 0 ? d : null;
  } catch {
    return null;
  }
}

/** The sounds of a composition (nested compositions included), with their files measured. */
async function compositionSounds(entry: string, html: string, duration: number, length: SoundLength): Promise<(CompositionSound & { file: string })[]> {
  const refs = compositionAudio(html, {
    loadSub: (src) => {
      const f = soundFile(entry, src);
      try {
        return f && existsSync(f) && statSync(f).isFile() ? readFileSync(f, "utf8") : undefined;
      } catch {
        return undefined;
      }
    },
  });
  const lengths = new Map<string, number | null>();
  for (const r of refs) {
    if (lengths.has(r.src)) continue;
    const f = soundFile(entry, r.src);
    lengths.set(r.src, f && existsSync(f) ? await length(f) : null);
  }
  return resolveSounds(refs, duration, (src) => lengths.get(src)).map((s) => ({ ...s, file: soundFile(entry, s.src)! }));
}

/** A Remotion animation: compiled and run in a headless browser once per version (cached in its folder). */
async function probeRemotionFolder(file: string, soundLength: SoundLength): Promise<MediaInfo> {
  const marker = remotionMarkerFile(file);
  const m = await readMarker(marker);
  const entry = markerEntry(marker, m);
  const fp = await compositionFingerprint(marker);
  const root = path.dirname(marker);
  const p = await probeRemotion({ marker, entry, composition: m.composition, key: fp.key }, path.join(root, ".chris-cache"));
  const duration = p.durationInFrames / p.fps;
  // staticFile() sounds ("<base>/public/x.mp3") are files of the folder; others (remote URLs) are left out.
  const sounds: (CompositionSound & { file: string })[] = [];
  for (const s of p.sounds) {
    const i = s.src.indexOf("/public/");
    if (i < 0 || /^[a-z]+:/i.test(s.src)) continue;
    const f = soundFile(marker, `public/${decodeURIComponent(s.src.slice(i + 8).split("?")[0])}`);
    if (!f || !existsSync(f)) continue;
    const start = s.from / p.fps;
    const length = await soundLength(f);
    if (length === null) continue;
    const dur = Math.min(s.duration / p.fps, duration - start, (length - s.startMediaFrom / p.fps) / (s.playbackRate || 1));
    if (!(dur > 0)) continue;
    sounds.push({ src: path.relative(root, f).split(path.sep).join("/"), kind: "audio", start, duration: dur, mediaStart: s.startMediaFrom / p.fps, rate: s.playbackRate || 1, loop: false, length, volume: s.volume, fadeIn: (s.fadeIn ?? 0) / p.fps, fadeOut: (s.fadeOut ?? 0) / p.fps, file: f });
  }
  return {
    path: marker,
    kind: "video",
    duration,
    width: p.width,
    height: p.height,
    fps: p.fps,
    hasAudio: sounds.length > 0,
    rotation: 0,
    hdr: false,
    colorSpace: "bt709",
    vfr: false,
    size: fp.size,
    mtimeMs: fp.mtimeMs,
    hyperframes: { entry: marker, key: fp.key, engine: "remotion", composition: p.id, ...(p.variables?.length ? { variables: p.variables } : {}) },
    alpha: true,
    ...(sounds.length ? { sounds } : {}),
  };
}

export async function probe(file: string, o: { soundLength?: SoundLength } = {}): Promise<MediaInfo> {
  if (isRemotionPath(file)) return probeRemotionFolder(file, o.soundLength ?? soundLength);
  if (isHyperframesPath(file)) return probeComposition(file, o.soundLength ?? soundLength);
  const abs = path.resolve(file);
  const st = await stat(abs);
  probeStats.ffprobe++;
  const out = await runFfprobe(["-print_format", "json", "-show_format", "-show_streams", abs]);
  const data = JSON.parse(out) as { streams: FfStream[]; format: { duration?: string } };

  const v = data.streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const a = data.streams.find((s) => s.codec_type === "audio");
  const ext = path.extname(abs).toLowerCase();
  const isImage = !!v && (IMAGE_EXT.has(ext) || IMAGE_CODECS.has(v.codec_name ?? "")) && ext !== ".gif";

  let rotation = 0;
  if (v) {
    const sd = v.side_data_list?.find((s) => typeof s.rotation === "number");
    rotation = sd?.rotation ?? Number(v.tags?.rotate ?? 0);
  }
  let width = v?.width ?? 0;
  let height = v?.height ?? 0;
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];

  const duration = isImage ? 0 : Number(data.format.duration ?? v?.duration ?? 0) || 0;

  return {
    path: abs,
    kind: isImage ? "image" : v ? "video" : "audio",
    duration,
    width,
    height,
    fps: parseRate(v?.avg_frame_rate) || parseRate(v?.r_frame_rate),
    hasAudio: !!a,
    videoCodec: v?.codec_name,
    audioCodec: a?.codec_name,
    rotation,
    hdr: v?.color_transfer === "smpte2084" || v?.color_transfer === "arib-std-b67",
    transfer: v?.color_transfer,
    colorSpace: v?.color_space && v.color_space !== "unknown" ? v.color_space : undefined,
    vfr: isVfr(v),
    size: st.size,
    mtimeMs: st.mtimeMs,
  };
}

/** Bump when what `probe` returns for the same file changes (new MediaInfo fields, new rules). */
const PROBE_STORE_VERSION = 1;
const PROBE_STORE_FILE = "probes.json";

interface ProbeStore {
  version: number;
  /** path|size|mtime → what ffprobe said. */
  media: Record<string, MediaInfo>;
  /** path|size|mtime → length (s) of a sound inside an animation. */
  sounds: Record<string, number>;
}

export interface ProbeOptions {
  /**
   * Animations: trust the folder's fingerprint as last read while its watcher
   * reported no change (hyperframes.ts `rememberedFingerprint`), instead of
   * reading the folder again. For checks that run again by themselves.
   */
  remembered?: boolean;
  /** How long a remembered fingerprint is trusted (default FINGERPRINT_MAX_AGE_MS). */
  maxAgeMs?: number;
}

/**
 * Probes many files with a cache keyed by path+size+mtime. With `persist` the
 * ffprobe results are also kept on disk, in the project's cache folder, so
 * opening the project again runs no ffprobe for files that did not change.
 */
export class ProbeCache {
  private cache = new Map<string, Promise<MediaInfo>>();
  private file: string | undefined;
  private stored: ProbeStore = { version: PROBE_STORE_VERSION, media: {}, sounds: {} };
  /** Keys asked for in this session: only these are written back (files that left the project are forgotten). */
  private used = { media: new Set<string>(), sounds: new Set<string>() };
  private dirty = false;
  private timer: NodeJS.Timeout | undefined;
  private writing: Promise<void> = Promise.resolve();

  /**
   * Keeps the results in `<projectDir>/.chris-cache/probes.json` from now on
   * (and reads what an earlier session left there). Safe to call again for
   * another project: what was pending for the previous one is written first.
   */
  async persist(projectDir: string): Promise<void> {
    await this.flush();
    this.file = path.join(projectDir, CACHE_DIR, PROBE_STORE_FILE);
    this.stored = { version: PROBE_STORE_VERSION, media: {}, sounds: {} };
    this.used = { media: new Set(), sounds: new Set() };
    try {
      const v = JSON.parse(await readFile(this.file, "utf8")) as Partial<ProbeStore>;
      if (v.version === PROBE_STORE_VERSION && v.media && typeof v.media === "object") this.stored = { version: PROBE_STORE_VERSION, media: v.media, sounds: v.sounds && typeof v.sounds === "object" ? v.sounds : {} };
    } catch {
      /* none yet, or unreadable: everything is probed again */
    }
  }

  /** Writes what is pending now. */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.dirty && this.file) {
      this.dirty = false;
      const file = this.file;
      const pick = <T>(all: Record<string, T>, keys: Set<string>) => Object.fromEntries([...keys].filter((k) => k in all).map((k) => [k, all[k]]));
      const data = JSON.stringify({ version: PROBE_STORE_VERSION, media: pick(this.stored.media, this.used.media), sounds: pick(this.stored.sounds, this.used.sounds) });
      // One write at a time; a cache that cannot be written (read-only folder) only costs the next open.
      this.writing = this.writing.then(async () => {
        try {
          await mkdir(path.dirname(file), { recursive: true });
          const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
          await writeFile(tmp, data, "utf8");
          await rename(tmp, file);
        } catch {
          /* see above */
        }
      });
    }
    await this.writing;
  }

  /** Writes what is pending and stops keeping results on disk (the server closed: its project folder may go away). */
  async close(): Promise<void> {
    await this.flush();
    this.file = undefined;
  }

  private changed(): void {
    if (!this.file) return;
    this.dirty = true;
    this.timer ??= setTimeout(() => void this.flush(), 300);
    this.timer.unref?.();
  }

  private soundLength = async (file: string): Promise<number | null> => {
    const st = await stat(file).catch(() => null);
    if (!st) return soundLength(file);
    const key = `${file}|${st.size}|${st.mtimeMs}`;
    this.used.sounds.add(key);
    const known = this.stored.sounds[key];
    if (typeof known === "number") return known;
    const length = await soundLength(file);
    // A file that could not be read is asked again next time (it may have been a passing failure).
    if (length !== null) {
      this.stored.sounds[key] = length;
      this.changed();
    }
    return length;
  };

  async get(file: string, o: ProbeOptions = {}): Promise<MediaInfo> {
    const abs = path.resolve(file);
    // A composition depends on every file in its folder.
    const fingerprint = async (entry: string) => (o.remembered ? rememberedFingerprint(entry, Date.now(), o.maxAgeMs) : undefined) ?? (await compositionFingerprint(entry));
    const animation = isRemotionPath(abs) ? remotionMarkerFile(abs) : isHyperframesPath(abs) ? compositionEntry(abs) : null;
    const key = animation ? `${abs}|${(await fingerprint(animation)).key}` : await (async () => {
      const st = await stat(abs);
      return `${abs}|${st.size}|${st.mtimeMs}`;
    })();
    let p = this.cache.get(key);
    if (!p) {
      const known = animation ? undefined : this.stored.media[key];
      p = known && known.path === abs ? Promise.resolve(known) : probe(abs, { soundLength: this.soundLength });
      this.cache.set(key, p);
      p.catch(() => this.cache.delete(key));
    }
    if (!animation) {
      this.used.media.add(key);
      // Animations are not kept on disk: reading their HTML is cheap, and their own caches cover the rest.
      if (this.stored.media[key]?.path !== abs) {
        void p.then(
          (info) => {
            if (this.stored.media[key]?.path === abs) return;
            this.stored.media[key] = info;
            this.changed();
          },
          () => {},
        );
      }
    }
    return p;
  }
}
