/**
 * "Enquadramento automático" (auto reframe): the dialog where the person
 * picks who the camera follows (opened from the clip's context menu in the
 * timeline, and again from the inspector's section).
 *
 * Left: the clip's source frame (at the playhead when it is inside the clip,
 * else the clip's middle; the target's own frame when reopened) with a white
 * numbered box around every person the detector finds, pulsing until one is
 * picked; the picked one turns orange ("Seguindo") and the dashed window shows
 * what the project's frame will keep. Previous/next frame and a scrubber find
 * a frame where the person shows (detected again, debounced). Right: a mini
 * preview of the crop in the project's aspect, then Seguir / Suavidade /
 * Enquadrar, and, when other clips on the timeline play the same file, the
 * choice between this clip and all of them (`all`: one analysis, the same
 * person and settings on every clip). Footer: Cancelar, Enquadrar (off until
 * someone is picked) → POST /api/reframe/:clipId, and the dialog closes (the
 * job and the clips' progress follow in the editor).
 *
 * Without the detector model the frame shows the download offer (size,
 * progress, pause) through /api/settings/reframe-model, then detects.
 *
 * Follow: "One person" (the above) or "Who speaks" (`follow: "speaker"`, no
 * target: the server cuts the clip at every change of speaker; a second row
 * chooses the change of person, Cut or Smooth; the boxes are only shown). It
 * needs the face model: the same download card, on /api/settings/face-model.
 * One hint under the controls says what each choice does.
 *
 * Opened on a clip already reframed (changing the person of a piece): the
 * target's frame, the current person's box tagged "current", only the person
 * chip on the right; confirming recomputes the keyframes in the browser from
 * the cached track (one `store.apply`, `by` and `unsure` dropped), or, with no
 * track, posts the target (a new analysis).
 */
import { aimPoint, applyReframe, DEFAULT_FRAMING, DEFAULT_SMOOTHNESS, followSubject, iou, mirrorBox, offsetFor, reframeGeometry, reframeRange, type ReframeFraming, type ReframeSettings, type ReframeTrack } from "../../../src/core/reframe.js";
import { fmtNumber, t } from "../../../src/i18n/index.js";
import { clipSpeed, frameSize, isAnimationAsset, type Clip, type Project } from "../../../src/schema/project.js";
import type { MediaSummary, ModelDownloadStatus } from "../../../src/server/types.js";
import type { EditorStore } from "../state/store.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";
import { fetchReframeTrack } from "./reframe-tracks.js";

export interface ReframeDialogEnv {
  store: EditorStore;
  /** The playhead (timeline seconds): the first frame shown when it is inside the clip. */
  time(): number;
  message(text: string, kind?: "error" | "info"): void;
}

/** One person found in the frame: box in fractions (0..1) of the source picture. */
interface Person {
  box: [number, number, number, number];
  score: number;
}

interface Detected {
  t: number;
  width: number;
  height: number;
  people: Person[];
}

/** An HTTP error with the server's `code` (e.g. "model-missing"). */
class CallError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await r.json().catch(() => ({}))) as { error?: string; code?: string };
  if (!r.ok) throw new CallError(data.error || `HTTP ${r.status}`, r.status, data.code);
  return data as T;
}

/** True when a clip can be reframed: a plain video (not a photo, audio, HyperFrames or Remotion animation). */
export function canReframeClip(project: Project, media: Record<string, MediaSummary>, clip: Clip | undefined): boolean {
  if (!clip) return false;
  const asset = project.assets.find((a) => a.id === clip.asset);
  const m = media[clip.asset];
  return !!asset && asset.type === "video" && !isAnimationAsset(asset) && !!m && m.kind === "video" && !m.hyperframes && m.width > 0 && m.height > 0;
}

/** The other clips that play the same file as `clip` (all of them can be reframed together). */
export function sameMediaClips(project: Project, media: Record<string, MediaSummary>, clip: Clip): Clip[] {
  return project.clips.filter((c) => c.id !== clip.id && c.asset === clip.asset && canReframeClip(project, media, c));
}

/** "16:9", "9:16", "4:3"…; else the plain size. */
export function aspectLabel(w: number, h: number): string {
  const known = [[16, 9], [9, 16], [4, 3], [3, 4], [1, 1], [4, 5], [5, 4], [21, 9], [2, 1], [3, 2], [2, 3]];
  for (const [a, b] of known) if (Math.abs(w / h - a / b) < 0.01) return `${a}:${b}`;
  return `${Math.round(w)}×${Math.round(h)}`;
}

const MB = (bytes: number) => `${fmtNumber(bytes / 1e6, { maximumFractionDigits: 0 })} MB`;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const FRAMINGS: ReframeFraming[] = ["tight", "medium", "wide"];

