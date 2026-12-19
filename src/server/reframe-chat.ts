/**
 * Auto reframe for the assistant: the same analysis and keyframes as the
 * person's dialog (src/server/reframe.ts), as two tools of the `editor` server.
 *
 *   reframe_people({ clip, time?, spread? })
 *       the people the detector finds in one frame of the clip (or `spread`
 *       frames side by side), numbered on the picture the model gets, each with
 *       the `target` to hand to auto_reframe (and, when the mouths were read,
 *       how much each one's mouth moves): how the assistant does the dialog's
 *       "click the person to follow";
 *   auto_reframe({ clip, target?, framing?, smoothness?, center?, offset?, all?, follow?, transition?, wait_seconds? })
 *       starts the analysis, waits for it and answers what the track says about
 *       its own result (someone followed all the time? the camera left for
 *       another place of the picture? other people around?) with the timeline
 *       times to look at with `screenshot`: a reframe is never reported as done
 *       before it was looked at. A new target on a clip whose analysis is
 *       cached is applied at once (no job). `follow: "speaker"` ("Who speaks")
 *       cuts the clip at every change of speaker and lists the pieces.
 *
 * The `<speaker-check>` block (`speakerCheckFor`): when "Who speaks" leaves
 * pieces whose person is not clear, the interface sends one message to the
 * open conversation with their clip ids; the block lists them for the model
 * (src/core/reframe-speaker.ts, `speakerCheckBlock`).
 *
 * Times the model gives and gets are TIMELINE seconds (as `screenshot`); only a
 * `target` carries source seconds, copied as it came. Tool texts are English:
 * the model answers the person in the interface's language.
 */
import path from "node:path";
import { z } from "zod";
import { frameRgb } from "../core/reframe-analyze.js";
import { mouthActivity, speakerCheckBlock, targetSide, SPEAKER_CHECK_MAX, type SpeakerCheckLine } from "../core/reframe-speaker.js";
import { iou, reviewTrack, trackPeople, type ReframeSettings, type ReframeTarget, type ReframeTrack } from "../core/reframe.js";
import type { MediaInfo } from "../core/probe.js";
import type { ReframeRange } from "../core/reframe-analyze.js";
import type { ReframeSpeakerResult } from "./types.js";
import { t } from "../i18n/index.js";
import { clipSpeed, type Clip, type Project } from "../schema/project.js";
import { errorResult, textResult, type ChatExtension, type ToolResult } from "./chat-extensions.js";
import type { JobQueue } from "./jobs.js";
import { ReframeError, type Reframes } from "./reframe.js";
import { drawLabel, fill, jpeg, type Canvas } from "./visual-log-sheets.js";

export interface ReframeChatHost {
  project(): Project;
  jobs: JobQueue;
}

/** The `<speaker-check>` block for the pieces a chat message names (clip ids), from the project and the last "Who speaks" run. */
export function speakerCheckFor(reframes: Reframes, project: Project, clips: readonly string[]): string {
  const lines: SpeakerCheckLine[] = [];
  for (const id of clips.slice(0, SPEAKER_CHECK_MAX)) {
    const c = project.clips.find((x) => x.id === id);
    if (!c?.reframe) continue;
    let end = c.start;
    try {
      end = clipEnd(c, reframes.source(id).range);
    } catch {
      /* not a video any more: its start only */
    }
    const info = reframes.pieceInfo(id);
    lines.push({ clip: id, start: c.start, end, ...(c.reframe.target ? { target: c.reframe.target } : {}), ...(info?.doubt ? { doubt: info.doubt } : {}), ...(info?.text ? { text: info.text } : {}) });
  }
  return speakerCheckBlock(lines);
}

/** Longest wait of one auto_reframe call (s); the analysis goes on after it. */
const WAIT_MAX = 1800;
const WAIT_DEFAULT = 600;
/** Most instants a result asks the model to look at, per clip. */
const CHECK_MAX = 10;
/** Share of frames with two people or more from which the model is told to check who is framed. */
const CROWDED_NOTE = 0.1;

