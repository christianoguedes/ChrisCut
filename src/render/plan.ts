/**
 * Compiles a resolved timeline into an ffmpeg command (inputs + filter graph).
 *
 * Graph shape:
 *
 *   color (background, full duration) ─┐
 *   clip on layer 0 ──── chroma/crop/scale ─ overlay ─┐
 *   clip on layer 1 ──────────────────────── overlay ─┤ ... ─ ass (subtitles) ─ [vout]
 *
 *   silence (full duration) ─┐
 *   audio of each audible clip ─ volume/delay ─ amix ─ [aout]
 *   (a HyperFrames animation's audio: each sound file inside it, as its own input)
 *
 * Every clip is its own input, seeked with `-ss in -t duration`, then shifted
 * to its timeline start with setpts. Geometry comes from core/layout so the
 * preview places things identically.
 *
 * Every output frame depends on its own time alone (`pictureSpan`): a render of a part of
 * the timeline holds the same frames as that part of a render of all of it, which is what
 * lets render.ts make a long render in pieces (`only`) and join them.
 */
import { duckExpr, ducking, duckSettings, duckSpans, speechOnTimeline, type Span as TimeSpan } from "../core/ducking.js";
import { BT709_TAGS, isHdrTransfer, toneMapFilters, untaggedAsBt709 } from "../core/color.js";
import { cropAt, cropExpr, hasAnimatedCrop, hasAnimatedGeometry, isAnimatedProp, propExpr, levelFactor, valueRange, volumeExpr } from "../core/animation.js";
import { dbToFactor, PEAK_CEILING } from "../core/loudness.js";
import { bakeLut, colorAt, colorIsNeutral, colorKey, colorMixAt, colorSamples, cubeText, type ColorSettings, type Cube } from "../core/color-grade.js";
import { backdropPlacement, backdropSigma, canHaveBackdrop, cropOf, croppedPlacement, even, flipOf, type CropRect, placeClip, rotatedBounds, visibleRegion } from "../core/layout.js";
import { chunkFrames, fpsFraction, fpsValue, gridFrames, hasAnimatedOpacity, opacityAt, sourceTimeAt, steadyFps, type Ramp, type ResolvedClip, type ResolvedTimeline } from "../core/timeline.js";
import { clampedFades, clipSounds, compositionTimeAt, soundSourceTime } from "../core/composition-audio.js";
import { resolveKeyColor, type Project } from "../schema/project.js";
import { buildAss } from "./ass.js";
import { h264BitrateArgs, h264OutputArgs, type H264Encoder } from "../core/encoders.js";
import { t } from "../i18n/index.js";

export interface PlanOptions {
  /** Absolute path of the media file to read for each asset id (original or proxy); `clipId` for per-clip renders (animation variables). */
  inputFor: (assetId: string, clipId?: string) => string;
  /** Multiplies the output size (draft renders use < 1). Default 1. */
  outputScale?: number;
  /** The inputs are proxies (draft): already SDR, so HDR sources are not tone mapped again. */
  proxyInputs?: boolean;
  output: string;
  /** Overrides project.render. */
  quality?: PlanQuality;
  /** Output frame rate. Default: the project's. */
  fps?: number;
  /** Directory (relative to ffmpeg's cwd) with extra fonts for subtitles, if any. */
  fontsDir?: string;
  /** How to pass graph.txt to ffmpeg (depends on its version). Default: ffmpeg 7+ syntax. */
  filterScriptArgs?: string[];
  /** Render only this part of the timeline (seconds). Default: everything. */
  range?: { start: number; end: number };
  /** Write a single image (PNG/JPG, chosen by the output extension) of the first frame of the range, no audio. */
  still?: boolean;
  /**
   * Animated subtitles already rendered (WebM with transparency, starting at
   * the range start): overlaid on top instead of the static ASS text.
   */
  captionsVideo?: string;
  /** Absolute path of sound `index` of an animation asset (its `sounds`); undefined leaves it out with a warning. */
  soundInput?: (assetId: string, index: number) => string | undefined;
  /** "Improve voice": a clip's cleaned sound (`file` starts at `start` seconds of the source), played instead of its own. */
  voiceInput?: (clipId: string) => { file: string; start: number } | undefined;
  /**
   * "Remove background": a video clip's mask (`file`, grey video starting at
   * `start` seconds of the source) and the size of the picture it goes on (the
   * clip's input: the original, or the proxy in drafts). Used as its alpha.
   */
  cutoutInput?: (clipId: string) => { file: string; start: number; width: number; height: number } | undefined;
  /** Colour (`clip.color.lut`): the LUT file already read (`id`: what tells one file's contents from another's). Without it the clip is graded with no file. */
  lutFile?: (lut: string) => { cube: Cube; id: string } | undefined;
  /** A clip played in reverse: its copy made beforehand (src/core/reverse.ts), file frame j = grid frame `hi − j`. */
  reversedInput?: (clipId: string) => ReversedCopy | undefined;
  /** "Remove background" on a photo: its cut-out PNG (same size, the mask as alpha), drawn instead of the photo (not under the backdrop). */
  cutoutImage?: (clipId: string) => string | undefined;
  /** Automatic ducking: where people speak in each asset (source seconds); clips with `audio.duck` go down under it. */
  speech?: (assetId: string) => TimeSpan[] | undefined;
  /** H.264 encoder (default libx264; a graphics card's, see core/gpu.ts). ProRes ignores it. */
  encoder?: H264Encoder;
  /** Limit ffmpeg's threads (render performance "Equilibrado"). Default: ffmpeg decides (all cores). */
  threads?: number;
  /**
   * A render made in pieces (src/render/render.ts): "picture" composes only the picture of the
   * range (no sound input, graph or stream; the file is a piece to be joined by stream copy),
   * "sound" only its sound (no picture is decoded). Default: both, in one file.
   */
  only?: "picture" | "sound";
  /** With `only: "picture"`: exactly this many frames are written (a piece's length is counted in frames, never in rounded seconds). */
  frames?: number;
  /**
   * `captionsVideo` starts this many seconds before the range (a piece of a render: one captions
   * video serves every piece). Its frames keep the times they have in the whole render.
   */
  captionsLead?: number;
  /**
   * "Standard volume": the finished mix gets this one gain (dB) and, with
   * `limit`, a limiter that holds its peaks at `PEAK_CEILING`. From a
   * measurement of the same mix (`probe`).
   */
  master?: { gain: number; limit: boolean };
  /**
   * The mix reports its loudness at the end of the run (ffmpeg's `ebur128`
   * summary, in the log at level "info"). "only": with `only: "sound"`,
   * nothing is encoded or written (a measurement before the render).
   */
  probe?: boolean | "only";
}

/**
 * Codec and rate control. h264 and hevc: x264/x265 CRF + preset, or an
 * average `videoKbps`; vp9: constant quality or `videoKbps`; prores: 422 HQ
 * with PCM sound; none: sound only (AAC), the picture is not written.
 */
export interface PlanQuality {
  videoCodec: "h264" | "prores" | "hevc" | "vp9" | "none";
  crf: number;
  preset: string;
  audioBitrate: string;
  videoKbps?: number;
}

export interface RenderPlan {
  /** ffmpeg arguments (without the binary). Expects cwd to contain the files below. */
  args: string[];
  /** Contents of graph.txt (passed with -/filter_complex or -filter_complex_script). */
  filterGraph: string;
  /** Contents of subs.ass, or null when there are no subtitles. */
  ass: string | null;
  /** Other files the graph reads from the work dir (name → contents), e.g. opacity command files. */
  files: Record<string, string>;
  width: number;
  height: number;
  duration: number;
  warnings: string[];
}

const f = (n: number, d = 6) => Number(n.toFixed(d)).toString();

/**
 * Seconds a video input is opened before its clip's source time. At the clip's start the
 * preview shows the frame under `in` (the browser's `currentTime`), which began up to one
 * frame earlier; an exact `-ss in` would drop it and play one frame ahead (a piece cut by
 * text often starts mid-frame). The frames are then placed by their own times (`videoTiming`).
 */