/** "mm:ss:ff", as the transport shows the time. */
function timecode(tt: number, fps: number): string {
  const m = Math.floor(tt / 60);
  const s = Math.floor(tt % 60);
  const f = Math.floor((tt - Math.floor(tt)) * fps + 1e-6);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
}

/**
 * The person of `people` most likely the one in `box` (from another frame,
 * or the clip's saved target): the best overlap, else the one clearly nearest
 * with a similar height; -1 when none fits.
 */
export function samePerson(people: readonly { box: readonly number[] }[], box: readonly number[]): number {
  let best = -1;
  let bestIou = 0.3;
  people.forEach((p, i) => {
    const o = iou(p.box, box);
    if (o > bestIou) {
      bestIou = o;
      best = i;
    }
  });
  if (best >= 0) return best;
  const cx = (box[0] + box[2]) / 2;
  const cy = (box[1] + box[3]) / 2;
  const bh = box[3] - box[1];
  const near = people
    .map((p, i) => ({ i, d: Math.hypot((p.box[0] + p.box[2]) / 2 - cx, (p.box[1] + p.box[3]) / 2 - cy), r: (p.box[3] - p.box[1]) / Math.max(1e-6, bh) }))
    .filter((c) => c.r > 0.67 && c.r < 1.5 && c.d < Math.max(box[2] - box[0], bh * 0.5))
    .sort((a, b) => a.d - b.d);
  if (!near.length) return -1;
  // Another candidate about as near: too ambiguous to pick for the person.
  if (near[1] && near[1].d < near[0].d * 1.5) return -1;
  return near[0].i;
}

let current: { close(): void } | null = null;

/** Closes the dialog if it is open. */
export function closeReframeDialog(): void {
  current?.close();
}

/**
 * Opens the dialog for a clip. `initial` (from the clip's `reframe`, when the
 * inspector reopens it) preselects the smoothness, the framing and the target:
 * the dialog shows the target's frame and picks the person found there that
 * overlaps it best.
 */