/** One colour per person on the picture (the number is drawn too). */
const COLOURS: [number, number, number][] = [
  [255, 64, 64],
  [64, 200, 255],
  [255, 208, 0],
  [96, 224, 96],
  [224, 96, 255],
  [255, 144, 48],
];

const MODEL_MISSING =
  "The auto reframe model is not downloaded on this computer (YOLOX-s, about 36 MB). Ask the person to download it in Settings › Performance (or from the Auto reframe window: right click on a clip), then try again. Until then frame the clip yourself: transform.fit \"cover\" with x/y (and keyframes when the subject moves), checked with screenshot.";

const FACE_MODEL_MISSING =
  'The face model "Who speaks" needs is not downloaded on this computer (MediaPipe Face Landmarker, about 5 MB). Ask the person to download it in Settings › Performance (or from the Auto reframe window, "Who speaks"), then try again. Until then cut the clip yourself where the speaker changes and reframe each piece with its own target (reframe_people, auto_reframe).';

const NEXT_CHECK = "Not finished yet: screenshot the `check` times of each clip and confirm the framed person is the right one before you report it. Fix and check again when it is not.";

const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** Frames side by side: the longest side of each. */
const SPREAD_SIDE = 480;
/** No spread frame this close to the clip's edges (s). */
const SPREAD_EDGE = 0.2;

/** Copies a picture into a canvas at x. */
function blit(dst: Canvas, src: Canvas, x0: number): void {
  for (let y = 0; y < src.height && y < dst.height; y++) {
    src.data.copy(dst.data, (y * dst.width + x0) * 3, y * src.width * 3, (y + 1) * src.width * 3);
  }
}

/** How much a detected person's mouth moves over the second around `t` (the cached track's mouths), or undefined. */
function mouthNear(track: ReframeTrack | null, box: readonly number[], t: number): number | undefined {
  if (!track?.mouth) return undefined;
  let best: { a: number | null; o: number } | null = null;
  for (const p of trackPeople(track.frames, track.cuts)) {
    const near = p.frames.reduce<{ t: number; box: number[] } | null>((b, f) => (!b || Math.abs(f.t - t) < Math.abs(b.t - t) ? f : b), null);
    if (!near || Math.abs(near.t - t) > 0.5) continue;
    const o = iou(near.box, box);
    if (o > 0.3 && (!best || o > best.o)) best = { a: mouthActivity(p, { start: t - 0.5, end: t + 0.5 }, track.fps), o };
  }
  return best?.a == null ? undefined : r3(best.a);
}

function outline(c: Canvas, x1: number, y1: number, x2: number, y2: number, rgb: readonly [number, number, number], w = 3): void {
  fill(c, x1, y1, x2 - x1, w, rgb);
  fill(c, x1, y2 - w, x2 - x1, w, rgb);
  fill(c, x1, y1, w, y2 - y1, rgb);
  fill(c, x2 - w, y1, w, y2 - y1, rgb);
}

const side = (cx: number) => (cx < 0.38 ? "left" : cx > 0.62 ? "right" : "centre");

/** Timeline ↔ source seconds through a clip (a reframed clip is a video: `reverse` applies as it is). */
const clipEnd = (c: Clip, range: ReframeRange) => c.start + (range.end - c.in) / clipSpeed(c);
const toSource = (c: Clip, time: number, range: ReframeRange) => (c.reverse ? range.end - (time - c.start) * clipSpeed(c) : c.in + (time - c.start) * clipSpeed(c));
const toTimeline = (c: Clip, source: number, range: ReframeRange) => (c.reverse ? c.start + (range.end - source) / clipSpeed(c) : c.start + (source - c.in) / clipSpeed(c));