const SEEK_LEAD = 0.5;
/** Frames are taken as starting this much earlier: an `in` rounded a hair past a frame's start still shows that frame. */
const FRAME_SLACK = 1e-4;

/**
 * Where a video input is opened to show source time `from`: SEEK_LEAD earlier, on a whole
 * millisecond. ffmpeg moves the frames' times by this amount in the file's own time base, and
 * Matroska and WebM count in milliseconds: a fraction of one was rounded, so the same instant
 * of a file could show one frame or the next depending on where the input was opened (the
 * whole clip, or the part of it in a piece of a render).
 */
const seekTime = (from: number) => Math.max(0, Math.floor((from - SEEK_LEAD) * 1000) / 1000);

/** A frame rate as ffmpeg reads the number written in the graph (`f(fps)`): numerator and denominator. */
export function rateFraction(fps: number): [number, number] {
  const text = f(fps);
  const den = 10 ** (text.split(".")[1]?.length ?? 0);
  return [Math.round(Number(text) * den), den];
}

/** "#RRGGBB" → "0xRRGGBB" (ffmpeg color syntax). */
const ffColor = (hex: string) => "0x" + hex.slice(1).toUpperCase();

/** What part of a clip falls inside the rendered range. */
interface Span {
  /** Seconds of the clip's drawn span skipped at its beginning (range starts later). */
  skip: number;
  /** Seconds rendered. */
  take: number;
  /** Output time where it starts. */
  at: number;
}

/** A clip start or end this close to a frame's time (in frames) is on it. */
const GRID_SLACK = 1e-6;

/**
 * The picture of a clip on the output's frames: it is seen on the frames whose time is inside
 * the clip (`start <= t < end`, as the editor shows it), each with what the clip shows at that
 * frame's own time. So the span starts on the first such frame, not at the clip's start: a
 * clip that starts between two frames (most cuts by text do) used to be drawn from the frame
 * before, a fraction of a frame early, and placed by a floating-point product cut to a whole
 * number (4.1 s at 30 frames a second landed on frame 122). Every frame now depends on its
 * time alone, which also makes a render in pieces the same film as one in one go.
 * Undefined: no frame falls inside the clip.
 */
function pictureSpan(c: ResolvedClip, from: number, to: number, R0: number, fps: number): Span | undefined {
  const first = Math.ceil((from - R0) * fps - GRID_SLACK);
  const end = Math.ceil((to - R0) * fps - GRID_SLACK);
  if (end <= first) return undefined;
  return { skip: R0 + first / fps - c.start, take: (end - first) / fps, at: first / fps };
}

/**
 * A frame's time is taken this much later where it is compared with a keyframe's: a frame
 * exactly on a keyframe (a "hold" that jumps there) is at it, whichever way the sum of the
 * frame's number and the span's start was rounded (1.4 + 12/30 is a hair under 1.8).
 */
const TIME_SLACK = 1e-6;

/** Seconds since the clip's own start (its keyframes' time) at the first frame of a picture span. */
const clipTime = (c: ResolvedClip, sp: Span) => f(c.start + sp.skip - c.clip.start + TIME_SLACK, 9);

/** Moves a timed picture to where its span starts, on a whole frame whatever the chain's time base. */
const placeAt = (at: number) => (at > 0 ? [`setpts=PTS+round(${f(at)}/TB)`] : []);

/** A reversed copy of grid frames lo..hi of a clip's source (file frame j = grid frame hi − j). */
export interface ReversedCopy {
  file: string;
  lo: number;
  hi: number;
}