export function openReframeDialog(env: ReframeDialogEnv, clipId: string, initial: Partial<ReframeSettings> = {}): void {
  closeReframeDialog();
  const store = env.store;
  const clipNow = () => store.project.clips.find((c) => c.id === clipId);
  const clip = clipNow();
  const media = clip ? store.media[clip.asset] : undefined;
  if (!clip || !media || !canReframeClip(store.project, store.media, clip)) {
    env.message(t("reframe.notVideo"), "error");
    return;
  }
  // Reopened on a clip that already follows someone: changing the person of that piece.
  const reframed = clip.reframe?.target ? clip.reframe : undefined;
  const changing = !!reframed;
  if (reframed) initial = { ...reframed, ...initial, target: initial.target ?? reframed.target };
  const asset = store.project.assets.find((a) => a.id === clip.asset);
  const source = { width: media.width, height: media.height };
  const frame = frameSize(store.project);
  const range = reframeRange(clip, media.duration);
  const fps = media.fps > 0 ? media.fps : 30;
  const speed = clipSpeed(clip);
  const step = 1 / fps;
  // A flipped clip: the picture and the boxes are shown mirrored, as the preview shows them. The boxes
  // and the target stay in the file's own coordinates; `seen` gives a box as it is on screen.
  const flip = { flipH: !!clip.transform.flipH, flipV: !!clip.transform.flipV };
  const seen = (b: readonly number[]): readonly number[] => (flip.flipH || flip.flipV ? mirrorBox(b as [number, number, number, number], flip) : b);
  const mirrorCss = flip.flipH || flip.flipV ? `scale(${flip.flipH ? -1 : 1}, ${flip.flipV ? -1 : 1})` : "";

  // The first frame: the target's, else the playhead's (inside the clip), else the middle.
  const playhead = env.time();
  // A reversed clip shows the top of its range at its start.
  const fromPlayhead = clip.reverse && asset?.type === "video" ? range.end - (playhead - clip.start) * speed : clip.in + (playhead - clip.start) * speed;
  let time =
    initial.target && initial.target.t >= range.start - 1e-3 && initial.target.t <= range.end + 1e-3
      ? initial.target.t
      : fromPlayhead > range.start + 1e-3 && fromPlayhead < range.end - 1e-3
        ? fromPlayhead
        : (range.start + range.end) / 2;
  time = clamp(time, range.start, Math.max(range.start, range.end - step / 2));

  let smoothness = clamp(initial.smoothness ?? DEFAULT_SMOOTHNESS, 0, 1);
  let framing: ReframeFraming = initial.framing && FRAMINGS.includes(initial.framing) ? initial.framing : DEFAULT_FRAMING;
  /** Where the person sits in the frame: automatic centring, or the frame dragged from the default. */
  let center = initial.center === true;
  let offset = { x: initial.offset?.x ?? 0, y: initial.offset?.y ?? 0 };
  let people: Person[] = [];
  /** What the people boxes belong to (the detection's time). */
  let peopleT = time;
  let picked: { t: number; box: [number, number, number, number]; n: number } | null = null;
  /** The target to pick again once detected (reopen; or a pick carried over to a nearby frame). */
  let wanted: { box: readonly number[] } | null = initial.target ? { box: initial.target.box } : null;
  let detectSeq = 0;
  let detectTimer: number | undefined;
  let imgTimer: number | undefined;
  let modelTimer: number | undefined;
  let closed = false;
  let starting = false;
  let follow: "person" | "speaker" = "person";
  let transition: "cut" | "smooth" = "cut";
  /** The face model's state ("Who speaks" needs it); null until asked. */
  let face: ModelDownloadStatus | null = null;
  /** Changing: the cached track and the box of the person followed now at the frame shown. */
  let track: ReframeTrack | null = null;
  let currentBox: readonly number[] | null = null;

  // ---------------------------------------------------------------- the frame
  const fitStage = () => {
    const maxW = Math.max(320, Math.min(768, window.innerWidth * 0.94 - 360));
    const maxH = Math.max(200, Math.min(432, window.innerHeight * 0.92 - 240));
    const k = Math.min(maxW / source.width, maxH / source.height);
    return { w: Math.round(source.width * k), h: Math.round(source.height * k) };
  };
  const size = fitStage();
  const img = h("img", { class: "rf-img", alt: "", draggable: false, ...(mirrorCss ? { style: { transform: mirrorCss } } : {}) });
  const win = h("div", { class: "rf-win", hidden: true });
  const boxes = h("div", { class: "rf-boxes" });
  const busy = h("div", { class: "rf-busy", hidden: true, role: "status", "aria-label": t("reframe.detecting"), "data-tip": t("reframe.detecting") }, inlineIcon("refresh", 14));
  const empty = h("div", { class: "rf-empty", hidden: true }, t("reframe.nobody"));
  const modelBox = h("div", { class: "rf-model", hidden: true });
  // The frame's handle: over the people boxes, so it is always reachable. A lock while automatic centring is on.
  const grip = h("button", { type: "button", class: "rf-grip", hidden: true, "data-act": "reframe-move" });
  const stage = h("div", { class: "rf-stage", style: { width: `${size.w}px`, height: `${size.h}px` } }, img, win, boxes, grip, busy, empty, modelBox);

  const scrub = h("input", { type: "range", class: "rf-scrub", min: String(range.start), max: String(Math.max(range.start + step, range.end - step / 2)), step: "any", value: String(time), "aria-label": t("reframe.position") });
  const tc = h("span", { class: "rf-tc" });
  const prev = iconButton("prevFrame", t("reframe.prevFrame"), (e) => go(e.shiftKey ? -1 : -step), { cls: "sm", key: "←" });
  const next = iconButton("nextFrame", t("reframe.nextFrame"), (e) => go(e.shiftKey ? 1 : step), { cls: "sm", key: "→" });
  const ask = h("div", { class: "rf-ask" }, t("reframe.pick"));
  const left = h(
    "div",
    { class: "rf-left" },
    ask,
    stage,
    h("div", { class: "rf-nav", style: { width: `${size.w}px` } }, prev, scrub, next, tc),
  );

  // ---------------------------------------------------------------- right column
  const mw = frame.width >= frame.height ? 240 : Math.round((320 * frame.width) / frame.height);
  const mh = frame.width >= frame.height ? Math.round((240 * frame.height) / frame.width) : 320;
  const miniImg = h("img", { class: "rf-mini-img", alt: "", draggable: false, hidden: true, ...(mirrorCss ? { style: { transform: mirrorCss } } : {}) });
  const miniLabel = h("span", { class: "rf-mini-label" }, aspectLabel(frame.width, frame.height));
  const mini = h("div", { class: "rf-mini", style: { width: `${mw}px`, height: `${mh}px` } }, miniLabel, miniImg);

  const chip = h("span", { class: "rf-chip" }, "—");
  const smoothIn = h("input", { type: "range", min: "0", max: "100", step: "1", value: String(Math.round(smoothness * 100)), class: "rf-smooth", "aria-label": t("reframe.smoothness"), "data-tip": t("reframe.smoothTip") });
  const smoothVal = h("em", { class: "rf-val" }, `${Math.round(smoothness * 100)}%`);
  smoothIn.oninput = () => {
    smoothness = Number(smoothIn.value) / 100;
    smoothVal.textContent = `${smoothIn.value}%`;
  };
  const tips: Record<ReframeFraming, [string, string]> = {
    tight: [t("reframe.tight"), t("reframe.tightTip")],
    medium: [t("reframe.medium"), t("reframe.mediumTip")],
    wide: [t("reframe.wide"), t("reframe.wideTip")],
  };
  const seg = h(
    "div",
    { class: "seg rf-framing", role: "radiogroup", "aria-label": t("reframe.framing") },
    ...FRAMINGS.map((f) =>
      h("button", { type: "button", "data-framing": f, "data-tip": tips[f][1], role: "radio", onclick: () => setFraming(f) }, tips[f][0]),
    ),
  );
  // Other clips of the same file: this one only (the default), or all of them.
  const siblings = sameMediaClips(store.project, store.media, clip).length;
  let all = false;
  const scope = siblings
    ? h(
        "div",
        { class: "seg rf-scope", role: "radiogroup", "aria-label": t("reframe.scope") },
        h("button", { type: "button", "data-scope": "one", "data-tip": t("reframe.scopeOneTip"), role: "radio", onclick: () => setScope(false) }, t("reframe.scopeOne")),
        h("button", { type: "button", "data-scope": "all", "data-tip": t("reframe.scopeAllTip", { n: siblings + 1 }), role: "radio", onclick: () => setScope(true) }, t("reframe.scopeAll", { n: siblings + 1 })),
      )
    : null;
  // One person, or whoever speaks (the clip is cut at each change of speaker).
  const followSeg = h(
    "div",
    { class: "seg rf-follow", role: "radiogroup", "aria-label": t("reframe.follow") },
    h("button", { type: "button", "data-follow": "person", role: "radio", onclick: () => setFollow("person") }, t("reframe.followPerson")),
    h("button", { type: "button", "data-follow": "speaker", role: "radio", onclick: () => setFollow("speaker") }, t("reframe.followSpeaker")),
  );
  const transSeg = h(
    "div",
    { class: "seg rf-trans", role: "radiogroup", "aria-label": t("reframe.transition"), "data-tip": t("reframe.transTip") },
    h("button", { type: "button", "data-trans": "cut", role: "radio", onclick: () => setTransition("cut") }, t("reframe.transCut")),
    h("button", { type: "button", "data-trans": "smooth", role: "radio", onclick: () => setTransition("smooth") }, t("reframe.transSmooth")),
  );
  const transK = h("span", { class: "rf-k rf-trans-k" }, t("reframe.transition"));
  // Automatic centring (the frame locks) and, once the frame was dragged, the way back to the default.
  const centerIn = h("input", { type: "checkbox", checked: center, "data-act": "reframe-center", "aria-label": t("reframe.centerTip") });
  centerIn.addEventListener("change", () => {
    center = centerIn.checked;
    drawWindow();
  });
  const resetBtn = iconButton("undo", t("reframe.offsetReset"), () => setOffset({ x: 0, y: 0 }), { cls: "sm flat", data: { act: "reframe-offset-reset" } });
  const posRow = h("div", { class: "rf-pos" }, h("label", { class: "sw", "data-tip": t("reframe.centerTip") }, centerIn, h("i", {})), resetBtn);
  const hintText = h("span", {});
  const hint = h("div", { class: "rf-hint" }, inlineIcon("info", 13), hintText);
  const row = (k: string, v: HTMLElement) => [h("span", { class: "rf-k" }, k), v];
  const controls = changing
    ? h("div", { class: "rf-controls" }, ...row(t("reframe.follow"), chip), ...row(t("reframe.center"), posRow))
    : h(
        "div",
        { class: "rf-controls" },
        ...row(t("reframe.follow"), followSeg),
        transK,
        transSeg,
        ...row(t("reframe.smoothness"), h("div", { class: "rf-slider" }, smoothIn, smoothVal)),
        ...row(t("reframe.framing"), seg),
        ...row(t("reframe.center"), posRow),
        ...(scope ? row(t("reframe.scope"), scope) : []),
      );
  const right = h("div", { class: "rf-right" }, mini, controls, changing ? null : hint);

  // ---------------------------------------------------------------- dialog
  const cancel = h("button", { type: "button", class: "btn rf-cancel", onclick: () => close() }, t("common.cancel"));
  const goBtn = h("button", { type: "button", class: "btn primary rf-go", disabled: true, onclick: () => void start() }, inlineIcon("target", 15), h("span", {}, changing ? t("reframe.followThis") : t("reframe.go")));
  const name = clip.name ?? asset?.name ?? asset?.path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") ?? clip.asset;
  const dlg = h(
    "dialog",
    { class: "reframe-dlg", "aria-label": t("reframe.title") },
    h(
      "header",
      {},
      h("span", { class: "rf-head-ico" }, inlineIcon("target", 16)),
      h("h2", {}, t("reframe.title")),
      h("span", { class: "rf-sub" }, `${name} · ${aspectLabel(source.width, source.height)} → ${aspectLabel(frame.width, frame.height)}`),
      h("span", { class: "spacer" }),
      iconButton("close", t("common.close"), () => close(), { cls: "flat", key: "Esc" }),
    ),
    h("div", { class: "body" }, left, right),
    h("footer", {}, h("span", { class: "spacer" }), cancel, goBtn),
  );
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  dlg.addEventListener("close", () => close());
  dlg.addEventListener("keydown", (e) => {
    const tag = (e.target as HTMLElement).tagName;
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && tag !== "INPUT") {
      e.preventDefault();
      go((e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 1 : step));
    }
  });
  scrub.oninput = () => setTime(Number(scrub.value));

  function close(): void {
    if (closed) return;
    closed = true;
    clearTimeout(detectTimer);
    clearTimeout(imgTimer);
    clearTimeout(modelTimer);
    if (dlg.open) dlg.close();
    dlg.remove();
    if (current === handle) current = null;
  }
  const handle = { close };
  current = handle;

  // ---------------------------------------------------------------- behaviour
  function go(delta: number): void {
    setTime(time + delta);
  }

  function setTime(v: number): void {
    const nv = clamp(v, range.start, Math.max(range.start, range.end - step / 2));
    if (Math.abs(nv - time) < 1e-6 && people.length) return;
    time = nv;
    scrub.value = String(time);
    drawTime();
    // The boxes belong to the old frame: a pick there is looked for again in the new one.
    if (picked) wanted = { box: picked.box };
    people = [];
    picked = null;
    drawPeople();
    clearTimeout(imgTimer);
    imgTimer = window.setTimeout(loadImage, 60);
    clearTimeout(detectTimer);
    detectTimer = window.setTimeout(() => void detect(), 320);
  }

  function drawTime(): void {
    // The clip's own time (what the timeline shows): seconds from its start.
    tc.textContent = timecode(Math.max(0, clip!.reverse && asset?.type === "video" ? (range.end - time) / speed + clip!.start : (time - clip!.in) / speed + clip!.start), fps);
  }

  function loadImage(): void {
    const url = `/api/reframe/${encodeURIComponent(clipId)}/frame?t=${time.toFixed(4)}`;
    img.src = url;
    miniImg.src = url;
  }

  function setFraming(f: ReframeFraming): void {
    framing = f;
    for (const b of seg.querySelectorAll<HTMLButtonElement>("button")) {
      const on = b.dataset.framing === f;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(on));
    }
    drawWindow();
  }

  function setFollow(v: "person" | "speaker"): void {
    follow = v;
    for (const b of followSeg.querySelectorAll<HTMLButtonElement>("button")) {
      const on = b.dataset.follow === v;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(on));
    }
    const speaker = v === "speaker";
    transK.hidden = transSeg.hidden = !speaker;
    hintText.textContent = speaker ? t("reframe.hintSpeaker") : t("reframe.hintPerson");
    ask.textContent = speaker ? t("reframe.askSpeaker") : t("reframe.pick");
    if (speaker) void showFace();
    else if (modelKind === "face") {
      modelBox.hidden = true;
      modelKind = null;
      void showModel();
    }
    drawPeople();
  }

  function setTransition(v: "cut" | "smooth"): void {
    transition = v;
    for (const b of transSeg.querySelectorAll<HTMLButtonElement>("button")) {
      const on = b.dataset.trans === v;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(on));
    }
  }

  function setScope(v: boolean): void {
    all = v;
    for (const b of scope?.querySelectorAll<HTMLButtonElement>("button") ?? []) {
      const on = (b.dataset.scope === "all") === v;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(on));
    }
  }

  function pick(i: number): void {
    const p = people[i];
    if (!p || follow === "speaker") return;
    picked = { t: peopleT, box: p.box, n: i + 1 };
    wanted = null;
    drawPeople();
  }

  const geometry = () => reframeGeometry(source, frame, framing, clipNow()?.crop ?? clip!.crop);

  /** The person the frame is drawn around: the one picked; with "Who speaks", the biggest one in view. */
  function anchor(): readonly number[] | null {
    if (picked) return picked.box;
    if (follow !== "speaker" || changing || !people.length) return null;
    const area = (b: readonly number[]) => (b[2] - b[0]) * (b[3] - b[1]);
    return people.reduce((a, p) => (area(p.box) > area(a.box) ? p : a)).box;
  }

  /** The window the project's frame keeps, in fractions of the source (as the camera path aims). */
  function windowOf(box: readonly number[]): { x: number; y: number; w: number; h: number } {
    const g = geometry();
    const a = aimPoint(seen(box), g, center ? { center: true } : { offset });
    const u = clamp(a.u, g.u[0], g.u[1]);
    const v = clamp(a.v, g.v[0], g.v[1]);
    return { x: u - g.halfU, y: v - g.halfV, w: 2 * g.halfU, h: 2 * g.halfV };
  }

  function setOffset(o: { x: number; y: number }): void {
    offset = o;
    drawWindow();
  }

  /** Moves the frame's centre to (u, v) of the source, as far as the person's face and the picture allow. */
  function moveTo(u: number, v: number): void {
    const box = anchor();
    if (!box || center) return;
    const g = geometry();
    setOffset(offsetFor(seen(box), g, clamp(u, g.u[0], g.u[1]), clamp(v, g.v[0], g.v[1])));
  }

  let dragFrom: { x: number; y: number; u: number; v: number } | null = null;
  const dragStart = (e: PointerEvent) => {
    const box = anchor();
    if (!box || center || e.button !== 0) return;
    const r = windowOf(box);
    dragFrom = { x: e.clientX, y: e.clientY, u: r.x + r.w / 2, v: r.y + r.h / 2 };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    stage.classList.add("dragging");
    e.preventDefault();
  };
  const dragMove = (e: PointerEvent) => {
    if (!dragFrom) return;
    const r = stage.getBoundingClientRect();
    moveTo(dragFrom.u + (e.clientX - dragFrom.x) / Math.max(1, r.width), dragFrom.v + (e.clientY - dragFrom.y) / Math.max(1, r.height));
  };
  const dragEnd = () => {
    dragFrom = null;
    stage.classList.remove("dragging");
  };
  for (const el of [win, grip] as HTMLElement[]) {
    el.addEventListener("pointerdown", dragStart);
    el.addEventListener("pointermove", dragMove);
    el.addEventListener("pointerup", dragEnd);
    el.addEventListener("pointercancel", dragEnd);
  }
  grip.addEventListener("keydown", (e) => {
    const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key];
    const box = anchor();
    if (!d || !box) return;
    // The arrows move the frame here, not the video's time.
    e.preventDefault();
    e.stopPropagation();
    const r = windowOf(box);
    moveTo(r.x + r.w / 2 + d[0] * 0.01, r.y + r.h / 2 + d[1] * 0.01);
  });

  function drawWindow(): void {
    const box = anchor();
    const movable = !!box && !center;
    win.classList.toggle("movable", movable);
    win.classList.toggle("locked", center);
    grip.hidden = !box;
    grip.classList.toggle("locked", center);
    grip.setAttribute("aria-disabled", String(center));
    grip.replaceChildren(inlineIcon(center ? "lock" : "move", 16));
    const tip = center ? t("reframe.lockedTip") : t("reframe.moveTip");
    grip.dataset.tip = tip;
    grip.setAttribute("aria-label", tip);
    resetBtn.hidden = center || (!offset.x && !offset.y);
    if (!box) {
      if (follow === "speaker" && !changing) {
        // Whoever speaks, nobody in view yet: the mini preview shows the frame's centre.
        const g = geometry();
        const u = clamp(0.5, g.u[0], g.u[1]);
        const v = clamp(0.5, g.v[0], g.v[1]);
        place({ x: u - g.halfU, y: v - g.halfV, w: 2 * g.halfU, h: 2 * g.halfV });
        return;
      }
      win.hidden = true;
      miniImg.hidden = true;
      miniLabel.hidden = false;
      return;
    }
    place(windowOf(box));
  }

  function place(r: { x: number; y: number; w: number; h: number }): void {
    win.hidden = false;
    Object.assign(win.style, { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
    Object.assign(grip.style, { left: `${(r.x + r.w / 2) * 100}%`, top: `${(r.y + r.h) * 100}%` });
    miniImg.hidden = false;
    miniLabel.hidden = true;
    const iw = mw / r.w;
    const ih = mh / r.h;
    Object.assign(miniImg.style, { width: `${iw}px`, height: `${ih}px`, left: `${-r.x * iw}px`, top: `${-r.y * ih}px` });
  }

  function drawPeople(): void {
    const speaker = follow === "speaker";
    const cur = currentBox ? samePerson(people, currentBox) : -1;
    boxes.replaceChildren(
      ...people.map((p, i) => {
        const sel = !speaker && !!picked && picked.n === i + 1;
        const [x1, y1, x2, y2] = seen(p.box);
        const tag = sel ? t("reframe.following") : i === cur ? `${i + 1} · ${t("reframe.current")}` : String(i + 1);
        return h(
          "button",
          {
            type: "button",
            class: `rf-box${sel ? " sel" : ""}${picked || speaker ? "" : " pulse"}${speaker ? " dim" : ""}${i === cur ? " current" : ""}${y1 < 0.06 ? " low-tag" : ""}`,
            disabled: speaker,
            "data-person": String(i + 1),
            "data-tip": t("reframe.followThis"),
            "aria-label": t("reframe.person", { n: i + 1 }),
            "aria-pressed": String(sel),
            style: { left: `${x1 * 100}%`, top: `${y1 * 100}%`, width: `${(x2 - x1) * 100}%`, height: `${(y2 - y1) * 100}%` },
            onclick: () => pick(i),
          },
          h("span", { class: "rf-tag" }, tag),
        );
      }),
    );
    chip.textContent = picked ? t("reframe.person", { n: picked.n }) : "—";
    chip.classList.toggle("on", !!picked);
    goBtn.disabled = starting || (speaker ? !face?.installed : !picked);
    drawWindow();
  }

  /** Changing: who the cached track follows at the frame shown (tagged "current"). */
  async function loadCurrent(): Promise<void> {
    const snap = store.snapshot.reframe?.[clipId];
    if (!changing || snap?.state !== "ready") return;
    try {
      track = await fetchReframeTrack(snap.track);
    } catch {
      return;
    }
    if (closed) return;
    const follow_ = followSubject(track.frames, track.cuts, reframed!.target, { fps: track.fps });
    let best: (typeof follow_.samples)[number] | null = null;
    for (const smp of follow_.samples) if (!best || Math.abs(smp.t - peopleT) < Math.abs(best.t - peopleT)) best = smp;
    currentBox = best?.box ?? null;
    drawPeople();
  }

  async function detect(): Promise<void> {
    if (closed) return;
    const seq = ++detectSeq;
    const at = time;
    busy.hidden = false;
    empty.hidden = true;
    try {
      const d = await call<Detected>("POST", `/api/reframe/${encodeURIComponent(clipId)}/detect`, { t: at });
      if (closed || seq !== detectSeq) return;
      people = d.people;
      peopleT = d.t;
      // The detector works: its card goes (the face model's stays until that one is there).
      if (modelKind !== "face") {
        modelBox.hidden = true;
        modelKind = null;
      }
      empty.hidden = people.length > 0;
      // Pick again the person chosen before (the reopened target, or the pick on the previous frame).
      if (wanted) {
        const best = samePerson(people, wanted.box);
        wanted = null;
        if (best >= 0) picked = { t: peopleT, box: people[best].box, n: best + 1 };
      }
      drawPeople();
      if (changing) void loadCurrent();
    } catch (e) {
      if (closed || seq !== detectSeq) return;
      if (e instanceof CallError && e.code === "model-missing") void showModel();
      else env.message((e as Error).message, "error");
    } finally {
      if (seq === detectSeq) busy.hidden = true;
    }
  }

  // ---------------------------------------------------------------- the models
  /** Which model the card offers now (the person detector first; the face model for "Who speaks"). */
  let modelKind: "reframe" | "face" | null = null;

  async function faceStatus(): Promise<ModelDownloadStatus | null> {
    try {
      return await call<ModelDownloadStatus>("GET", "/api/settings/face-model");
    } catch (e) {
      env.message((e as Error).message, "error");
      return null;
    }
  }

  async function showFace(st?: ModelDownloadStatus | null): Promise<void> {
    st ??= await faceStatus();
    if (closed || !st) return;
    face = st;
    if (follow !== "speaker") return;
    if (modelKind === "reframe") return; // the person detector first
    if (st.installed) {
      if (modelKind === "face") modelBox.hidden = true;
      modelKind = null;
    } else {
      modelKind = "face";
      drawModel(st, "face");
      if (st.downloading) {
        clearTimeout(modelTimer);
        modelTimer = window.setTimeout(() => void showFace(), 400);
      }
    }
    drawPeople();
  }

  async function modelStatus(): Promise<ModelDownloadStatus | null> {
    try {
      return await call<ModelDownloadStatus>("GET", "/api/settings/reframe-model");
    } catch (e) {
      env.message((e as Error).message, "error");
      return null;
    }
  }

  async function showModel(st?: ModelDownloadStatus | null): Promise<void> {
    st ??= await modelStatus();
    if (closed || !st) return;
    if (st.installed) {
      modelBox.hidden = true;
      modelKind = null;
      void detect();
      if (follow === "speaker") void showFace();
      return;
    }
    modelKind = "reframe";
    drawModel(st, "reframe");
    if (st.downloading) {
      clearTimeout(modelTimer);
      modelTimer = window.setTimeout(() => void showModel(), 400);
    }
  }

  function drawModel(st: ModelDownloadStatus, kind: "reframe" | "face"): void {
    const url = kind === "face" ? "/api/settings/face-model" : "/api/settings/reframe-model";
    const after = (next: ModelDownloadStatus) => (kind === "face" ? showFace(next) : showModel(next));
    modelBox.hidden = false;
    empty.hidden = true;
    busy.hidden = true;
    const dl = st.downloading;
    const pct = dl ? Math.floor((dl.received / Math.max(1, dl.total)) * 100) : st.partial ? Math.floor((st.partial / Math.max(1, st.size)) * 100) : 0;
    const action = async (method: string, url: string) => {
      try {
        await after(await call<ModelDownloadStatus>(method, url));
      } catch (e) {
        env.message((e as Error).message, "error");
      }
    };
    const row = dl
      ? h(
          "div",
          { class: "rf-model-row" },
          h("div", { class: "rf-model-bar", role: "progressbar", "aria-valuenow": String(pct), "aria-valuemin": "0", "aria-valuemax": "100" }, h("i", { style: { width: `${pct}%` } })),
          h("small", { class: "rf-model-pct" }, `${pct}%`),
          iconButton("pause", t("reframe.modelPause"), () => void action("DELETE", `${url}/download`), { cls: "sm flat", data: { act: `${kind}-model-cancel` } }),
        )
      : h(
          "button",
          { type: "button", class: "btn primary rf-model-get", "data-act": `${kind}-model-download`, onclick: () => void action("POST", `${url}/download`) },
          inlineIcon("download", 14),
          h("span", {}, st.partial ? t("reframe.modelResume", { pct }) : t("reframe.modelDownload", { size: MB(st.size) })),
        );
    modelBox.replaceChildren(
      h(
        "div",
        { class: "rf-model-card", "data-model": kind },
        inlineIcon("download", 22),
        h("p", {}, kind === "face" ? t("reframe.faceModelAsk") : t("reframe.modelNeeded", { size: MB(st.size) })),
        row,
        dl ? h("small", { class: "rf-model-size" }, t("reframe.modelProgress", { received: MB(dl.received), total: MB(dl.total) })) : null,
        st.error && !dl ? h("p", { class: "rf-model-err" }, inlineIcon("warning", 13), st.error) : null,
      ),
    );
  }

  // ---------------------------------------------------------------- start
  async function start(): Promise<void> {
    const speaker = follow === "speaker" && !changing;
    if ((!picked && !speaker) || starting) return;
    const target = picked ? { t: picked.t, box: picked.box.map((v) => clamp(v, 0, 1)) as [number, number, number, number] } : undefined;
    const aim = center ? { center: true } : offset.x || offset.y ? { offset } : {};
    // Another person for a piece already analysed: the keyframes again, here, one undo step ("by" and "unsure" dropped).
    if (changing && target && track && clipNow()) {
      const r = clipNow()!.reframe ?? reframed!;
      store.apply(applyReframe(store.project, clipId, track, { smoothness: r.smoothness, framing: r.framing, target, ...aim, ...(r.enter ? { enter: r.enter } : {}) }));
      close();
      return;
    }
    starting = true;
    goBtn.disabled = true;
    try {
      await call("POST", `/api/reframe/${encodeURIComponent(clipId)}`, {
        ...(speaker ? { follow: "speaker", transition } : { target }),
        smoothness: Math.round(smoothness * 100) / 100,
        framing,
        ...aim,
        ...(all ? { all: true } : {}),
      });
      close();
    } catch (e) {
      starting = false;
      goBtn.disabled = !picked;
      if (e instanceof CallError && e.code === "model-missing") void showModel();
      else if (e instanceof CallError && e.code === "face-model-missing") void showFace();
      else env.message((e as Error).message, "error");
    }
  }

  // ---------------------------------------------------------------- open
  document.body.appendChild(dlg);
  dlg.showModal();
  setFraming(framing);
  setScope(false);
  if (!changing) {
    setFollow("person");
    setTransition("cut");
  }
  drawTime();
  drawPeople();
  loadImage();
  void (async () => {
    const st = await modelStatus();
    if (closed) return;
    if (st && !st.installed) void showModel(st);
    else void detect();
  })();
}