export function reframeChatExtension(reframes: Reframes, h: ReframeChatHost): ChatExtension {
  /** The analysis an auto_reframe call is waiting for, by clip: a repeated call goes on waiting. */
  const waiting = new Map<string, { key: string; job: string }>();
  const refusal = (e: unknown): ToolResult => {
    if (e instanceof ReframeError)
      return errorResult(e.code === "model-missing" ? MODEL_MISSING : e.code === "face-model-missing" ? FACE_MODEL_MISSING : e.status === 404 ? `There is no such clip. Clips: ${h.project().clips.map((c) => c.id).join(", ") || "(none)"}.` : e.message);
    return errorResult(`Auto reframe failed: ${(e as Error).message}`);
  };

  /** reframe_people with `spread`: several instants side by side. */
  const spreadPeople = async (clip: Clip, info: MediaInfo, range: ReframeRange, end: number, n: number): Promise<ToolResult> => {
    const lo = clip.start + Math.min(SPREAD_EDGE, (end - clip.start) / 4);
    const hi = end - Math.min(SPREAD_EDGE, (end - clip.start) / 4);
    const times = Array.from({ length: n }, (_, k) => (n === 1 ? (lo + hi) / 2 : lo + ((hi - lo) * k) / (n - 1)));
    const track = await reframes.trackOf(clip.id, { any: true }).catch(() => null);
    const parts: { canvas: Canvas; time: number; people: unknown[] }[] = [];
    for (const time of times) {
      const at = Math.min(range.end, Math.max(range.start, toSource(clip, time, range)));
      const found = await reframes.detect(clip.id, at);
      const frame = await frameRgb(info, found.t, SPREAD_SIDE);
      const canvas: Canvas = { data: frame.data, width: frame.width, height: frame.height };
      const people = [...found.people].sort((a, b) => a.box[0] + a.box[2] - (b.box[0] + b.box[2]));
      people.forEach((p, k) => {
        const [x1, y1, x2, y2] = [p.box[0] * frame.width, p.box[1] * frame.height, p.box[2] * frame.width, p.box[3] * frame.height].map(Math.round);
        outline(canvas, x1, y1, x2, y2, COLOURS[k % COLOURS.length]);
        drawLabel(canvas, Math.max(0, Math.min(frame.width - 40, x1)), y1 >= 31 ? y1 - 31 : Math.min(frame.height - 32, y1), String(k + 1));
      });
      parts.push({
        canvas,
        time: r2(toTimeline(clip, found.t, range)),
        people: people.map((p, k) => {
          const mouth = mouthNear(track, p.box, found.t);
          return { n: k + 1, side: side((p.box[0] + p.box[2]) / 2), height: r2(p.box[3] - p.box[1]), score: p.score, target: { t: found.t, box: p.box }, ...(mouth !== undefined ? { mouth } : {}) };
        }),
      });
    }
    const gap = 8;
    const width = parts.reduce((w, p) => w + p.canvas.width, 0) + gap * (parts.length - 1);
    const height = Math.max(...parts.map((p) => p.canvas.height));
    const sheet: Canvas = { data: Buffer.alloc(width * height * 3), width, height };
    let x = 0;
    for (const p of parts) {
      blit(sheet, p.canvas, x);
      x += p.canvas.width + gap;
    }
    const body = {
      clip: clip.id,
      frames: parts.map((p) => ({ time: p.time, people: p.people })),
      note: "The frames are side by side, left to right in time; in each one the people are numbered left to right. `mouth` (when given): how much that person's mouth moves around that instant; the one who speaks moves it more. Pass the chosen person's `target` to auto_reframe as it is.",
    };
    return { content: [{ type: "text", text: JSON.stringify(body) }, { type: "image", data: (await jpeg(sheet)).toString("base64"), mimeType: "image/jpeg" }] };
  };

  /** What "Who speaks" did: the pieces in timeline order, with who each one follows and how sure that is. */
  const speakerAnswer = (res: ReframeSpeakerResult | undefined) => {
    const p = h.project();
    const pieces = (res?.pieces ?? []).flatMap((id) => {
      const c = p.clips.find((x) => x.id === id);
      if (!c?.reframe) return [];
      const info = reframes.pieceInfo(id);
      let end = c.start;
      try {
        end = clipEnd(c, reframes.source(id).range);
      } catch {
        /* removed meanwhile */
      }
      return [
        {
          clip: id,
          timeline: { start: r2(c.start), end: r2(end) },
          ...(c.reframe.target ? { followed: targetSide(c.reframe.target) } : {}),
          sure: !c.reframe.unsure,
          ...(info?.doubt && c.reframe.unsure ? { doubt: info.doubt } : {}),
          ...(info?.text ? { said: info.text.length > 200 ? `${info.text.slice(0, 200)}…` : info.text } : {}),
        },
      ];
    });
    const unsure = pieces.filter((x) => !x.sure).length;
    return {
      status: "done",
      pieces,
      next: unsure
        ? `The clip was cut into ${pieces.length} pieces. ${unsure} of them are not sure (sure: false): for each, call reframe_people({ clip, spread: 4 }), decide who speaks (mouth open and moving, gestures, who the others look at, what is said) and call auto_reframe({ clip, target }) with that person's target (instant; call it also when the current person is right). When two people speak in one piece for more than about 2 seconds each, say so instead: the person can cut it. Then screenshot a few sure pieces to validate them.`
        : `The clip was cut into ${pieces.length} pieces, each on the one who speaks. Take a screenshot just after the start of a few of them to validate them before you report it.`,
    };
  };

  /** What the finished reframe of a clip says about itself, in timeline seconds. */
  const report = async (clipId: string, target: ReframeTarget | undefined) => {
    const { clip, range } = reframes.source(clipId);
    const track = await reframes.trackOf(clipId);
    const start = r2(clip.start);
    const end = r2(clipEnd(clip, range));
    if (!track) return { clip: clipId, timeline: { start, end }, note: "No track was found for this clip: look at it with screenshot." };
    const rv = reviewTrack(track, range, clip.reframe?.target);
    const tl = (s: number) => r2(Math.min(end, Math.max(start, toTimeline(clip, s, range))));
    const len = end - start;
    const edge = Math.min(0.3, len / 4);
    // After a cut or a switch the camera has landed: look a moment later.
    const check = [...new Set([start + edge, (start + end) / 2, end - edge, ...rv.cuts.map((c) => tl(c) + 0.2), ...rv.switches.map((s) => tl(s) + 0.2)].map((v) => r2(Math.min(end, v))))].sort((a, b) => a - b);
    const notes: string[] = [];
    if (target && rv.targetFound === false) notes.push("The person you chose was NOT found at that time (the box matched nobody the tracker followed), so the most prominent person was followed instead: call reframe_people again at an instant where that person is clearly seen and repeat with its target.");
    if (rv.switches.length) notes.push("At `switches` the camera left for another place of the picture inside a shot: the person was lost and someone else may have been taken. Look just after each one.");
    if (rv.empty.length) notes.push("In `nobody` no person was found and the camera holds its place.");
    if ((track.crowded ?? 0) >= CROWDED_NOTE) notes.push("Other people share the picture: check that the framed person is the right one (the one speaking, when someone speaks).");
    return {
      clip: clipId,
      timeline: { start, end },
      followed: rv.followed,
      ...(target ? { target_found: rv.targetFound !== false } : {}),
      ...(track.crowded !== undefined ? { crowded: track.crowded } : {}),
      ...(rv.cuts.length ? { cuts: rv.cuts.map(tl) } : {}),
      ...(rv.switches.length ? { switches: rv.switches.map(tl) } : {}),
      ...(rv.empty.length ? { nobody: rv.empty.map((e) => ({ from: tl(e.from), to: tl(e.to) })) } : {}),
      check: check.length > CHECK_MAX ? check.filter((_, i) => i % Math.ceil(check.length / CHECK_MAX) === 0) : check,
      ...(notes.length ? { note: notes.join(" ") } : {}),
    };
  };

  return {
    tools: {
      reframe_people: {
        description:
          "Auto reframe, step 1 (who to follow): finds the people in one frame of a video clip and returns that frame as a picture with a numbered box on each person, plus { time, people: [{ n, side, height, score, target }] }. Look at the picture, decide which number is the person the camera must follow (the one speaking in this clip, the one the person named, the main subject) and hand that person's `target` to auto_reframe unchanged. time: TIMELINE seconds inside the clip (default: its middle); choose an instant where the person is clearly seen, and call again at another time when they are not in this frame or you cannot tell who is who. To tell who speaks, compare two or three instants of the same sentence (the mouth moves, the others listen) with what get_script / read_transcript say is being said then. One person only: you may skip this tool and call auto_reframe without a target. A flipped clip (transform.flipH/flipV) is mirrored on screen; targets are still given on the file's own picture, as this tool draws it. spread (2 to 6): that many instants evenly spaced inside the clip, side by side in one picture (each with its own numbered boxes); the JSON lists the people per frame and, when the mouths were read (Who speaks), each person's `mouth`: how much it moves in the second around that instant (the one who speaks moves it more). Local and free; needs the auto reframe model.",
        shape: {
          clip: z.string().min(1).describe("Clip id (a video clip)"),
          time: z.number().min(0).optional().describe("Timeline seconds, inside the clip (default: the middle of the clip)"),
          spread: z.number().int().min(2).max(6).optional().describe("Several instants of the clip side by side instead of one time"),
        },
        run: async (i) => {
          try {
            const { clip, info, range } = reframes.source(String(i.clip));
            const end = clipEnd(clip, range);
            if (typeof i.spread === "number") return await spreadPeople(clip, info, range, end, i.spread);
            if (typeof i.time === "number" && (i.time < clip.start - 1e-6 || i.time > end + 1e-6)) return errorResult(`time ${i.time} is outside clip "${clip.id}", which plays from ${r2(clip.start)} to ${r2(end)} s on the timeline.`);
            const at = typeof i.time === "number" ? toSource(clip, i.time, range) : (range.start + range.end) / 2;
            const found = await reframes.detect(clip.id, at);
            const frame = await frameRgb(info, found.t);
            const canvas: Canvas = { data: frame.data, width: frame.width, height: frame.height };
            // Left to right: the numbers read as the people stand.
            const people = [...found.people].sort((a, b) => a.box[0] + a.box[2] - (b.box[0] + b.box[2]));
            people.forEach((p, k) => {
              const [x1, y1, x2, y2] = [p.box[0] * frame.width, p.box[1] * frame.height, p.box[2] * frame.width, p.box[3] * frame.height].map(Math.round);
              outline(canvas, x1, y1, x2, y2, COLOURS[k % COLOURS.length]);
              // Above the box when there is room, so the number never covers a face.
              drawLabel(canvas, Math.max(0, Math.min(frame.width - 40, x1)), y1 >= 31 ? y1 - 31 : Math.min(frame.height - 32, y1), String(k + 1));
            });
            const body = {
              clip: clip.id,
              time: r2(toTimeline(clip, found.t, range)),
              people: people.map((p, k) => ({ n: k + 1, side: side((p.box[0] + p.box[2]) / 2), height: r2(p.box[3] - p.box[1]), score: p.score, target: { t: found.t, box: p.box } })),
              note: people.length
                ? "Numbers are drawn on the picture, left to right. Pass the chosen person's `target` to auto_reframe as it is."
                : "Nobody was found in this frame: try another time, or frame the clip yourself (transform x/y, keyframes).",
            };
            return { content: [{ type: "text", text: JSON.stringify(body) }, { type: "image", data: (await jpeg(canvas)).toString("base64"), mimeType: "image/jpeg" }] };
          } catch (e) {
            return refusal(e);
          }
        },
      },
      auto_reframe: {
        description:
          'Auto reframe, step 2: the camera of a video clip follows a person (for a horizontal video in a vertical edit, or the reverse). A detector on this computer analyses the clip\'s frames, a tracker follows the person and the result is written as ordinary keyframes on the clip (transform.fit "cover", the framing\'s scale, x/y keyframes; `reframe` records the settings), one undo step. target: the person, exactly as reframe_people gave it; without it the most prominent person of each shot is followed (fine when there is one person, a guess when there are more: use reframe_people first). framing: "tight", "medium" (default) or "wide"; smoothness 0 (the camera sticks to the person) to 1 (it moves less), default 0.5. Where the person sits in the frame: by default the head is a third of the frame from its top, which on a standing person leaves room above and cuts the legs; center: true shows a person who fits whole and centred instead (the choice for a standing or walking person; a person taller than the frame is still framed by the head); offset {x, y} moves the frame by hand from the default, in fractions of the frame (y 0.15: more of the body and what is below, the head near the top; y -0.1: more room above; x: sideways), and the face never leaves the frame; use one or the other (center wins). They are kept when a clip already analysed gets another target; any other call sets them again (left out = the default). all: true reframes every clip of the same file at once with the same person (the pieces of one cut video). Waits for the analysis (wait_seconds, default 600) and returns { status, clips: [{ clip, timeline, followed, target_found, crowded, cuts, switches, nobody, check, note }] } in timeline seconds; status "running" means the wait ended: call again with the same arguments to keep waiting. ONE clip follows ONE person. When two or more people speak in turns in the same clip, call auto_reframe with follow "speaker" ("Who speaks"): it reads the mouths, cuts the clip at every change of speaker by itself and frames each piece on the one who speaks (transition "cut", or "smooth": the camera glides to the next person when both are in the same shot); it answers { status, pieces: [{ clip, timeline, followed, sure, doubt, said }], next }: check every piece with sure false (reframe_people with spread 4, then auto_reframe with that piece and the target of the one who speaks, which is instant) and validate a few sure ones with screenshot. Only when the face model is missing, split the clip yourself at the changes of speaker (two clips of the same asset, each with its in/out) and reframe each piece with its own target; when they talk over each other or answer in short turns, prefer framing "wide" or a framing by hand that holds both. ALWAYS validate before saying it is done: screenshot every time in `check` (start, middle, end, after each cut and each switch) and confirm the framed person is the right one (the one who speaks there), whole in the frame and not cut by its edge; when it is wrong, pick the target again at an instant where that person is clearly seen (reframe_people), split the clip, or change the framing, and check again. Changing only framing or smoothness, or giving another target to a clip already analysed, reuses the analysis (instant, no job). Local and free; slow the first time (every frame of the clip is analysed), then cached.',
        shape: {
          clip: z.string().min(1).describe("Clip id (a video clip)"),
          target: z
            .object({ t: z.number().min(0), box: z.array(z.number()).length(4) })
            .optional()
            .describe("The person to follow, as reframe_people returned it (t: source seconds, box: [x1, y1, x2, y2] in fractions of the source frame)"),
          framing: z.enum(["tight", "medium", "wide"]).optional(),
          smoothness: z.number().min(0).max(1).optional(),
          center: z.boolean().optional().describe("Automatic centring: a person who fits in the frame is shown whole and centred (no legs cut with empty room above); a person taller than the frame is framed by the head. offset is ignored"),
          offset: z
            .object({ x: z.number().min(-0.5).max(0.5).optional(), y: z.number().min(-0.5).max(0.5).optional() })
            .optional()
            .describe("Moves the frame from the default (head a third from the top), in fractions of the frame: y > 0 shows more of what is below the head (y 0.15: the head near the top), y < 0 more room above; x > 0 moves the frame right. The face always stays in the frame"),
          all: z.boolean().optional().describe("Every clip of the same file, with the same person"),
          follow: z.enum(["person", "speaker"]).optional().describe('"person" (default): one person for the whole clip; "speaker": cut the clip at every change of speaker, each piece on the one who speaks'),
          transition: z.enum(["cut", "smooth"]).optional().describe('With follow "speaker": how the camera goes to the next person (default "cut")'),
          wait_seconds: z.number().min(1).max(WAIT_MAX).optional().describe("Longest wait in seconds (default 600)"),
        },
        run: async (i) => {
          try {
            const clipId = String(i.clip);
            const target = i.target as ReframeTarget | undefined;
            const all = i.all === true;
            const speaker = i.follow === "speaker";
            const ids = reframes.group(clipId, all);
            // Where the person sits in the frame, only when asked (center wins over offset).
            const off = i.offset as { x?: number; y?: number } | undefined;
            const aim: { center?: boolean; offset?: { x: number; y: number } } =
              i.center === true ? { center: true } : off ? { center: false, offset: { x: off.x ?? 0, y: off.y ?? 0 } } : i.center === false ? { center: false } : {};
            // A new person on one clip already analysed: at once, no job (it also marks a piece of "Who speaks" as checked).
            if (target && !all && !speaker && !isLive(h.jobs, waiting.get(clipId)?.job ?? "")) {
              const framing = i.framing as ReframeSettings["framing"] | undefined;
              const smoothness = typeof i.smoothness === "number" ? i.smoothness : undefined;
              if (await reframes.retarget(clipId, target, { ...(framing ? { framing } : {}), ...(smoothness !== undefined ? { smoothness } : {}), ...aim })) {
                return textResult({ status: "done", clips: [await report(clipId, target)], next: NEXT_CHECK });
              }
            }
            const wanted = { target, framing: i.framing, smoothness: i.smoothness, ...aim, all, ...(speaker ? { follow: "speaker", transition: i.transition === "smooth" ? "smooth" : "cut" } : {}) };
            // Called again while its own analysis runs: keep waiting for that one instead of starting over.
            const running = waiting.get(clipId);
            const job = running && running.key === JSON.stringify(wanted) && isLive(h.jobs, running.job) ? h.jobs.get(running.job)! : reframes.start(clipId, wanted, { by: "assistant" });
            waiting.set(clipId, { key: JSON.stringify(wanted), job: job.id });
            const until = Date.now() + (typeof i.wait_seconds === "number" ? i.wait_seconds : WAIT_DEFAULT) * 1000;
            while (isLive(h.jobs, job.id) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
            const now = h.jobs.get(job.id);
            if (now && (now.status === "queued" || now.status === "running")) return textResult({ status: "running", progress: r2(now.progress), note: "Still analysing: call auto_reframe again with the same arguments to keep waiting." });
            waiting.delete(clipId);
            if (!now || now.status === "canceled") return errorResult("The auto reframe was canceled (by the person, or by a newer one on the same clip). Nothing was written.");
            if (now.status === "error") return errorResult(`The auto reframe failed: ${now.error ?? "unknown error"}. Nothing was written.`);
            if (speaker) return textResult(speakerAnswer(now.result as ReframeSpeakerResult | undefined));
            const clips = [];
            for (const id of ids) {
              try {
                clips.push(await report(id, target));
              } catch {
                /* the clip was removed meanwhile */
              }
            }
            return textResult({ status: "done", clips, next: NEXT_CHECK });
          } catch (e) {
            return refusal(e);
          }
        },
      },
    },
    label: (name, i) => {
      const p = h.project();
      const clip = p.clips.find((c) => c.id === i.clip);
      const asset = clip && p.assets.find((a) => a.id === clip.asset);
      const what = asset ? (asset.name ?? path.basename(asset.path)) : String(i.clip ?? "");
      return name === "reframe_people" ? t("reframe.toolPeople", { name: what }) : t("reframe.toolStart", { name: what });
    },
  };
}

function isLive(jobs: JobQueue, id: string): boolean {
  const j = jobs.get(id);
  return !!j && (j.status === "queued" || j.status === "running");
}