export function buildRenderPlan(project: Project, tl: ResolvedTimeline, opts: PlanOptions): RenderPlan {
  const k = opts.outputScale ?? 1;
  const W = even(tl.width * k);
  const H = even(tl.height * k);
  const fps = opts.fps ?? tl.fps;
  const R0 = Math.max(0, opts.range?.start ?? 0);
  const R1 = Math.min(tl.duration, opts.range?.end ?? tl.duration);
  const D = opts.still ? 1 / fps : R1 - R0;
  if (D <= 0) throw new Error("empty render range");
  const warnings = [...tl.warnings];
  const q = opts.quality ?? project.render;

  const inputs: string[] = [];
  const graph: string[] = [];
  const files: Record<string, string> = {};
  const audioLabels: string[] = [];

  if (opts.only !== "sound") graph.push(`color=c=${ffColor(project.format.background)}:s=${W}x${H}:r=${f(fps)}:d=${f(D)},format=yuv420p,setsar=1[base]`);
  let last = "base";

  /** Source seconds each input was opened before its clip's time (SEEK_LEAD, less at the file's start). */
  const leads = new Map<number, number>();
  const addInput = (c: ResolvedClip, sp: Span, picture = false, pic?: Span): number => {
    const file = (picture && c.source.kind === "image" && opts.cutoutImage?.(c.clip.id)) || opts.inputFor(c.asset.id, c.clip.id);
    if (c.source.kind === "image") {
      // Half a frame more than its slots (the chain keeps their exact number): seconds are rounded when written.
      inputs.push("-loop", "1", "-framerate", f(fps), "-t", f((pic ?? sp).take + 0.5 / fps), "-i", file);
    } else {
      // VP9 with alpha (HyperFrames): only libvpx keeps the transparency.
      // Speed: the input covers take × speed seconds of the file (setpts/atempo bring it back to `take`).
      const from = c.srcIn + sp.skip * c.speed;
      const ss = c.source.kind === "video" ? seekTime(from) : from;
      inputs.push(...(soundOnly ? ["-vn"] : c.source.alpha ? ["-c:v", "libvpx-vp9"] : []), "-ss", f(ss), "-t", f(sp.take * c.speed + (from - ss)), "-i", file);
      leads.set(inputs.filter((a) => a === "-i").length - 1, from - ss);
    }
    return inputs.filter((a) => a === "-i").length - 1;
  };

  // Automatic ducking: speech on the timeline, once.
  const speechTl = opts.speech && tl.clips.some((c) => ducking(c.clip)) ? speechOnTimeline(tl.clips, opts.speech) : [];

  const pictureOnly = opts.only === "picture";
  const soundOnly = opts.only === "sound";
  let vi = 0;
  for (const full of tl.clips) {
    // One side only: the clip as if the other were off (no input is opened for it).
    const c = pictureOnly && full.audible ? { ...full, audible: false } : soundOnly && full.visible ? { ...full, visible: false } : full;
    if (!c.visible && !c.audible) continue;
    const from = Math.max(c.start, R0);
    const to = Math.min(c.end, R0 + D);
    if (to - from < 1e-6) continue;
    // The sound plays the clip's exact seconds; the picture the frames inside it.
    const sp: Span = { skip: from - c.start, take: to - from, at: from - R0 };
    const pic = c.visible ? pictureSpan(c, from, to, R0, fps) : undefined;
    // The picture's first instant comes this many source seconds after the input's (opened for the sound's span).
    const late = pic ? (pic.skip - sp.skip) * c.speed : 0;
    // A reversed video: its picture is made from inputs of its own (reversedPicture), its sound from one more.
    const reversed = c.reverse && c.source.kind === "video";
    const n = reversed ? -1 : addInput(c, sp, true, pic);
    const wantsBackdrop = !!pic && !!c.clip.backdrop && canHaveBackdrop(c.source.kind, c.source.alpha);
    let rv: { clip: string; backdrop?: string } | undefined;
    if (reversed && pic) {
      const label = reversedPicture(c, opts.inputFor(c.asset.id, c.clip.id), opts.reversedInput?.(c.clip.id), pic, fps, `rv${vi}`, inputs, graph);
      if (wantsBackdrop) {
        // The backdrop is the same picture: one reversal, two branches that run in step.
        graph.push(`[${label}]split[${label}c][${label}b]`);
        rv = { clip: `${label}c`, backdrop: `${label}b` };
      } else rv = { clip: label };
    }

    if (wantsBackdrop && pic) {
      // Blurred copy filling the frame, just under the clip (its own input: a filter input is used once).
      const m = rv ? -1 : addInput(c, sp, false, pic);
      graph.push(`${backdropChain(c, m, (leads.get(m) ?? 0) + late, tl, k, fps, pic, vi, files, !opts.proxyInputs, gradeFilters(c, pic, fps, `bd${vi}g`, files, opts.lutFile), rv?.backdrop)}[bd${vi}]`);
      graph.push(`[${last}][bd${vi}]overlay=x=0:y=0:eof_action=pass[bv${vi}]`);
      last = `bv${vi}`;
    }
    if (pic) {
      // "Remove background" does not apply to a clip played in reverse (its copy only plays forwards).
      const cut = c.source.kind === "video" && !reversed ? opts.cutoutInput?.(c.clip.id) : undefined;
      let matte: Matte | undefined;
      if (cut) {
        // The mask is intra-only (FFV1): an exact seek to the same source time as the picture.
        // Opened early like the picture, its frames placed by their times the same way.
        const from = Math.max(0, c.srcIn + sp.skip * c.speed - cut.start);
        const ss = seekTime(from);
        inputs.push("-ss", f(ss), "-t", f(sp.take * c.speed + (from - ss)), "-i", cut.file);
        matte = { n: inputs.filter((x) => x === "-i").length - 1, width: even(cut.width), height: even(cut.height), lead: from - ss + late };
      }
      const chain = buildVideoChain(c, n, (leads.get(n) ?? 0) + late, tl, k, fps, pic, vi, files, !opts.proxyInputs, gradeFilters(c, pic, fps, `c${vi}g`, files, opts.lutFile), matte, rv?.clip);
      if (chain) {
        const out = `v${vi}`;
        graph.push(`${chain.filters}[c${vi}]`);
        graph.push(`[${last}][c${vi}]overlay=x=${chain.x}:y=${chain.y}:eof_action=pass[${out}]`);
        last = out;
        vi++;
      } else {
        warnings.push(t("renderSrv.outside", { id: c.clip.id }));
      }
    }

    if (c.audible && !opts.still && c.source.sounds) {
      // HyperFrames animation: its rendered WebM is only the picture; the
      // composition's own sound files are mixed here, under the clip's volume.
      for (const cs of clipSounds(c)) {
        const a = Math.max(cs.start, R0);
        const b = Math.min(cs.end, R0 + D);
        if (b - a < 1e-3) continue;
        const s = cs.sound;
        const file = opts.soundInput?.(c.asset.id, cs.index);
        if (!file) {
          warnings.push(t("renderSrv.noSound", { id: c.clip.id, src: s.src }));
          continue;
        }
        const from = soundSourceTime(s, compositionTimeAt(c, a));
        // Media seconds per timeline second: the sound's own rate times the clip's speed.
        const rate = s.rate * c.speed;
        inputs.push(...(s.loop ? ["-stream_loop", "-1"] : []), "-ss", f(from), "-t", f((b - a) * rate), "-i", file);
        const n = inputs.filter((x) => x === "-i").length - 1;
        const label = `a${audioLabels.length}`;
        // t = seconds since this sound's first rendered sample (after atempo: timeline seconds).
        const tt = `(t+${f(a)})`;
        // The sound's own window on the timeline (before the clip's trim), for its fades (composition seconds / speed).
        const s0 = c.start + (s.start - c.srcIn) / c.speed;
        const fades = clampedFades(s);
        const fadeIn = fades.fadeIn / c.speed;
        const fadeOut = fades.fadeOut / c.speed;
        const own = [
          fadeIn > 0 ? `clip((${tt}-${f(s0)})/${f(fadeIn)},0,1)` : "",
          fadeOut > 0 ? `clip((${f(s0 + s.duration / c.speed)}-${tt})/${f(fadeOut)},0,1)` : "",
        ].filter(Boolean);
        const delayMs = Math.round((a - R0) * 1000);
        graph.push(
          `[${n}:a]asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,` +
            (rate !== 1 ? `${atempoChain(rate)},` : "") +
            clipVolumeFilter(c, tt, f(s.volume, 6), own) +
            seamFades(c, a - c.start, b - a) +
            (delayMs > 0 ? `,adelay=delays=${delayMs}:all=1` : "") +
            `[${label}]`,
        );
        audioLabels.push(label);
      }
    } else if (c.audible && !opts.still) {
      const label = `a${audioLabels.length}`;
      // "Improve voice": the cleaned file (it starts at `start` seconds of the source) instead of the clip's own sound.
      // Not for a clip played in reverse: its sound is the file's own, played backwards.
      const voice = reversed ? undefined : opts.voiceInput?.(c.clip.id);
      let an = n;
      let backwards = "";
      if (reversed) {
        // Exactly the source seconds played, [bottom, top]: reversed, the top comes first.
        const top = sourceTimeAt(c, c.start + sp.skip);
        const bottom = top - sp.take * c.speed;
        inputs.push("-vn", "-ss", f(Math.max(0, bottom)), "-t", f(top - Math.max(0, bottom)), "-i", opts.inputFor(c.asset.id, c.clip.id));
        an = inputs.filter((x) => x === "-i").length - 1;
        backwards = `atrim=duration=${f(top - Math.max(0, bottom))},areverse,asetpts=PTS-STARTPTS,`;
      } else if (voice) {
        inputs.push("-ss", f(Math.max(0, c.srcIn + sp.skip * c.speed - voice.start)), "-t", f(sp.take * c.speed), "-i", voice.file);
        an = inputs.filter((x) => x === "-i").length - 1;
      }
      const delayMs = Math.round(sp.at * 1000);
      // Fades/dissolves: volume follows the ramps (t = seconds since this clip's first rendered sample).
      const tt = `(t+${f(c.start + sp.skip)})`;
      const ds = ducking(c.clip) ? duckSettings(c.clip.audio.duck) : undefined;
      const duck = ds ? duckExpr(duckSpans(speechTl, ds), tt, ds, c.start + sp.skip, c.start + sp.skip + sp.take) : "";
      const vol = clipVolumeFilter(c, tt, undefined, duck ? [duck] : []);
      // The picture's input was opened early: its sound starts at the clip's own time.
      const lead = an === n ? (leads.get(n) ?? 0) : 0;
      graph.push(
        `[${an}:a]${lead > 0 ? `atrim=start=${f(lead)},` : ""}asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,${backwards}` +
          // Speed: atempo keeps the pitch; after it, t is timeline seconds again (volume, fades, ducking).
          (c.speed !== 1 ? `${atempoChain(c.speed)},` : "") +
          vol +
          seamFades(c, sp.skip, sp.take) +
          (delayMs > 0 ? `,adelay=delays=${delayMs}:all=1` : "") +
          `[${label}]`,
      );
      audioLabels.push(label);
    }
  }

  // Subtitles on top of everything (shifted when rendering a range).
  const subs = shiftSubtitles(project, R0, D);
  if (opts.captionsVideo && !soundOnly) {
    const n = inputs.filter((a) => a === "-i").length;
    const lead = opts.captionsLead ?? 0;
    if (lead > 0) {
      // A piece: the captions video is opened a frame and a half before the piece (whole
      // milliseconds, its own time base) and its frames get the times they have in the whole
      // render minus the piece's start, in a time base where both are whole numbers, so the
      // overlay pairs each frame with the same caption frame as a render in one go.
      const [num, den] = rateFraction(fps);
      const ss = Math.max(0, Math.floor((lead - 1.5 / fps) * 1000));
      inputs.push("-c:v", "libvpx-vp9", "-ss", f(ss / 1000, 3), "-i", opts.captionsVideo);
      const shift = ss * num - Math.round(lead * fps) * 1000 * den;
      graph.push(`[${n}:v]settb=1/${1000 * num},setpts=PTS${shift < 0 ? "-" : "+"}${Math.abs(shift)},scale=${W}:${H},format=rgba[caps]`);
    } else {
      inputs.push("-c:v", "libvpx-vp9", "-i", opts.captionsVideo);
      graph.push(`[${n}:v]setpts=PTS-STARTPTS,scale=${W}:${H},format=rgba[caps]`);
    }
    graph.push(`[${last}][caps]overlay=x=0:y=0:eof_action=pass[withcaps]`);
    last = "withcaps";
  }
  const ass = opts.captionsVideo || soundOnly || subs.subtitles.hidden || subs.subtitles.items.length === 0 ? null : buildAss(subs, W, H, k, fps);
  const fonts = opts.fontsDir ? `:fontsdir=${escapeFilterValue(opts.fontsDir)}` : "";
  if (!soundOnly) graph.push(`[${last}]${ass ? `ass=subs.ass${fonts},` : ""}format=yuv420p,${BT709_TAGS}[vout]`);

  if (!opts.still && !pictureOnly) {
    // Audio: silence of the full duration mixed with every clip's audio.
    graph.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${f(D)},aformat=sample_fmts=fltp[asil]`);
    if (audioLabels.length) {
      graph.push(
        `[asil]${audioLabels.map((l) => `[${l}]`).join("")}amix=inputs=${audioLabels.length + 1}:duration=first:dropout_transition=0:normalize=0,` +
          `atrim=duration=${f(D)}[aout]`,
      );
    } else {
      graph.push(`[asil]anull[aout]`);
    }
    // "Standard volume": one gain on the whole mix (the balance stays as edited), peaks held by a limiter only when needed.
    const tail: string[] = [];
    if (opts.master && (opts.master.gain !== 0 || opts.master.limit)) {
      if (opts.master.gain !== 0) tail.push(`volume=${f(opts.master.gain, 2)}dB`);
      if (opts.master.limit) tail.push(`alimiter=limit=${f(dbToFactor(PEAK_CEILING), 4)}:attack=5:release=50:level=false:latency=true`, "aresample=48000");
    }
    if (opts.probe) tail.push("ebur128=peak=true:framelog=quiet", "aformat=sample_fmts=fltp");
    if (tail.length) {
      const i = graph.length - 1;
      graph[i] = graph[i].replace(/\[aout\]$/, "[amixed]");
      graph.push(`[amixed]${tail.join(",")}[aout]`);
    }
  }

  const codec = videoCodecArgs(q, opts.encoder ?? "libx264");
  const audioOnly = q.videoCodec === "none";
  // Sound only: the picture's graph still has to end somewhere.
  if (audioOnly && !opts.still) graph.push("[vout]nullsink");
  const threads = opts.threads ? ["-threads", String(opts.threads)] : [];
  const globalThreads = opts.threads ? ["-filter_complex_threads", String(opts.threads)] : [];
  const audioCodec = q.videoCodec === "prores" ? ["-c:a", "pcm_s16le"] : q.videoCodec === "vp9" ? ["-c:a", "libopus", "-b:a", q.audioBitrate] : ["-c:a", "aac", "-b:a", q.audioBitrate];

  // Tag the output as BT.709 so players decode it the same way the preview does.
  const colorTags = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"];
  const script = opts.filterScriptArgs ?? ["-/filter_complex", "graph.txt"];

  const whole = [
    ...globalThreads,
    ...inputs,
    ...script,
    ...(audioOnly ? [] : ["-map", "[vout]"]),
    "-map", "[aout]",
    ...(audioOnly ? ["-vn"] : [...codec, ...threads, ...colorTags, "-r", f(fps)]),
    ...audioCodec,
    "-t", f(D),
    ...(q.videoCodec === "h264" || q.videoCodec === "hevc" || audioOnly ? ["-movflags", "+faststart"] : []),
    opts.output,
  ];
  // A piece: only the picture, cut by its number of frames (the join copies the streams and moves the index to the front).
  const picture = [...globalThreads, ...inputs, ...script, "-map", "[vout]", ...codec, ...threads, ...colorTags, "-r", f(fps), ...(opts.frames ? ["-frames:v", String(opts.frames)] : ["-t", f(D)]), opts.output];
  const sound =
    opts.probe === "only"
      ? [...globalThreads, ...inputs, ...script, "-map", "[aout]", "-t", f(D), "-f", "null", "-"]
      : [...globalThreads, ...inputs, ...script, "-map", "[aout]", ...audioCodec, "-t", f(D), opts.output];
  const args = opts.still
    ? [...globalThreads, ...inputs, ...script, "-map", "[vout]", "-frames:v", "1", "-update", "1", opts.output]
    : pictureOnly ? picture : soundOnly ? sound : whole;

  return { args, filterGraph: graph.join(";\n") + "\n", ass, files, width: W, height: H, duration: D, warnings };
}

/**
 * `volume` filter of a clip's sound at timeline time `tt`: its volume
 * (keyframes count from the clip's start), fades and dissolves, times an
 * extra constant gain and extra factors (an animation's own sound volume and fades).
 */
function clipVolumeFilter(c: ResolvedClip, tt: string, gain?: string, extra: string[] = []): string {
  const ramps = [rampExpr(c.audioIn, tt, true), rampExpr(c.audioOut, tt, false), rampExpr(c.soundIn, tt, true), rampExpr(c.soundOut, tt, false), ...extra].filter(Boolean);
  const keyed = !!c.clip.keyframes?.volume?.length;
  // "Level volume": one more constant gain.
  const lf = levelFactor(c.clip);
  if (lf !== 1) gain = f(Number(gain ?? 1) * lf, 6);
  const level = keyed ? `(${volumeExpr(c.clip, `(${tt}-${f(c.clip.start)})`)})` : f(c.clip.audio.volume, 4);
  const factors = [level, ...(gain && gain !== "1" ? [gain] : [])];
  if (!ramps.length && !keyed) return `volume=${factors.length > 1 ? f(c.clip.audio.volume * Number(gain), 6) : f(c.clip.audio.volume, 4)}`;
  return `volume='${[...factors, ...ramps].join("*")}':eval=frame`;
}

/**
 * The clip's seam fades (`SEAM_FADE`, so a cut never clicks) as `afade`
 * filters: sample accurate, unlike the `volume` expression, which is evaluated
 * once per audio frame (~21 ms). `skip`: seconds of the clip before this
 * chain's first sample; `take`: seconds this chain plays (timeline seconds; t
 * counts from 0 at the chain's first sample). A fade is applied only where the
 * chain starts or ends at the clip's real edge: a render range that begins in
 * the middle of a clip has no seam there.
 */
function seamFades(c: ResolvedClip, skip: number, take: number): string {
  const out: string[] = [];
  if (c.seamIn && skip < 1e-6) out.push(`afade=t=in:st=0:d=${f(c.seamIn.duration, 6)}`);
  if (c.seamOut && Math.abs(skip + take - c.duration) < 1e-6) {
    const d = Math.min(c.seamOut.duration, take);
    out.push(`afade=t=out:st=${f(Math.max(0, take - d), 6)}:d=${f(d, 6)}`);
  }
  return out.map((x) => `,${x}`).join("");
}

/** setpts of a clip's picture: from 0, and divided by the speed (2× → half the time). */
function ptsExpr(c: ResolvedClip): string {
  return c.speed !== 1 ? `(PTS-STARTPTS)/${f(c.speed)}` : "PTS-STARTPTS";
}

/**
 * A video picture on the output's frame grid, as the preview shows it: output frame k (time k/fps
 * after the clip's first rendered instant) is the source frame under that instant, the last one that
 * started at or before it. The input was opened `lead` source seconds early (SEEK_LEAD), so every
 * frame keeps its own time: setpts puts the clip's instant at 0 (divided by the speed), `fps` with
 * round=up gives each slot the last frame not after it, from 0, and trim ends it on the clip's last slot.
 */
function videoTiming(c: ResolvedClip, lead: number, fps: number, take: number): string {
  const shift = `PTS-${f(lead + FRAME_SLACK)}/TB`;
  return [
    // In microseconds: setpts cuts its result to a whole number of the time base's units, a millisecond in Matroska.
    "settb=AVTB",
    `setpts=${c.speed !== 1 ? `(${shift})/${f(c.speed)}` : shift}`,
    `fps=${f(fps)}:start_time=0:round=up`,
    // In whole frames (an end in seconds is rounded to the frame and could drop the last one).
    `trim=end_frame=${Math.max(1, Math.ceil(take * fps - 1e-3))}`,
    "setpts=PTS-STARTPTS",
  ].join(",");
}

/** A photo on the output's frames: one frame for each slot of its span (the looped input is opened a little longer). */
function stillTiming(c: ResolvedClip, fps: number, take: number): string {
  return `setpts=${ptsExpr(c)},trim=end_frame=${Math.max(1, Math.round(take * fps))}`;
}

/**
 * The picture of a clip played in reverse, timed like videoTiming's output (output frame k is
 * what the preview shows k/fps after the clip's first rendered instant). The source is put on
 * the grid of its steady rate (src/core/reverse.ts; the preview's reversed proxy has the same
 * frames): grid frame m stands for (g_m, g_m + d], and a reversed clip shows it while its
 * source time runs down through that interval. `given` is a reversed copy made beforehand
 * (render.ts, in chunks: memory stays bounded), read forwards from the grid frame under the
 * top; without one (a plan only printed) the frames are read in chunks here, each its own
 * input reversed on its own, joined last first. Every frame is then given the timeline time
 * it starts at ((top − g_m − d) / speed) and the output's grid picks from them as for a clip
 * played forwards. Pushes its inputs and graph lines; returns the label of the timed picture.
 */
function reversedPicture(c: ResolvedClip, file: string, given: ReversedCopy | undefined, sp: Span, fps: number, label: string, inputs: string[], graph: string[]): string {
  const rate = steadyFps(c.source.fps);
  const d = 1 / fpsValue(rate);
  const top = sourceTimeAt(c, c.start + sp.skip);
  const bottom = top - sp.take * c.speed;
  const { lo, hi } = gridFrames(top, bottom, rate);
  let head: string;
  if (given && given.lo <= lo && given.hi >= hi) {
    inputs.push("-i", given.file);
    const n = inputs.filter((x) => x === "-i").length - 1;
    head = `[${n}:v]${untaggedAsBt709(c.source.colorSpace)}trim=start_frame=${given.hi - hi}:end_frame=${given.hi - lo + 1},`;
  } else {
    const per = chunkFrames(c.source.width, c.source.height);
    const parts: string[] = [];
    for (let a = lo, i = 0; a <= hi; a += per, i++) {
      const b = Math.min(hi + 1, a + per);
      const g = a * d;
      const ss = Math.max(0, g - SEEK_LEAD);
      inputs.push("-an", "-ss", f(ss), "-t", f((b - a + 1) * d + (g - ss)), "-i", file);
      const n = inputs.filter((x) => x === "-i").length - 1;
      graph.push(
        `[${n}:v]${untaggedAsBt709(c.source.colorSpace)}setpts='max(0,PTS-${f(g - ss + FRAME_SLACK)}/TB)',fps=${fpsFraction(rate)}:start_time=0:round=up,trim=end_frame=${b - a},setpts=PTS-STARTPTS,reverse[${label}p${i}]`,
      );
      parts.unshift(`[${label}p${i}]`);
    }
    head = `${parts.join("")}${parts.length > 1 ? `concat=n=${parts.length}:v=1:a=0,` : ""}`;
  }
  // k-th frame of the reversed stream = grid frame hi − k, which starts (top − g_(hi−k) − d) / speed after the clip's instant.
  const off = top - (hi + 1) * d;
  const frames = Math.max(1, Math.ceil(sp.take * fps - 1e-3));
  graph.push(
    head +
      // The first frame starts a hair before 0 and nothing comes before it: held at 0, or `fps` would drop it.
      // A fine time base first: after the grid's `fps` it is 1/rate, and a time like 0.99999… frames would be cut to 0.
      `settb=AVTB,setpts='max(0,(N*${f(d, 9)}+${f(off, 9)}-${f(FRAME_SLACK)})/${f(c.speed)})/TB',fps=${f(fps)}:start_time=0:round=up,trim=end_frame=${frames},setpts=PTS-STARTPTS[${label}]`,
  );
  return label;
}

/** atempo filters for a speed (each atempo takes 0.5 to 2). */
function atempoChain(rate: number): string {
  const parts: string[] = [];
  let r = rate;
  while (r > 2) {
    parts.push("atempo=2");
    r /= 2;
  }
  while (r < 0.5) {
    parts.push("atempo=0.5");
    r /= 0.5;
  }
  parts.push(`atempo=${f(r)}`);
  return parts.join(",");
}

/** ffmpeg expression of a 0→1 (fade in) or 1→0 (fade out) ramp at timeline time `tt`. */
function rampExpr(r: Ramp | undefined, tt: string, rising: boolean): string {
  if (!r) return "";
  return rising
    ? `clip((${tt}-${f(r.start)})/${f(r.duration)},0,1)`
    : `clip((${f(r.start + r.duration)}-${tt})/${f(r.duration)},0,1)`;
}

/** Subtitles moved to the range's time base (items outside it dropped). */
export function shiftSubtitles(project: Project, R0: number, D: number): Project {
  if (R0 === 0) return project;
  const items = project.subtitles.items
    .filter((s) => s.end > R0 && s.start < R0 + D)
    .map((s) => ({ ...s, start: Math.max(0, s.start - R0), end: s.end - R0 }));
  return { ...project, subtitles: { ...project.subtitles, items } };
}

interface VideoChain {
  filters: string;
  x: number;
  y: number;
}

/** A clip's background-removal mask: its ffmpeg input and the picture's size. */
interface Matte {
  n: number;
  width: number;
  height: number;
  /** Source seconds the mask was opened before the clip's time. */
  lead: number;
}

function buildVideoChain(
  c: ResolvedClip,
  n: number,
  lead: number,
  tl: ResolvedTimeline,
  k: number,
  fps: number,
  sp: Span,
  vi: number,
  files: Record<string, string>,
  toneMap: boolean,
  /** Colour (clip.color): the filters that grade the picture, in RGB (gradeFilters). */
  grade: string[],
  matte?: Matte,
  /** A picture already timed (a reversed clip's, from reversedPicture): used instead of input `n`. */
  timed?: string,
): VideoChain | null {
  const frame = { width: tl.width, height: tl.height };
  const video = c.source.kind === "video";
  const parts: string[] = [timed ? `[${timed}]null` : `[${n}:v]${video ? `${untaggedAsBt709(c.source.colorSpace)}${videoTiming(c, lead, fps, sp.take)}` : stillTiming(c, fps, sp.take)}`];
  if (toneMap && video && isHdrTransfer(c.source.transfer)) parts.push(toneMapFilters(c.source.transfer));
  if (matte) {
    // "Remove background": the mask, at the picture's size and frame rate, becomes its alpha.
    const head = parts.splice(0).join(",");
    parts.push(
      `${head}[cm${vi}];[${matte.n}:v]${videoTiming(c, matte.lead, fps, sp.take)},scale=${matte.width}:${matte.height}:flags=bilinear,format=gray[mm${vi}];` +
        `[cm${vi}]scale=${matte.width}:${matte.height}[cs${vi}];[cs${vi}][mm${vi}]alphamerge`,
    );
  }

  // Flip (transform.flipH/flipV): the whole source is mirrored first (with its cutout mask), so the crop,
  // the key, the soft edge and the placement below all see the mirrored picture.
  parts.push(...flipFilters(c.clip.transform));

  // Crop (clip.crop): cut the source's edges first; the placement below is moved so the rest stays put.
  // An animated crop is a per-frame alpha mask on the whole picture instead (the picture stays put either way).
  const animCrop = hasAnimatedCrop(c.clip);
  const crop = animCrop ? null : cropOf(cropAt(c.clip, 0));
  if (crop) {
    const cw = 1 - crop.left - crop.right;
    const ch = 1 - crop.top - crop.bottom;
    parts.push(`crop=w='iw*${f(cw, 6)}':h='ih*${f(ch, 6)}':x='iw*${f(crop.left, 6)}':y='ih*${f(crop.top, 6)}'`);
  }
  const srcW = c.source.width * (crop ? 1 - crop.left - crop.right : 1);

  const key = c.clip.chromaKey?.enabled ? c.clip.chromaKey : undefined;
  if (key) {
    parts.push(`chromakey=color=${ffColor(resolveKeyColor(key.color))}:similarity=${f(key.similarity, 4)}:blend=${f(key.blend, 4)}`);
  }
  // Soft edge (crop.feather, output px): alpha ramps up from each edge of what is left, at source resolution.
  const feather = c.clip.crop?.feather ?? 0;
  const featherAt = (outWidth: number): string[] => {
    const fpx = (feather * srcW) / Math.max(1, outWidth);
    if (animCrop) {
      // Edges from the keyframes at the frame's local time (T: seconds since this chain's first frame).
      const T = `(T+${clipTime(c, sp)})`;
      const L = `(${cropExpr(c.clip, "cropLeft", T)})*W`;
      const R = `(1-(${cropExpr(c.clip, "cropRight", T)}))*W`;
      const Tp = `(${cropExpr(c.clip, "cropTop", T)})*H`;
      const B = `(1-(${cropExpr(c.clip, "cropBottom", T)}))*H`;
      const ramp = `clip(min(min(X+0.5-${L},${R}-X-0.5),min(Y+0.5-${Tp},${B}-Y-0.5))/${f(Math.max(0.5, fpx), 3)},0,1)`;
      return ["format=yuva420p", `geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='alpha(X,Y)*${ramp}'`];
    }
    if (fpx < 0.5) return [];
    const ramp = `clip(min(min(X+0.5,W-X-0.5),min(Y+0.5,H-Y-0.5))/${f(fpx, 3)},0,1)`;
    return ["format=yuva420p", `geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='alpha(X,Y)*${ramp}'`];
  };
  // RGB sources (PNG/JPG) are converted to YUV with BT.709, matching the
  // output tag below and how the browser shows them in the preview. Video
  // sources keep their YUV values untouched; a graded one (clip.color) is RGB
  // when it gets here, like a picture.
  const matrix = c.source.kind === "image" || grade.length ? ":out_color_matrix=bt709:out_range=tv" : "";

  let x: number;
  let y: number;
  if (hasAnimatedGeometry(c.clip)) {
    const base = placeClip({ width: c.source.width, height: c.source.height }, frame, { ...c.clip.transform, scale: 1 });
    parts.push(...featherAt(croppedPlacement(base, crop).width));
    parts.push(...grade);
    parts.push(...(animCrop ? null : coveringPan(c, frame, k, fps, sp, matrix, crop)) ?? animatedGeometry(c, frame, k, fps, sp, matrix, crop));
    x = 0;
    y = 0;
  } else {
    // Static geometry (keyframes with a single value still apply).
    const tr = { ...c.clip.transform };
    for (const prop of ["x", "y", "scale", "rotation"] as const) {
      const kf = c.clip.keyframes?.[prop];
      if (kf?.length) tr[prop] = kf[0].v;
    }
    const p = croppedPlacement(placeClip({ width: c.source.width, height: c.source.height }, frame, tr), crop);
    const soft = featherAt(p.width);
    parts.push(...soft);
    if (p.rotation % 360 === 0) {
      const vr = visibleRegion(p, frame);
      if (!vr) return null;
      const { src, dst } = vr;
      const cropped = src.x > 1e-6 || src.y > 1e-6 || src.width < 1 - 1e-6 || src.height < 1 - 1e-6;
      if (cropped) {
        // Crop before the chroma key (cheaper; the key only looks at a few neighbor pixels),
        // but after a soft edge, which must ramp from the picture's own edges.
        parts.splice(soft.length ? parts.length : key ? parts.length - 1 : parts.length, 0, `crop=w='iw*${f(src.width)}':h='ih*${f(src.height)}':x='iw*${f(src.x)}':y='ih*${f(src.y)}'`);
      }
      const w = even(dst.width * k);
      const h = even(dst.height * k);
      // Colour after the key (which must see the source's own colours) and on the part that shows only.
      parts.push(...grade);
      parts.push(`scale=${w}:${h}:flags=lanczos${matrix}`, "setsar=1", "format=yuva420p");
      x = Math.round(dst.x * k);
      y = Math.round(dst.y * k);
    } else {
      const w = even(p.width * k);
      const h = even(p.height * k);
      const rad = (p.rotation * Math.PI) / 180;
      const b = rotatedBounds(w, h, p.rotation);
      parts.push(
        ...grade,
        `scale=${w}:${h}:flags=lanczos${matrix}`,
        "setsar=1",
        "format=yuva420p",
        `rotate=a=${f(rad)}:ow=${even(b.width)}:oh=${even(b.height)}:c=none`,
      );
      x = Math.round(p.cx * k - even(b.width) / 2);
      y = Math.round(p.cy * k - even(b.height) / 2);
    }
  }

  parts.push(...opacityFilters(c, sp, fps, `op${vi}`, files));
  parts.push(...placeAt(sp.at));
  return { filters: parts.join(","), x, y };
}

/** The `.cube` text of the last grades made (a plan is built once per piece of a render: the table is worked out once). */
const bakedCubes = new Map<string, string>();

/**
 * Colour (`clip.color`): the clip's look, controls and LUT file as ONE 3D
 * table (src/core/color-grade.ts, the same the preview reads), written next to
 * the graph as `grade-<n>.cube` and applied with lut3d in RGB. Trilinear, as
 * the graphics card reads it in the preview. Nothing when the settings change
 * nothing. The picture leaves as RGBA: the scale that follows makes it BT.709.
 *
 * A colour that changes over time (keyframes on its controls) is a row of
 * tables (`colorSamples`) and each frame the mix of two of them
 * (`colorMixAt`, worked out here for every frame of the span from the frame's
 * own time, as the opacity is): the picture goes through two branches, the
 * tables of even samples on one and of odd samples on the other, each lut3d
 * on only for the frames that read its table (`enable`, by the frame's own
 * time, half a frame of room on each side), and `mix` joins the two with that
 * frame's weights, sent by a command file (`<name>.cmd`) from the second
 * branch, right before the mix: the command reaches it before that frame does.
 */
function gradeFilters(c: ResolvedClip, sp: Span, fps: number, name: string, files: Record<string, string>, lutFile: PlanOptions["lutFile"]): string[] {
  const clip = c.clip;
  if (!clip.color) return [];
  const file = clip.color.lut ? lutFile?.(clip.color.lut) : undefined;
  /** The `.cube` file of one colour, written once whatever clips and samples share it. */
  const table = (color: ColorSettings): string => {
    const key = colorKey(color, file?.id);
    let text = bakedCubes.get(key);
    if (!text) {
      text = cubeText(bakeLut(color, file?.cube));
      if (bakedCubes.size >= 40) bakedCubes.delete(bakedCubes.keys().next().value!);
      bakedCubes.set(key, text);
    }
    let cube = Object.keys(files).find((n) => n.startsWith("grade-") && files[n] === text);
    if (!cube) {
      cube = `grade-${Object.keys(files).filter((n) => n.startsWith("grade-")).length}.cube`;
      files[cube] = text;
    }
    return cube;
  };
  // The conversion to RGB is a filter of its own, never left to ffmpeg: an automatic one may be put before
  // the filter that tags an untagged video as BT.709, and would then read it as BT.601 (other colours).
  // A video's values are read as BT.709, as the rest of the render shows them; a picture by its own tags.
  const toRgb = [c.source.kind === "video" ? "scale=in_color_matrix=bt709" : "scale", "format=rgba"];
  const samples = colorSamples(clip);
  if (!samples) {
    const color = colorAt(clip, 0)!;
    if (colorIsNeutral(color, file?.cube)) return [];
    return [...toRgb, `lut3d=file=${table(color)}:interp=trilinear`];
  }

  const frames = Math.ceil(sp.take * fps - 1e-6);
  const local = c.start + sp.skip - clip.start + TIME_SLACK;
  /** The frames of this span that read each sample's table. */
  const reads: number[][] = samples.map(() => []);
  /** Each sample's table file, made when a frame first reads it (a piece writes only the tables its frames need). */
  const names: (string | undefined)[] = [];
  const nameOf = (j: number) => (names[j] ??= table(samples[j].color));
  const commands: string[] = [];
  let first = "1 0";
  let prev = "";
  for (let i = 0; i < frames; i++) {
    const m = colorMixAt(samples, local + i / fps);
    // Two samples with the same table (a control held between them): the first alone, nothing to mix.
    const one = m.a === m.b || nameOf(m.a) === nameOf(m.b);
    // Even samples are on the first branch, odd ones on the second; b's share of the frame is its weight.
    const share = one ? m.a % 2 : m.a % 2 === 0 ? m.w : 1 - m.w;
    reads[m.a].push(i);
    if (!one) reads[m.b].push(i);
    const weights = `${f(1 - share, 4)} ${f(share, 4)}`;
    if (i === 0) first = weights;
    if (weights !== prev) commands.push(`${f(Math.max(0, i / fps - 0.5 / fps))} mix@${name} weights '${weights}';`);
    prev = weights;
  }
  files[`${name}.cmd`] = commands.join("\n") + "\n";
  const branch = (odd: number): string[] =>
    samples.flatMap((_s, j) => {
      if (j % 2 !== odd || !reads[j].length) return [];
      // Runs of frames in a row, as spans of time: a frame's time is never at the edge of one.
      const spans: string[] = [];
      let from = reads[j][0];
      reads[j].forEach((i, n) => {
        const next = reads[j][n + 1];
        if (next === i + 1) return;
        spans.push(`between(t,${f((from - 0.5) / fps)},${f((i + 0.5) / fps)})`);
        if (next !== undefined) from = next;
      });
      return [`lut3d=file=${nameOf(j)}:interp=trilinear:enable='${spans.join("+")}'`];
    });
  const a = branch(0);
  const b = [...branch(1), `sendcmd=f=${name}.cmd`];
  return [
    ...toRgb,
    `split[${name}a][${name}b];[${name}a]${a.length ? a.join(",") : "null"}[${name}a2];[${name}b]${b.join(",")}[${name}b2];[${name}a2][${name}b2]mix@${name}=inputs=2:weights='${first}':scale=1`,
  ];
}

/** The clip's flips as ffmpeg filters (none when it is not mirrored). */
function flipFilters(t: { flipH?: boolean; flipV?: boolean }): string[] {
  const fl = flipOf(t);
  return fl ? [...(fl.h ? ["hflip"] : []), ...(fl.v ? ["vflip"] : [])] : [];
}

/** Opacity: constant → lut; changing (keyframes, fades, dissolves) → per-frame commands (file `<name>.cmd`). */
function opacityFilters(c: ResolvedClip, sp: Span, fps: number, name: string, files: Record<string, string>): string[] {
  if (hasAnimatedOpacity(c)) {
    const lines: string[] = [];
    let prev = NaN;
    const frames = Math.ceil(sp.take * fps - 1e-6);
    for (let i = 0; i < frames; i++) {
      const tau = i / fps;
      const v = Math.round(opacityAt(c, c.start + sp.skip + tau + TIME_SLACK) * 1000) / 1000;
      if (v !== prev) lines.push(`${f(Math.max(0, tau - 0.5 / fps))} lut@${name} a val*${f(v, 3)};`);
      prev = v;
    }
    files[`${name}.cmd`] = lines.join("\n") + "\n";
    return [`sendcmd=f=${name}.cmd`, `lut@${name}=a='val*${f(opacityAt(c, c.start + sp.skip + TIME_SLACK), 3)}'`];
  }
  const opacity = opacityAt(c, c.start);
  return opacity < 1 ? [`lut=a='val*${f(opacity, 4)}'`] : [];
}

/**
 * `clip.backdrop`: the clip's picture scaled to cover the frame, centered,
 * blurred (gblur, sigma from backdropSigma), with the clip's opacity. A
 * full-frame layer drawn just under the clip.
 */
function backdropChain(
  c: ResolvedClip,
  n: number,
  lead: number,
  tl: ResolvedTimeline,
  k: number,
  fps: number,
  sp: Span,
  vi: number,
  files: Record<string, string>,
  toneMap: boolean,
  /** Colour (clip.color): the same grade as the clip's own picture. */
  grade: string[],
  /** A picture already timed (a reversed clip's): used instead of input `n`. */
  timed?: string,
): string {
  const frame = { width: tl.width, height: tl.height };
  const W = even(frame.width * k);
  const H = even(frame.height * k);
  const p = backdropPlacement({ width: c.source.width, height: c.source.height }, frame);
  const video = c.source.kind === "video";
  const parts: string[] = [timed ? `[${timed}]null` : `[${n}:v]${video ? `${untaggedAsBt709(c.source.colorSpace)}${videoTiming(c, lead, fps, sp.take)}` : stillTiming(c, fps, sp.take)}`];
  if (toneMap && video && isHdrTransfer(c.source.transfer)) parts.push(toneMapFilters(c.source.transfer));
  parts.push(...flipFilters(c.clip.transform), ...grade);
  const matrix = c.source.kind === "image" || grade.length ? ":out_color_matrix=bt709:out_range=tv" : "";
  parts.push(
    `scale=${even(p.width * k)}:${even(p.height * k)}:flags=bilinear${matrix}`,
    `crop=${W}:${H}:(iw-${W})/2:(ih-${H})/2`,
    "setsar=1",
  );
  const sigma = backdropSigma(c.clip.backdrop?.blur ?? 0.5, frame) * k;
  if (sigma > 0.05) parts.push(`gblur=sigma=${f(sigma, 3)}:steps=3`);
  parts.push("format=yuva420p", ...opacityFilters(c, sp, fps, `bd${vi}op`, files));
  parts.push(...placeAt(sp.at));
  return parts.join(",");
}

/**
 * A picture that only moves (x/y keyframes; size and rotation fixed, no
 * rotation) and covers the whole frame all the time: what auto reframe
 * writes. Much cheaper than animatedGeometry, which works on a canvas up to
 * 3× the frame: per frame, the part of the source under the frame (plus a
 * margin for the scaler) is cut out at whole source pixels, scaled, and the
 * frame cut from it at the right output pixel. Null when it does not apply.
 */
function coveringPan(c: ResolvedClip, frame: { width: number; height: number }, k: number, fps: number, sp: Span, matrix: string, crop: CropRect | null): string[] | null {
  if (isAnimatedProp(c.clip, "scale") || isAnimatedProp(c.clip, "rotation")) return null;
  const tr = { ...c.clip.transform };
  for (const prop of ["scale", "rotation"] as const) {
    const kf = c.clip.keyframes?.[prop];
    if (kf?.length) tr[prop] = kf[0].v;
  }
  if (tr.rotation % 360 !== 0) return null;
  // The placed picture (after the crop) with the clip's position at 0, 0: its size and where its centre sits from x, y.
  const p = croppedPlacement(placeClip({ width: c.source.width, height: c.source.height }, frame, { ...tr, x: 0, y: 0 }), crop);
  const [x0, x1] = valueRange(c.clip, "x", frame.width / 2);
  const [y0, y1] = valueRange(c.clip, "y", frame.height / 2);
  // It covers the frame at both ends of the moves, so in between too (no ease overshoots).
  const tol = 0.25;
  if (x1 + p.cx - p.width / 2 > tol || x0 + p.cx + p.width / 2 < frame.width - tol) return null;
  if (y1 + p.cy - p.height / 2 > tol || y0 + p.cy + p.height / 2 < frame.height - tol) return null;

  const OW = even(frame.width * k);
  const OH = even(frame.height * k);
  // The source (after the crop) at a known size: a no-op unless the crop rounded it or the pixels are not square.
  const SW = Math.max(2, Math.round(c.source.width * (crop ? 1 - crop.left - crop.right : 1)));
  const SH = Math.max(2, Math.round(c.source.height * (crop ? 1 - crop.top - crop.bottom : 1)));
  // Output px per source px.
  const sx = (p.width * k) / SW;
  const sy = (p.height * k) / SH;
  // Source px kept around the frame, so the scaler's kernel never reaches the cut edge.
  const mx = 2 * Math.ceil(2 / Math.min(1, sx)) + 2;
  const my = 2 * Math.ceil(2 / Math.min(1, sy)) + 2;
  const evenUp = (v: number) => 2 * Math.ceil(v / 2);
  const WW = Math.min(SW, evenUp(OW / sx + 2 * mx + 2));
  const WH = Math.min(SH, evenUp(OH / sy + 2 * my + 2));
  const SWW = Math.max(OW, Math.round(WW * sx));
  const SWH = Math.max(OH, Math.round(WH * sy));
  const ax = SWW / WW;
  const ay = SWH / WH;

  // Local time (s from clip.start) of the frame: `n` counts the chain's frames from 0.
  const T = `(n/${f(fps)}+${clipTime(c, sp)})`;
  // Source px from the picture's left (top) edge to the frame's left (top) edge.
  const srcX = `((${f(p.width / 2 - p.cx)}-(${propExpr(c.clip, "x", T, frame.width / 2)}))*${f(k / sx, 9)})`;
  const srcY = `((${f(p.height / 2 - p.cy)}-(${propExpr(c.clip, "y", T, frame.height / 2)}))*${f(k / sy, 9)})`;
  // The window's corner, on even source px (chroma), and the frame's corner inside the scaled window.
  const win = (src: string, m: number, max: number) => `clip(2*floor((${src}-${m})/2),0,${max})`;
  const inner = (src: string, m: number, max: number, a: number, room: number) =>
    `st(0,${src});clip(round((ld(0)-${win("ld(0)", m, max)})*${f(a, 9)}),0,${room})`;
  return [
    `scale=${SW}:${SH}:flags=lanczos`,
    `crop=w=${WW}:h=${WH}:x='${win(srcX, mx, SW - WW)}':y='${win(srcY, my, SH - WH)}':exact=1`,
    `scale=${SWW}:${SWH}:flags=lanczos${matrix}`,
    `crop=w=${OW}:h=${OH}:x='${inner(srcX, mx, SW - WW, ax, SWW - OW)}':y='${inner(srcY, my, SH - WH, ay, SWH - OH)}':exact=1`,
    "setsar=1",
    "format=yuva420p",
  ];
}

/**
 * Position/zoom/rotation that change over time. The clip is stretched onto a
 * transparent canvas the shape of the frame (k× larger when it is zoomed in,
 * to keep detail), then `perspective` moves the canvas corners to where the
 * clip's corners are at each frame. The result is a full-frame layer.
 */
function animatedGeometry(c: ResolvedClip, frame: { width: number; height: number }, k: number, fps: number, sp: Span, matrix: string, crop: CropRect | null): string[] {
  const base = placeClip({ width: c.source.width, height: c.source.height }, frame, { ...c.clip.transform, scale: 1 });
  const maxScale = valueRange(c.clip, "scale", 1)[1];
  const kc = Math.min(3, Math.max(1, (base.width * maxScale) / frame.width, (base.height * maxScale) / frame.height));
  const OW = even(frame.width * k);
  const OH = even(frame.height * k);
  const CW = even(frame.width * k * kc);
  const CH = even(frame.height * k * kc);
  const sx = CW / frame.width;
  const sy = CH / frame.height;
  // 2 transparent pixels around the content: the canvas edge (which perspective repeats) stays clear.
  const bu = 2 / (CW - 4);
  const bv = 2 / (CH - 4);

  // Local time (s from clip.start) of the frame being drawn: perspective's `in` counts frames from 1.
  const T = `((in-1)/${f(fps)}+${clipTime(c, sp)})`;
  const S = propExpr(c.clip, "scale", T, 1);
  const R = `(${propExpr(c.clip, "rotation", T, 0)})*PI/180`;
  const CX = propExpr(c.clip, "x", T, frame.width / 2);
  const CY = propExpr(c.clip, "y", T, frame.height / 2);
  // u, v: 0–1 across what is left after the crop, mapped to the whole source's box.
  const corner = (u: number, v: number) => {
    const fu = crop ? crop.left + u * (1 - crop.left - crop.right) : u;
    const fv = crop ? crop.top + v * (1 - crop.top - crop.bottom) : v;
    const dx = `(${crop ? f(fu - 0.5, 6) : f(fu - 0.5)}*${f(base.width)}*(${S}))`;
    const dy = `(${crop ? f(fv - 0.5, 6) : f(fv - 0.5)}*${f(base.height)}*(${S}))`;
    return {
      x: `'((${CX})+${dx}*cos(${R})-${dy}*sin(${R}))*${f(sx)}'`,
      y: `'((${CY})+${dx}*sin(${R})+${dy}*cos(${R}))*${f(sy)}'`,
    };
  };
  const c0 = corner(-bu, -bv);
  const c1 = corner(1 + bu, -bv);
  const c2 = corner(-bu, 1 + bv);
  const c3 = corner(1 + bu, 1 + bv);
  const parts = [
    `scale=${CW - 4}:${CH - 4}:flags=lanczos${matrix}`,
    "setsar=1",
    "format=yuva420p",
    `pad=${CW}:${CH}:2:2:color=black@0`,
    `perspective=x0=${c0.x}:y0=${c0.y}:x1=${c1.x}:y1=${c1.y}:x2=${c2.x}:y2=${c2.y}:x3=${c3.x}:y3=${c3.y}:interpolation=linear:sense=destination:eval=frame`,
  ];
  if (CW !== OW || CH !== OH) parts.push(`scale=${OW}:${OH}:flags=bicubic`);
  return parts;
}

/** Escapes a value for use inside a filter option (colons, backslashes, quotes). */
function escapeFilterValue(v: string): string {
  return "'" + v.replace(/\\/g, "/").replace(/'/g, "'\\''").replace(/:/g, "\\:") + "'";
}

/** `-c:v …` and rate control of the output picture. */
function videoCodecArgs(q: PlanQuality, encoder: H264Encoder): string[] {
  const kbps = q.videoKbps;
  // An average bitrate, capped at 1.5× (VBV) so players can stream it.
  const vbr = (k: number) => ["-b:v", `${k}k`, "-maxrate", `${Math.round(k * 1.5)}k`, "-bufsize", `${k * 2}k`];
  switch (q.videoCodec) {
    case "prores":
      return ["-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le"];
    case "hevc":
      // x265 at about the same look as x264's CRF (x265 CRF 28 ≈ x264 23); hvc1 so Apple players open it.
      return ["-c:v", "libx265", "-preset", q.preset, ...(kbps ? vbr(kbps) : ["-crf", String(Math.min(51, q.crf + 4))]), "-pix_fmt", "yuv420p", "-tag:v", "hvc1", "-x265-params", "log-level=error"];
    case "vp9":
      // Constant quality (CRF with -b:v 0), or the average bitrate; row-mt keeps it from being very slow.
      return ["-c:v", "libvpx-vp9", ...(kbps ? vbr(kbps) : ["-crf", String(Math.min(63, q.crf + 14)), "-b:v", "0"]), "-deadline", "good", "-cpu-used", "4", "-row-mt", "1", "-pix_fmt", "yuv420p"];
    case "none":
      return [];
    default:
      return kbps ? h264BitrateArgs(encoder, q.preset, kbps) : h264OutputArgs(encoder, { crf: q.crf, preset: q.preset });
  }
}
