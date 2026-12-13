/**
 * Inspector: properties of the current selection.
 *  - nothing selected → project (format, fps, background)
 *  - a clip          → time, position/size, chroma key, audio
 *  - a subtitle      → its text, times and position + shared subtitle style
 *  - "Legendas" head → style, SRT import/export, list of items
 *
 * Sliders update live (transient) and become one undo step on release.
 *
 * Drawing: the panel is built once per selection ("inspector.render"). While
 * the selected thing changes (a drag on the preview or the timeline, a drag of
 * one of these very fields, undo, playback over keyframes) the fields are
 * updated in place ("inspector.patch"): every control that shows a value
 * registers a `sync` when it is built, which reads the value from the store
 * and writes it only when it differs. A rebuild happens only when the
 * selection changes or when something a `sync` does not cover did (see
 * `shapeOf`), and never during a drag, so the field under the pointer stays
 * the same element. Because the panel outlives edits, no handler here may
 * use the project, clip or caption it was built with: they read the store
 * when they run.
 */
import { folderName } from "../../../src/core/folder-names.js";
import {
  askCaptionAdjustButton,
  askNewCaptionAnimation,
  captionAnimationChoices,
  customStateMark,
  isCustomCaption,
  captionBoxControls,
  captionDefaultButtons,
  captionLineControls,
  captionLookChips,
  captionParamControls,
  captionTextToggles,
  outlineScrub,
} from "./caption-style.js";
import {
  assetIndex, clipIndex, deleteClip, keyframeTimes, lengthOf, propValue, setAnimated, setClipVariable, setKeyframeEase, setPropAt, setPropsAt, setTransition, toggleKeyframe, trimEnd, updateClip, updateSubtitle, setAudioFade, setClipVoice, setClipCutout, setClipDuck, lockDuck, unlockDuck, setClipSpeed,

} from "../../../src/core/edit.js";
import { parseSrt, toSrt } from "../../../src/core/srt.js";
import { coerceValue, type VariableDecl, type VariableValue } from "../../../src/core/hf-variables.js";
import { CHROMA_PRESETS, CROP_PROPS, clipSpeed, frameSize, isAnimationAsset, MAX_SPEED, MIN_SPEED, speedApplies, resolveKeyColor, type Aspect, type KeyProp as Animatable, type Clip, type Ease, type Project } from "../../../src/schema/project.js";
import { canHaveBackdrop } from "../../../src/core/layout.js";
import type { EditorStore } from "../state/store.js";
import { fmtSec, h } from "./dom.js";
import { iconButton, info, inlineIcon } from "./icons.js";
import { fontInput } from "../system-fonts.js";
import { fmtSpeed } from "./timeline.js";
import { fmtNumber, t, tn } from "../../../src/i18n/index.js";
import { duckKeyframes, duckPlan, duckSettings, type ClipDuck } from "../../../src/core/ducking.js";
import type { ResolvedTimeline } from "../../../src/core/timeline.js";
import { perfCount } from "../perf.js";
import { customCaptionState } from "../engine/subtitles.js";

/** Ducking off: also drops the volume keyframes a "Lock as keyframes" made. */
function unlockAndOff(p: Project, id: string): Project {
  return setClipDuck(unlockDuck(p, id), id, undefined);
}

export interface InspectorEnv {
  time(): number;
  seek(tt: number): void;
  pickColor(cb: (hex: string) => void): void;
  setAspect(aspect: Aspect, size?: { width: number; height: number }): void;
  /** Applies a dissolve to an edge of a clip (it may end up on the neighbor, as a cross dissolve). */
  addDissolve(clipId: string, side: "in" | "out"): void;
  /** Starts dragging a dissolve to drop on a clip edge in the timeline. */
  dragDissolve(e: PointerEvent): void;
  /** Crop mode on the preview (handles over the picture, Canva style). */
  cropOnPreview?(clipId: string): void;
  /** A short note to the person (e.g. "saved as your default style"). */
  message?(text: string): void;
  /** The preview's resolved timeline (automatic ducking reads it). */
  timelineNow?(): ResolvedTimeline | null;
}

export interface ScrubOptions {
  step?: number;
  min?: number;
  /** A function when the limit depends on something that changes while the field lives. */
  max?: number | (() => number);
  /** Shown value = value × scale (e.g. 100 for percent). */
  scale?: number;
  digits?: number;
  suffix?: string;
  tip?: string;
  perPx?: number;
}

/** A control that shows a number: `setValue` shows one that changed elsewhere (unscaled, as the handlers get it). */
export interface ValueElement extends HTMLElement {
  setValue(v: number): void;
}

const maxOf = (o: ScrubOptions): number => (typeof o.max === "function" ? o.max() : (o.max ?? Infinity));

/**
 * A number changed like in Premiere: drag it sideways (Shift = 10×, Alt = fine),
 * click to type, ↑/↓ to step. `drag` runs live while dragging and `dragEnd` on
 * release; typing and the arrows call `set`. Values given to the handlers are
 * unscaled. Also used by the sequence inspector (ui/sequence.ts).
 */
export function scrubInput(value: number, on: { drag(v: number): void; dragEnd(): void; set(v: number): void }, o: ScrubOptions = {}): ValueElement {
  const k = o.scale ?? 1;
  const digits = o.digits ?? 0;
  const step = o.step ?? 1;
  const clamp = (v: number) => Math.min(maxOf(o), Math.max(o.min ?? -Infinity, v));
  const fmt = (v: number) => fmtNumber(Math.round(v * 10 ** digits) / 10 ** digits, { maximumFractionDigits: digits, useGrouping: false });
  const parse = (tt: string) => Number(tt.replace(",", ".").replace(/[^\d.+-]/g, ""));
  const input = h("input", { type: "text", inputMode: "decimal", class: "sc-in", value: fmt(value * k), spellcheck: false });
  if (o.tip) input.dataset.tip = o.tip;
  input.addEventListener("pointerdown", (e: PointerEvent) => {
    if (document.activeElement === input || e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX;
    const v0 = parse(input.value);
    let dragged = false;
    document.body.classList.add("scrubbing");
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      if (!dragged && Math.abs(dx) < 3) return;
      dragged = true;
      const mul = ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1;
      const v = clamp(v0 + Math.round(dx * (o.perPx ?? 1)) * step * mul);
      input.value = fmt(v);
      on.drag(v / k);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("scrubbing");
      if (dragged) on.dragEnd();
      else {
        input.focus();
        input.select();
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
  input.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Enter") input.blur();
    else if (e.key === "Escape") {
      input.value = fmt(value * k);
      input.blur();
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const v = clamp(parse(input.value) + (e.key === "ArrowUp" ? 1 : -1) * step * (e.shiftKey ? 10 : 1));
      input.value = fmt(v);
      on.set(v / k);
    }
  });
  input.addEventListener("change", () => {
    const v = parse(input.value);
    if (input.value.trim() !== "" && Number.isFinite(v)) on.set(clamp(v) / k);
  });
  const el = h("span", { class: "sc" }, input, o.suffix ? h("em", {}, o.suffix) : null) as ValueElement;
  el.setValue = (v) => {
    value = v;
    // Typing in it: the person's text stays.
    if (document.activeElement === input) return;
    const text = fmt(v * k);
    if (input.value !== text) input.value = text;
  };
  return el;
}

/**
 * A value changed by dragging its text sideways (the label and the number
 * together, like a slider without the track): Shift = 10×, Alt = fine.
 * `drag` runs live, `dragEnd` on release. Values are unscaled, as in scrubInput.
 */
export function dragText(label: string, value: number, on: { drag(v: number): void; dragEnd(): void }, o: ScrubOptions = {}): ValueElement {
  const k = o.scale ?? 1;
  const digits = o.digits ?? 0;
  const clamp = (v: number) => Math.min(maxOf(o), Math.max(o.min ?? -Infinity, v));
  const fmt = (v: number) => fmtNumber(Math.round(v * 10 ** digits) / 10 ** digits, { maximumFractionDigits: digits, useGrouping: false });
  const val = h("b", {}, `${fmt(value * k)}${o.suffix ?? ""}`);
  const el = h("div", { class: "f drag-text", "data-tip": o.tip ?? "" }, h("span", {}, label), val, h("i", { class: "dt-arrows" }, "↔")) as HTMLElement as ValueElement;
  el.setValue = (v) => {
    value = v;
    const text = `${fmt(v * k)}${o.suffix ?? ""}`;
    if (val.textContent !== text) val.textContent = text;
  };
  el.addEventListener("pointerdown", (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX;
    const v0 = value * k;
    let dragged = false;
    document.body.classList.add("scrubbing");
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      if (!dragged && Math.abs(dx) < 3) return;
      dragged = true;
      const mul = ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1;
      const v = clamp(v0 + Math.round(dx * (o.perPx ?? 1)) * (o.step ?? 1) * mul);
      val.textContent = `${fmt(v)}${o.suffix ?? ""}`;
      on.drag(v / k);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("scrubbing");
      if (dragged) on.dragEnd();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
  return el;
}

/** A property row: label, values, then (for animatable ones) the keyframe buttons. */
export function prow(label: string, ...vals: (HTMLElement | null)[]): HTMLElement {
  return h("div", { class: "f prow" }, h("span", {}, label), h("div", { class: "vals" }, ...vals));
}

/** A section; a title given as [title, tip] gets a small ⓘ whose tooltip explains it. */
/**
 * A small state mark (spinner with the percentage, a check or a warning)
 * whose sentence is its tooltip: a state never takes a line of text.
 */
export function stateBadge(cls: string, state: string, text: string, label?: string): HTMLElement {
  const ico = state === "ready" ? "check" : state === "error" ? "warning" : "refresh";
  return h(
    "span",
    { class: `state-badge ${cls} ${state}`, "data-state": state, "data-tip": text, "aria-label": text, role: "status" },
    inlineIcon(ico, 13),
    label ? h("small", {}, label) : null,
  );
}

export function section(title: string | [string, string], ...children: (Node | null)[]): HTMLElement {
  const head = typeof title === "string" ? h("h3", {}, title) : h("h3", {}, title[0], info(title[1]));
  return h("section", {}, head, ...children);
}


/** Fields of the inspector that hold the panel while the person types in them (checkboxes, color wells and sliders commit at once). */
const TYPING = "input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=range]), textarea";
/**
 * What the caption panels show of the custom animation (its warning mark; its code goes into a saved look).
 * Read where the panel reads it, so it is exact whichever event brought it (a project or a media one) and
 * nothing else about the files (a preview copy's progress) rebuilds the panel.
 */
const customShape = (): unknown[] => {
  const s = customCaptionState();
  return [s?.path, s?.code, s?.error];
};
const sameShape = (a: unknown[], b: unknown[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export class Inspector {
  private root = h("div", { class: "insp" });
  private lastKey = "";
  private textFocus: string | null = null;
  /** One per control that shows a value: reads it from the store and writes it when it differs (see the header). */
  private syncs: (() => void)[] = [];
  /** What the panel was built from, besides the values the syncs keep current (see `shapeOf`). */
  private shape: unknown[] | null = null;
  /** Not on screen (covered by the Text window, or its panel collapsed): nothing is drawn until it shows again. */
  private hidden = false;
  private pendingForce = false;

  constructor(host: HTMLElement, private readonly store: EditorStore, private readonly env: InspectorEnv) {
    host.appendChild(this.root);
  }

  /**
   * Brings the panel up to date with the store. It is rebuilt when the
   * selection changed, when `force` is given, or when something its fields
   * cannot follow in place changed; otherwise the fields are updated in place.
   * Never rebuilt while a drag is in progress (the field under the pointer
   * must stay) or while the person types in one of its fields.
   */
  render(force = false): void {
    if (this.hidden) {
      this.pendingForce ||= force;
      return;
    }
    const key = JSON.stringify(this.store.selection);
    if (!force && key === this.lastKey && this.shape) {
      const a = document.activeElement;
      // Only a field being edited holds the panel; a focused button must not keep it.
      const typing = !!a && this.root.contains(a) && a.matches(TYPING);
      if (typing || this.store.dragging || sameShape(this.shape, this.shapeOf())) return this.patch();
    }
    perfCount("inspector.render");
    this.lastKey = key;
    const sel = this.store.selection;
    const p = this.store.project;
    let body: HTMLElement[];
    const c = this.selectedClip();
    this.syncs = [];
    if (c) body = this.clipPanel(p, c);
    else if (sel?.kind === "subtitle" && p.subtitles.items[sel.index]) body = [...this.subtitlePanel(p, sel.index), ...this.stylePanel(p)];
    else if (sel?.kind === "subtitles") body = [...this.stylePanel(p), ...this.subtitleList(p)];
    else body = this.projectPanel(p);
    this.root.replaceChildren(...body);
    this.shape = this.shapeOf();
    this.timeKey = this.frameKey();
    if (this.textFocus) {
      this.root.querySelector<HTMLTextAreaElement>(`[data-focus="${this.textFocus}"]`)?.focus();
      this.textFocus = null;
    }
  }

  /** The values changed: every field shows the store's value now. No element is replaced. */
  private patch(): void {
    perfCount("inspector.patch");
    for (const sync of this.syncs) sync();
    this.timeKey = this.frameKey();
  }

  /** Hidden, the panel is not drawn; shown again, it catches up once. */
  setVisible(on: boolean): void {
    if (on === !this.hidden) return;
    this.hidden = !on;
    if (!on) return;
    const force = this.pendingForce;
    this.pendingForce = false;
    this.render(force);
  }

  /** The clip whose panel shows (a clip, or the clip of a selected transition). */
  private selectedClip(): Clip | undefined {
    const sel = this.store.selection;
    const id = sel?.kind === "clip" ? sel.id : sel?.kind === "transition" ? sel.clipId : undefined;
    return id ? clipIndex(this.store.project.clips).get(id) : undefined;
  }

  /**
   * Everything the built panel depends on that no `sync` keeps current, as a
   * list compared item by item with `===` (the store keeps the identity of
   * what did not change, so objects compare exactly). Numbers a `sync` shows
   * are left out, so dragging them never asks for a rebuild; a part of the
   * project that is not listed as left out below asks for one when it
   * changes, which is the safe side.
   */
  private shapeOf(): unknown[] {
    const sel = this.store.selection;
    const p = this.store.project;
    const c = this.selectedClip();
    if (c) {
      const kf = c.keyframes as Record<string, unknown[] | undefined> | undefined;
      const snap = this.store.snapshot;
      const m = this.store.media[c.asset];
      const duck = c.audio.duck && !c.audio.duck.locked ? this.duckInfo(c) : null;
      // Left out: the times, the animatable values, the crop, the fades, the chroma sliders, the blur and the transition lengths (all shown by fields with a sync); keyframes count only as "which properties are animated" (their rows follow the playhead by themselves).
      const rest = {
        ...c,
        start: 0,
        in: 0,
        out: 0,
        duration: 0,
        transform: { fit: c.transform.fit },
        crop: !!c.crop,
        backdrop: !!c.backdrop,
        keyframes: kf ? Object.keys(kf).filter((k) => kf[k]?.length).sort() : [],
        audio: { ...c.audio, volume: 0, fadeIn: 0, fadeOut: 0, duck: c.audio.duck && { ...c.audio.duck, amount: 0 } },
        chromaKey: c.chromaKey && { ...c.chromaKey, similarity: 0, blend: 0 },
        transitionIn: c.transitionIn && { ...c.transitionIn, duration: 0 },
        transitionOut: c.transitionOut && { ...c.transitionOut, duration: 0 },
      };
      return [
        "clip",
        p.format,
        assetIndex(p.assets).get(c.asset),
        this.voiceChoosing === c.id,
        // Of the file, only what the panel shows (a preview copy getting ready changes nothing here).
        JSON.stringify([rest, m && [m.kind, m.width, m.height, m.hasAudio, m.alpha, m.hyperframes?.variables], snap.voice?.[c.id], snap.cutout?.[c.id], duck && [duck.inside, duck.pending]]),
      ];
    }
    if (sel?.kind === "subtitle" && p.subtitles.items[sel.index]) {
      const it = p.subtitles.items[sel.index];
      // Left out: its text, times and position (fields with a sync). The style's own fields are rebuilt with the style: its controls are made from a copy of it.
      const rest = { ...it, start: 0, end: 0, text: "", words: 0, x: it.x !== undefined || it.y !== undefined, y: 0 };
      return ["subtitle", p.format, p.subtitles.style, ...customShape(), JSON.stringify(rest)];
    }
    if (sel?.kind === "subtitles") return ["subtitles", p.format, p.subtitles.style, ...customShape(), p.subtitles.items, p.name];
    return ["project", p.format, p.name];
  }

  private timeKey = "";
  private frameKey(): string {
    return String(Math.round(this.env.time() * this.store.project.format.fps));
  }

  /**
   * The playhead moved: the values of animated properties (and the ◆ state)
   * depend on it, so the fields follow it when the selected clip has
   * keyframes. Once per timeline frame, in place, and not at all while hidden.
   */
  onTime(): void {
    if (this.hidden || !this.shape) return;
    const c = this.selectedClip();
    if (!c?.keyframes || !Object.values(c.keyframes).some((k) => k?.length)) return;
    if (this.frameKey() !== this.timeKey) this.patch();
  }

  /** Focus the text box of a subtitle (double click on the timeline). */
  focusSubtitleText(index: number): void {
    this.store.select({ kind: "subtitle", index });
    this.textFocus = "subtext";
    this.render(true);
    this.root.querySelector<HTMLTextAreaElement>(`[data-focus="subtext"]`)?.select();
  }

  // ------------------------------------------------------------ helpers

  private apply(next: Project): void {
    this.store.apply(next);
  }

  /** The clip as it is now (the panel outlives edits: nothing may keep the clip it was built with). */
  private clipNow(id: string): () => Clip | undefined {
    return () => clipIndex(this.store.project.clips).get(id);
  }

  private lengthNow(c: Clip): number {
    try {
      return lengthOf(c, this.store.media, this.store.project.assets);
    } catch {
      return 0;
    }
  }

  /** Number input (commit on change). */
  private num(label: string, value: number | undefined, set: (v: number) => Project, o: { step?: number; min?: number; max?: number; suffix?: string; placeholder?: string } = {}): HTMLElement {
    const input = h("input", { type: "number", value: value === undefined ? "" : fmtSec(value), step: String(o.step ?? 1), placeholder: o.placeholder ?? "" });
    if (o.min !== undefined) input.min = String(o.min);
    if (o.max !== undefined) input.max = String(o.max);
    input.addEventListener("change", () => {
      const v = Number(input.value);
      if (input.value !== "" && Number.isFinite(v)) this.apply(set(v));
    });
    return h("label", { class: "f" }, h("span", {}, label), input, o.suffix ? h("em", {}, o.suffix) : null);
  }

  /** Slider + number box; live preview while dragging, one undo step on release. `read` gives the value now. */
  private slider(label: string, read: () => number | undefined, set: (v: number) => Project, o: { min: number; max: number; step: number; scale?: number; suffix?: string }): HTMLElement {
    const k = o.scale ?? 1;
    const value = read() ?? 0;
    const range = h("input", { type: "range", min: String(o.min), max: String(o.max), step: String(o.step), value: String(value * k) });
    const box = h("input", { type: "number", min: String(o.min), max: String(o.max), step: String(o.step), value: String(Math.round(value * k * 100) / 100) });
    range.addEventListener("input", () => {
      box.value = range.value;
      this.store.transient(set(Number(range.value) / k));
    });
    range.addEventListener("change", () => this.store.commit());
    box.addEventListener("change", () => {
      const v = Number(box.value);
      if (Number.isFinite(v)) this.apply(set(v / k));
    });
    this.syncs.push(() => {
      const v = read();
      if (v === undefined) return;
      // The slider rounds what it is given to its step: written only when it shows another step (never under the thumb being dragged).
      if (Math.abs(Number(range.value) - v * k) > o.step / 2) range.value = String(v * k);
      const b = String(Math.round(v * k * 100) / 100);
      if (document.activeElement !== box && box.value !== b) box.value = b;
    });
    return h("label", { class: "f slider" }, h("span", {}, label), range, box, o.suffix ? h("em", {}, o.suffix) : null);
  }

  /**
   * A value you change like in Premiere: drag it sideways (Shift = 10×, Alt = fine),
   * click to type, ↑/↓ to step. Live while dragging, one undo step on release.
   * `read` gives the value now (undefined: what it shows is gone).
   */
  private scrub(read: () => number | undefined, set: (v: number) => Project, o: ScrubOptions = {}): HTMLElement {
    const el = scrubInput(
      read() ?? 0,
      {
        drag: (v) => this.store.transient(set(v)),
        dragEnd: () => this.store.commit(),
        set: (v) => this.apply(set(v)),
      },
      o,
    );
    this.syncs.push(() => {
      const v = read();
      if (v !== undefined) el.setValue(v);
    });
    return el;
  }

  /** A property row: label, values, then (for animatable ones) the keyframe buttons. */
  private prow(label: string, ...vals: (HTMLElement | null)[]): HTMLElement {
    return prow(label, ...vals);
  }

  /** A section; a title given as [title, tip] gets a small ⓘ whose tooltip explains it. */
  private section(title: string | [string, string], ...children: (Node | null)[]): HTMLElement {
    return section(title, ...children);
  }

  private color(label: string, value: string, set: (v: string) => Project): HTMLElement {
    const input = h("input", { type: "color", value: value.toLowerCase() });
    const hex = h("input", { type: "text", value: value.toUpperCase(), class: "hex", maxLength: 7 });
    input.addEventListener("change", () => this.apply(set(input.value.toUpperCase())));
    hex.addEventListener("change", () => {
      const v = hex.value.trim().toUpperCase();
      if (/^#?[0-9A-F]{6}$/.test(v)) this.apply(set(v.startsWith("#") ? v : `#${v}`));
    });
    return h("label", { class: "f" }, h("span", {}, label), input, hex);
  }

  // ------------------------------------------------------------ project

  private projectPanel(p: Project): HTMLElement[] {
    const custom = p.format.width !== undefined || p.format.height !== undefined;
    const size = frameSize(p);
    const aspectBtn = (a: Aspect) =>
      h("button", { class: !custom && p.format.aspect === a ? "on" : "", "data-aspect": a, onclick: () => this.env.setAspect(a) }, a);
    const customBtn = h("button", { class: custom ? "on" : "", "data-aspect": "custom", onclick: () => this.env.setAspect(p.format.aspect, { width: size.width, height: size.height }) }, t("inspector.custom"));
    const dim = (v: number, set: (n: number) => { width: number; height: number }) => {
      const input = h("input", { type: "number", min: 16, max: 8192, step: 2, value: String(v), class: "dim" });
      input.addEventListener("change", () => {
        const n = Math.round(Number(input.value));
        if (Number.isFinite(n) && n >= 16 && n <= 8192) this.env.setAspect(p.format.aspect, set(n));
        else input.value = String(v);
      });
      return input;
    };
    const sizeRow = custom
      ? h(
          "div",
          { class: "f" },
          h("span", {}, t("inspector.size")),
          h("div", { class: "dims" }, dim(size.width, (n) => ({ width: n, height: size.height })), " × ", dim(size.height, (n) => ({ width: size.width, height: n }))),
        )
      : null;
    const nameInput = h("input", { type: "text", value: p.name ?? "" });
    nameInput.addEventListener("change", () => this.apply({ ...this.store.project, name: nameInput.value || undefined }));
    // The format is part of the panel's shape: `p.format` is the current one whenever these run.
    const withFormat = (patch: Partial<Project["format"]>): Project => ({ ...this.store.project, format: { ...this.store.project.format, ...patch } });
    return [
      this.section(
        [t("inspector.project"), t("inspector.projectHint")],
        h("label", { class: "f" }, h("span", {}, t("inspector.name")), nameInput),
        h("div", { class: "f" }, h("span", {}, t("inspector.format")), h("div", { class: "seg wrap" }, aspectBtn("9:16"), aspectBtn("4:5"), aspectBtn("1:1"), aspectBtn("16:9"), customBtn)),
        sizeRow,
        this.num(t("inspector.fps"), p.format.fps, (v) => withFormat({ fps: Math.max(1, Math.min(120, v)) }), { step: 1, min: 1, max: 120 }),
        this.color(t("inspector.background"), p.format.background, (v) => withFormat({ background: v })),
      ),
    ];
  }

  // ------------------------------------------------------------ clip

  private clipPanel(p: Project, c: Clip): HTMLElement[] {
    const media = this.store.media[c.asset];
    const asset = p.assets.find((a) => a.id === c.asset);
    const isImage = (media?.kind ?? asset?.type) === "image";
    const isAudio = (media?.kind ?? asset?.type) === "audio";
    const now = this.clipNow(c.id);
    /** A value of the clip as it is now. */
    const live =
      <T>(get: (k: Clip) => T) =>
      (): T | undefined => {
        const k = now();
        return k ? get(k) : undefined;
      };
    const up = (patch: Partial<Clip>) => updateClip(this.store.project, c.id, patch);
    const tt = c.transform;
    const frame = frameSize(p);

    // Header: the name is edited in place; type and size underneath.
    const nameInput = h("input", { type: "text", class: "insp-name", value: c.name ?? "", placeholder: asset?.name ?? c.asset, "data-tip": t("inspector.clipName") });
    nameInput.addEventListener("change", () => this.apply(up({ name: nameInput.value || undefined })));
    nameInput.addEventListener("keydown", (e: KeyboardEvent) => e.key === "Enter" && nameInput.blur());
    const header = h(
      "div",
      { class: "insp-head" },
      nameInput,
      h("div", { class: "sub" }, `${isImage ? t("inspector.kindImage") : isAudio ? t("inspector.kindAudio") : isAnimationAsset(asset) ? t("inspector.kindAnimation") : t("inspector.kindVideo")}${media?.width ? ` · ${media.width}×${media.height}` : ""} · ${c.id}`),
    );

    // Time: three values side by side.
    const tcell = (label: string, el: HTMLElement) => h("div", { class: "tcell" }, h("label", {}, label), el);
    const timeSec = h(
      "section",
      { class: "tgrid" },
      tcell(t("inspector.start"), this.scrub(live((k) => k.start), (v) => up({ start: Math.max(0, v) }), { step: 1 / p.format.fps, min: 0, digits: 2, suffix: "s", tip: t("inspector.startTip") })),
      isImage ? null : tcell(t("inspector.in"), this.scrub(live((k) => k.in), (v) => up({ in: Math.max(0, v) }), { step: 1 / p.format.fps, min: 0, digits: 2, suffix: "s", tip: t("inspector.inTip") })),
      tcell(t("inspector.duration"), this.scrub(live((k) => this.lengthNow(k)), (v) => trimEnd(this.store.project, this.store.media, c.id, (now() ?? c).start + Math.max(0.04, v)), { step: 1 / p.format.fps, min: 0.04, digits: 2, suffix: "s" })),
    );

    const speedSec = speedApplies(asset?.type) ? this.speedSection(c) : null;

    const fitSel = h(
      "select",
      { class: "mini", "data-tip": t("inspector.fitTip") },
      ...(["contain", "cover", "fill", "none"] as const).map((f) =>
        h("option", { value: f, selected: tt.fit === f }, { contain: t("inspector.fitContain"), cover: t("inspector.fitCover"), fill: "Esticar", none: t("inspector.fitNone") }[f]),
      ),
    );
    fitSel.addEventListener("change", () => this.apply(up({ transform: { fit: fitSel.value as Clip["transform"]["fit"] } as never })));

    const quick = (icon: string, tip: string, tr: Partial<Clip["transform"]>, reset = false) =>
      iconButton(icon, tip, () => this.apply(updateClip(up({ transform: tr as never }), c.id, reset ? { keyframes: undefined } : {})), { cls: "sm flat" });

    // Animatable properties show their value at the playhead; with the stopwatch on, edits add keyframes.
    const val = (prop: Animatable) => live((k) => propValue(k, prop, this.env.time() - k.start, frame));
    // The playhead and the clip may have moved since this panel was drawn: use the time when the edit happens.
    const setAt = (prop: Animatable) => (v: number) => setPropAt(this.store.project, c.id, prop, this.env.time() - (now() ?? c).start, v);
    const transformSec = isAudio
      ? null
      : this.section(
          [
            t("inspector.motion"),
            t("inspector.motionHint"),
          ],
          this.animated(c, ["x", "y"], this.prow(t("inspector.position"), this.scrub(val("x"), setAt("x"), { suffix: "X", tip: t("inspector.xTip") }), this.scrub(val("y"), setAt("y"), { suffix: "Y", tip: t("inspector.yTip") }))),
          this.animated(c, "scale", this.prow(t("inspector.zoom"), this.scrub(val("scale"), (v) => setAt("scale")(v), { scale: 100, min: 1, max: 1000, suffix: "%" }))),
          this.animated(c, "rotation", this.prow(t("inspector.rotation"), this.scrub(val("rotation"), setAt("rotation"), { min: -3600, max: 3600, suffix: "°" }))),
          this.animated(c, "opacity", this.prow(t("inspector.opacity"), this.scrub(val("opacity"), setAt("opacity"), { scale: 100, min: 0, max: 100, suffix: "%" }))),
          ...this.easeRow(c),
          h(
            "div",
            { class: "f prow" },
            h("span", {}, t("inspector.fit")),
            h(
              "div",
              { class: "vals" },
              fitSel,
              quick("dot", t("inspector.center"), { x: undefined, y: undefined }),
              quick("fit", t("inspector.fillScreen"), { fit: "cover", scale: 1, x: undefined, y: undefined, rotation: 0 }),
              quick("refresh", t("inspector.reset"), { fit: isImage ? "none" : "contain", scale: 1, x: undefined, y: undefined, rotation: 0, opacity: 1 }, true),
            ),
          ),
        );

    const transitionSec = isAudio ? null : this.transitionSection(c);
    const cropSec = isAudio ? null : this.cropSection(c, up);

    const chromaSec = isAudio ? null : this.chromaSection(c, up);

    const kind = media?.kind ?? (asset?.type === "image" ? "image" : asset?.type === "audio" ? "audio" : "video");
    const backdropSec = canHaveBackdrop(kind, media?.alpha ?? (asset ? isAnimationAsset(asset) : false)) ? this.backdropSection(c, up) : null;

    const cutoutSec = (kind === "video" || kind === "image") && !media?.alpha && !(asset && isAnimationAsset(asset)) ? this.cutoutSection(c, kind === "image") : null;

    const audioSec =
      isImage || (media && !media.hasAudio)
        ? null
        : this.section(
            [t("inspector.audio"), t("inspector.audioHint")],
            this.animated(
              c,
              "volume",
              this.prow(
                t("inspector.volume"),
                this.scrub(val("volume"), setAt("volume"), { scale: 100, min: 0, max: 400, suffix: "%" }),
                iconButton(c.audio.muted ? "mute" : "volume", c.audio.muted ? t("timeline.unmute") : t("timeline.mute"), () => this.apply(up({ audio: { muted: !c.audio.muted } as never })), {
                  cls: `sm flat${c.audio.muted ? " on" : ""}`,
                }),
              ),
            ),
            this.prow(
              t("inspector.fade"),
              this.scrub(live((k) => k.audio.fadeIn ?? 0), (v) => setAudioFade(this.store.project, this.store.media, c.id, "in", v), { step: 0.05, digits: 2, min: 0, suffix: "s ↗", tip: t("inspector.fadeIn") }),
              this.scrub(live((k) => k.audio.fadeOut ?? 0), (v) => setAudioFade(this.store.project, this.store.media, c.id, "out", v), { step: 0.05, digits: 2, min: 0, suffix: "s ↘", tip: t("inspector.fadeOut") }),
            ),
            asset && isAnimationAsset(asset) ? null : this.duckRows(c),
            asset && isAnimationAsset(asset) ? null : this.voiceRows(c),
          );

    const varsSec = asset && isAnimationAsset(asset) ? this.variablesSection(c, media?.hyperframes?.variables ?? []) : null;

    const danger = h("div", { class: "row end" }, h("button", { class: "btn sm danger", onclick: () => this.apply(deleteClip(this.store.project, c.id)) }, t("inspector.deleteClip")));
    return [header, timeSec, speedSec!, varsSec!, transformSec!, cropSec!, transitionSec!, cutoutSec!, backdropSec!, chromaSec!, audioSec!, danger].filter(Boolean);
  }

  /**
   * Speed (video and audio clips): a value (0.1× to 10×) and presets. The
   * clip keeps the same piece of the file, so it gets longer (slow motion) or
   * shorter on the timeline, and what follows on its track moves along.
   */
  private speedSection(c: Clip): HTMLElement {
    const sp = clipSpeed(c);
    const set = (v: number) => setClipSpeed(this.store.project, this.store.media, c.id, v);
    const preset = (v: number) =>
      h("button", { class: Math.abs(sp - v) < 1e-6 ? "on" : "", "data-speed": String(v), onclick: () => this.apply(set(v)) }, fmtSpeed(v));
    const quiet = sp < 0.25 || sp > 4;
    return this.section(
      [t("inspector.speed"), t("inspector.speedHint")],
      this.prow(t("inspector.speed"), this.scrub(() => { const k = this.clipNow(c.id)(); return k && clipSpeed(k); }, (v) => set(Math.min(MAX_SPEED, Math.max(MIN_SPEED, v))), { step: 0.05, min: MIN_SPEED, max: MAX_SPEED, digits: 2, suffix: "×", tip: t("inspector.speedTip") })),
      h("div", { class: "seg wrap speed-presets" }, ...[0.25, 0.5, 1, 2, 4].map(preset)),
      quiet ? h("span", { class: "state-badge error", "data-speed-hint": "", "data-tip": t("inspector.speedQuiet"), "aria-label": t("inspector.speedQuiet") }, inlineIcon("mute", 13)) : null,
    );
  }

  /**
   * Automatic ducking: on/off, how much it goes down, what it found, and
   * "Lock as keyframes" / "Restore automatic".
   */
  private duckRows(c: Clip): HTMLElement {
    const d = c.audio.duck;
    const wrap = h("div", { class: "duck", "data-duck": d ? (d.locked ? "locked" : "on") : "off" });
    const toggle = h("input", { type: "checkbox", checked: !!d, "data-act": "duck-toggle" });
    toggle.addEventListener("change", () => this.apply(toggle.checked ? setClipDuck(this.store.project, c.id, {}) : unlockAndOff(this.store.project, c.id)));
    wrap.append(h("label", { class: "f prow check", "data-tip": t("ducking.tip") }, h("span", {}, t("ducking.title")), h("div", { class: "vals" }, toggle)));
    if (!d) return wrap;
    if (d.locked) {
      wrap.append(
        h("div", { class: "row end" }, h("button", { class: "btn sm", "data-act": "duck-restore", "data-tip": t("ducking.lockedHint"), onclick: () => this.apply(unlockDuck(this.store.project, c.id)) }, t("ducking.restore"))),
      );
      return wrap;
    }
    const now = this.clipNow(c.id);
    const duckNow = () => {
      const dk = now()?.audio.duck;
      return dk && !dk.locked ? dk : undefined;
    };
    wrap.append(
      this.prow(
        t("ducking.amount"),
        this.scrub(
          () => {
            const dk = duckNow();
            return dk && -duckSettings(dk).amount;
          },
          (v) => setClipDuck(this.store.project, c.id, { ...(duckNow() ?? d), amount: Math.round(Math.max(1, Math.min(40, -v)) * 10) / 10 }),
          { step: 0.5, min: -40, max: -1, digits: 1, suffix: " dB", tip: t("ducking.amountTip") },
        ),
      ),
    );
    const { inside, pending } = this.duckInfo(c);
    const state = pending ? t("ducking.finding") : inside ? tn("ducking.found", inside) : t("ducking.none");
    const badge = stateBadge("duck-state", pending ? "working" : inside ? "ready" : "none", state, pending ? undefined : String(inside));
    badge.dataset.state = pending ? "pending" : String(inside);
    wrap.querySelector(".f.prow .vals")?.append(badge);
    if (inside) {
      wrap.append(
        h(
          "div",
          { class: "row end" },
          h(
            "button",
            {
              class: "btn sm",
              "data-act": "duck-lock",
              "data-tip": t("ducking.lockTip"),
              // The clip may have moved or been trimmed since the panel was drawn: the curve is worked out when asked for.
              onclick: () => {
                const k = now();
                if (k?.audio.duck) this.apply(lockDuck(this.store.project, c.id, duckKeyframes(k, k.start, this.lengthNow(k), this.duckInfo(k).spans, duckSettings(k.audio.duck))));
              },
            },
            t("ducking.lock"),
          ),
        ),
      );
    }
    return wrap;
  }

  /** What automatic ducking found for a clip: the speech of the others, how many stretches fall inside it, and whether speech is still being looked for. */
  private duckInfo(c: Clip): { spans: [number, number][]; inside: number; pending: boolean } {
    const s = duckSettings(c.audio.duck ?? {});
    const tl = this.env.timelineNow?.();
    const plan = tl ? duckPlan(tl.clips, this.store.snapshot.speech) : new Map<string, ClipDuck>();
    const spans = plan.get(c.id)?.spans ?? [];
    const rc = tl?.clips.find((x) => x.clip.id === c.id);
    const inside = rc ? spans.filter(([a, b]) => b + s.release > rc.start && a - s.lead < rc.end).length : 0;
    return { spans, inside, pending: (this.store.snapshot.speechPending ?? []).length > 0 };
  }

  /** Clip whose "Improve voice" choice (local or online) is open. */
  private voiceChoosing: string | null = null;

  /**
   * "Improve voice": off, a button that opens the choice between the local
   * engine (offline, free) and the online one (ElevenLabs, uses credits); on,
   * the engine, the strength (local), the state of the cleaned sound and
   * "Restore original audio".
   */
  private voiceRows(c: Clip): HTMLElement {
    const v = c.audio.voice;
    const set = (voice: Clip["audio"]["voice"]) => {
      this.voiceChoosing = null;
      this.apply(setClipVoice(this.store.project, c.id, voice));
    };
    const wrap = h("div", { class: "voice", "data-voice": v?.engine ?? "off" });
    if (!v) {
      if (this.voiceChoosing !== c.id) {
        wrap.append(
          h(
            "div",
            { class: "f prow" },
            h("span", {}, t("inspector.voice")),
            h("div", { class: "vals" }, h("button", { class: "btn sm", "data-act": "voice-open", "data-tip": t("inspector.voiceTip"), onclick: () => ((this.voiceChoosing = c.id), this.render(true)) }, `✨ ${t("inspector.voiceImprove")}`)),
          ),
        );
        return wrap;
      }
      const card = (engine: "local" | "elevenlabs", title: string, hint: string) =>
        h("button", { class: "voice-card", "data-engine": engine, onclick: () => set({ engine }) }, h("b", {}, title), h("small", {}, hint));
      wrap.append(
        h("div", { class: "voice-head" }, h("span", {}, t("inspector.voiceChoose")), iconButton("close", t("common.cancel"), () => ((this.voiceChoosing = null), this.render(true)), { cls: "sm flat" })),
        h("div", { class: "voice-cards" }, card("local", t("inspector.voiceLocal"), t("inspector.voiceLocalHint")), card("elevenlabs", t("inspector.voiceOnline"), t("inspector.voiceOnlineHint"))),
      );
      return wrap;
    }
    const segBtn = (on: boolean, label: string, tip: string, fn: () => void, attr: Record<string, string>) => h("button", { class: on ? "on" : "", "data-tip": tip, onclick: fn, ...attr }, label);
    const engineSeg = h(
      "div",
      { class: "seg" },
      segBtn(v.engine === "local", t("inspector.voiceLocalShort"), t("inspector.voiceLocalHint"), () => v.engine !== "local" && set({ engine: "local" }), { "data-engine": "local" }),
      segBtn(v.engine === "elevenlabs", t("inspector.voiceOnlineShort"), `${t("inspector.voiceOnlineHint")} ${t("inspector.voiceCost")}`, () => v.engine !== "elevenlabs" && set({ engine: "elevenlabs" }), { "data-engine": "elevenlabs" }),
    );
    wrap.append(h("div", { class: "f prow" }, h("span", {}, t("inspector.voice")), h("div", { class: "vals" }, engineSeg)));
    if (v.engine === "local") {
      const st = v.strength ?? "medium";
      const sb = (s: "light" | "medium" | "strong", label: string) =>
        segBtn(st === s, label, t("inspector.voiceStrengthTip"), () => st !== s && set({ engine: "local", strength: s === "medium" ? undefined : s }), { "data-strength": s });
      wrap.append(
        h("div", { class: "f prow" }, h("span", {}, t("inspector.voiceStrength")), h("div", { class: "vals" }, h("div", { class: "seg" }, sb("light", t("inspector.voiceLight")), sb("medium", t("inspector.voiceMedium")), sb("strong", t("inspector.voiceStrong"))))),
      );
    }
    const status = this.store.snapshot.voice?.[c.id];
    const st = status?.state ?? "working";
    const text = st === "ready" ? t("inspector.voiceReady") : st === "error" ? t("inspector.voiceError", { error: (status as { error: string }).error }) : t("inspector.voiceWorking");
    const head = wrap.querySelector<HTMLElement>(".f.prow .vals")!;
    head.append(
      ...[
        stateBadge("voice-state", st, text),
        st === "error" ? iconButton("refresh", t("inspector.voiceRetry"), () => void fetch(`/api/voice/${encodeURIComponent(c.id)}/retry`, { method: "POST" }), { cls: "sm flat", data: { act: "voice-retry" } }) : null,
        iconButton("undo", `${t("inspector.voiceRestore")}: ${t("inspector.voiceRestoreTip")}`, () => set(undefined), { cls: "sm flat", data: { act: "voice-restore" } }),
      ].filter((x): x is HTMLElement => !!x),
    );
    return wrap;
  }

  private varTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * "Texts / Variables" of an animation clip: one field per variable the
   * composition declares. Typing shows at once in the preview (transient)
   * and becomes one undo step after a pause or when the field loses focus.
   */
  private variablesSection(c: Clip, decls: VariableDecl[]): HTMLElement {
    const tip =
      t("inspector.varsHint");
    if (!decls.length)
      return this.section([t("inspector.vars"), tip], h("p", { class: "hint" }, t("inspector.noVars")));
    const commit = () => {
      clearTimeout(this.varTimer);
      this.varTimer = undefined;
      this.store.commit();
    };
    // The panel is not redrawn while a field has the focus: mark the row here.
    const mark = (id: string, custom: boolean) => {
      const row = this.root.querySelector<HTMLElement>(`[data-var-row="${id}"]`);
      row?.classList.toggle("custom", custom);
      const btn = row?.querySelector<HTMLButtonElement>(".var-reset");
      if (btn) {
        btn.disabled = !custom;
        btn.classList.toggle("off", !custom);
      }
    };
    const live = (id: string, v: VariableValue | undefined, settle = 700) => {
      this.store.transient(setClipVariable(this.store.project, c.id, id, v));
      mark(id, v !== undefined);
      clearTimeout(this.varTimer);
      this.varTimer = setTimeout(commit, settle);
    };
    const set = (id: string, v: VariableValue | undefined) => {
      clearTimeout(this.varTimer);
      this.varTimer = undefined;
      this.store.transient(setClipVariable(this.store.project, c.id, id, v));
      this.store.commit();
    };
    const rows = decls.map((d) => {
      const cur = c.variables?.[d.id];
      const custom = cur !== undefined;
      const label = d.label ?? d.id;
      const def = d.default;
      const reset = iconButton("refresh", t("inspector.varReset", { def: def !== undefined ? ` (${String(def)})` : "" }), () => set(d.id, undefined), { cls: `sm flat var-reset${custom ? "" : " off"}`, disabled: !custom });
      let field: HTMLElement;
      if (d.type === "boolean") {
        const cb = h("input", { type: "checkbox", checked: custom ? cur === true : def === true });
        cb.addEventListener("change", () => set(d.id, cb.checked === (def === true) ? undefined : cb.checked));
        field = cb;
      } else if (d.type === "enum") {
        const sel = h("select", { class: "mini" }, ...(d.options ?? []).map((o) => h("option", { value: o.value, selected: (custom ? cur : def) === o.value }, o.label ?? o.value)));
        sel.addEventListener("change", () => set(d.id, sel.value === def ? undefined : sel.value));
        field = sel;
      } else if (d.type === "color") {
        const value = String(custom ? cur : (def ?? "#000000"));
        const pick = h("input", { type: "color", value: /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : "#000000" });
        const hex = h("input", { type: "text", class: "hex", value, placeholder: def === undefined ? "" : String(def), maxLength: 32 });
        pick.addEventListener("input", () => ((hex.value = pick.value.toUpperCase()), live(d.id, hex.value)));
        pick.addEventListener("change", commit);
        hex.addEventListener("change", () => set(d.id, hex.value.trim() ? hex.value.trim() : undefined));
        field = h("span", { class: "var-color" }, pick, hex);
      } else if (d.type === "number") {
        const n = h("input", { type: "number", value: custom ? String(cur) : "", placeholder: def === undefined ? "" : String(def), step: String(d.step ?? "any") });
        if (d.min !== undefined) n.min = String(d.min);
        if (d.max !== undefined) n.max = String(d.max);
        n.addEventListener("input", () => {
          const v = coerceValue(d, n.value);
          live(d.id, n.value.trim() === "" || v === null ? undefined : v);
        });
        n.addEventListener("change", commit);
        field = n;
      } else {
        const multi = (typeof def === "string" && def.includes("\n")) || (typeof cur === "string" && cur.includes("\n"));
        const tt = multi ? h("textarea", { rows: 2 }) : h("input", { type: "text" });
        tt.value = custom ? String(cur) : "";
        tt.placeholder = d.placeholder ?? (def === undefined ? "" : String(def));
        if (d.maxLength) tt.maxLength = d.maxLength;
        tt.addEventListener("input", () => live(d.id, tt.value === "" ? undefined : tt.value));
        tt.addEventListener("change", commit);
        if (tt instanceof HTMLInputElement) tt.addEventListener("keydown", (e: KeyboardEvent) => e.key === "Enter" && tt.blur());
        field = tt;
      }
      field.dataset.var = d.id;
      const row = h("div", { class: `f var-row${custom ? " custom" : ""}` }, h("span", { "data-tip": `${d.id} · ${d.type}` }, label), field, reset);
      row.dataset.varRow = d.id;
      return row;
    });
    return this.section([t("inspector.vars"), tip], ...rows);
  }

  /**
   * Adds the stopwatch and keyframe buttons to a property row. They depend on
   * the playhead (◆ on a keyframe, ◀ ▶ when there is one before / after), so
   * the group is made again when that state changes, and only then; the
   * buttons act on the clip and the time of the moment they are pressed.
   */
  private animated(c: Clip, props: Animatable | Animatable[], row: HTMLElement): HTMLElement {
    const frame = frameSize(this.store.project);
    const list = Array.isArray(props) ? props : [props];
    const prop = list.join("");
    const half = 0.5 / this.store.project.format.fps;
    const now = this.clipNow(c.id);
    const state = () => {
      const k = now() ?? c;
      const local = this.env.time() - k.start;
      const times = [...new Set(list.flatMap((pr) => keyframeTimes(k, pr)))].sort((a, b) => a - b);
      return {
        k,
        local,
        on: times.length > 0,
        here: times.some((tt) => Math.abs(tt - local) <= half),
        prev: [...times].reverse().find((tt) => tt < local - half),
        next: times.find((tt) => tt > local + half),
      };
    };
    const btn = (name: string, tip: string, fn: () => void, cls = "", disabled = false, key?: string) =>
      iconButton(name, tip, (e) => (e.preventDefault(), fn()), { cls: `sm kf ${cls}`, disabled, key });
    const build = (s: ReturnType<typeof state>) =>
      h(
        "span",
        { class: "kfs" },
        btn("stopwatch", s.on ? t("inspector.animOff") : t("inspector.animOn"), () => {
          const n = state();
          this.apply(list.reduce((p, pr) => setAnimated(p, c.id, pr, n.local, !n.on, frame), this.store.project));
        }, s.on ? "on watch" : "watch"),
        // Always shown (same row layout with or without keyframes); without any, the diamond adds the first one.
        btn("keyPrev", t("inspector.kfPrev"), () => {
          const n = state();
          if (n.prev !== undefined) this.env.seek(n.k.start + n.prev);
        }, "flat", s.prev === undefined, "["),
        btn(
          "keyframe",
          s.here ? t("inspector.kfRemove") : t("inspector.kfAdd"),
          () => {
            const n = state();
            this.apply(list.reduce((p, pr) => (n.on ? toggleKeyframe(p, c.id, pr, n.local, frame) : setAnimated(p, c.id, pr, n.local, true, frame)), this.store.project));
          },
          s.here ? "on dia" : "flat dia",
          false,
          "Alt+K",
        ),
        btn("keyNext", t("inspector.kfNext"), () => {
          const n = state();
          if (n.next !== undefined) this.env.seek(n.k.start + n.next);
        }, "flat", s.next === undefined, "]"),
      );
    const keyOf = (s: ReturnType<typeof state>) => `${s.on}|${s.here}|${s.prev === undefined}|${s.next === undefined}`;
    const first = state();
    let shown = keyOf(first);
    let kfs = build(first);
    row.classList.add("anim");
    row.classList.toggle("animated", first.on);
    row.dataset.prop = prop;
    row.append(kfs);
    this.syncs.push(() => {
      const s = state();
      const key = keyOf(s);
      if (key === shown) return;
      shown = key;
      // The button that had the focus (◀ ▶ pressed with the mouse) keeps it.
      const focused = [...kfs.children].indexOf(document.activeElement as Element);
      const next = build(s);
      kfs.replaceWith(next);
      kfs = next;
      row.classList.toggle("animated", s.on);
      if (focused >= 0) (kfs.children[focused] as HTMLElement | undefined)?.focus();
    });
    return row;
  }

  /**
   * Interpolation of the keyframes under the playhead (applies to the segment
   * that starts there): a row that is only there on a keyframe, so it comes
   * and goes with the playhead (a comment node keeps its place in the section).
   */
  private easeRow(c: Clip): Node[] {
    const half = 0.5 / this.store.project.format.fps;
    const now = this.clipNow(c.id);
    const state = () => {
      const k = now() ?? c;
      const local = this.env.time() - k.start;
      const props = (Object.keys(k.keyframes ?? {}) as Animatable[]).filter((pr) => k.keyframes![pr]!.some((x) => Math.abs(x.t - local) <= half));
      const current = props.length ? k.keyframes![props[0]]!.find((x) => Math.abs(x.t - local) <= half)!.ease : undefined;
      return { local, props, current };
    };
    const build = (s: ReturnType<typeof state>): HTMLElement | null => {
      if (!s.props.length) return null;
      const sel = h(
        "select",
        {},
        ...(["linear", "ease", "easeIn", "easeOut", "hold"] as const).map((e) =>
          h("option", { value: e, selected: e === s.current }, { linear: t("inspector.easeLinear"), ease: t("inspector.easeEase"), easeIn: t("inspector.easeIn"), easeOut: t("inspector.easeOut"), hold: t("inspector.easeHold") }[e]),
        ),
      );
      sel.addEventListener("change", () => {
        const n = state();
        let next = this.store.project;
        for (const pr of n.props) next = setKeyframeEase(next, c.id, pr, n.local, sel.value as Ease);
        this.apply(next);
      });
      sel.classList.add("mini");
      sel.dataset.tip = t("inspector.easeTip");
      return this.prow(t("inspector.curve"), sel);
    };
    const keyOf = (s: ReturnType<typeof state>) => `${s.props.join()}|${s.current ?? ""}`;
    const anchor = document.createComment("ease");
    const first = state();
    let shown = keyOf(first);
    let row = build(first);
    this.syncs.push(() => {
      const s = state();
      const key = keyOf(s);
      if (key === shown) return;
      shown = key;
      row?.remove();
      row = build(s);
      if (row) anchor.after(row);
    });
    return row ? [anchor, row] : [anchor];
  }

  private transitionSection(c: Clip): HTMLElement {
    const now = this.clipNow(c.id);
    const row = (side: "in" | "out") => {
      const tr = side === "in" ? c.transitionIn : c.transitionOut;
      const label = side === "in" ? t("inspector.transIn") : t("inspector.transOut");
      if (!tr) {
        return this.prow(
          label,
          h("button", { class: "btn sm flat btn-ico add-tr", "data-tip": t("inspector.addDissolve"), onclick: () => this.env.addDissolve(c.id, side) }, inlineIcon("plus", 12), t("timeline.dissolve")),
        );
      }
      const kind = tr.cross
        ? inlineIcon("dissolve", 14, t("inspector.crossTip"))
        : inlineIcon(side === "in" ? "fadeIn" : "fadeOut", 14, side === "in" ? t("inspector.fromTransparent") : t("inspector.toTransparent"));
      return this.prow(
        label,
        kind,
        this.scrub(
          () => {
            const k = now();
            return (side === "in" ? k?.transitionIn : k?.transitionOut)?.duration;
          },
          (v) => setTransition(this.store.project, c.id, side, v),
          // The clip can be trimmed while this field lives.
          { step: 0.05, digits: 2, min: 0.04, max: () => Math.max(0.04, this.lengthNow(now() ?? c)), suffix: "s" },
        ),
        iconButton("close", t("inspector.removeTrans"), () => this.apply(setTransition(this.store.project, c.id, side, undefined)), { cls: "sm flat" }),
      );
    };
    const sec = this.section(
      [
        t("inspector.transitions"),
        t("inspector.transHint"),
      ],
      row("in"),
      row("out"),
    );
    sec.querySelector("h3")!.append(
      h("span", { class: "dz-chip sm", "data-tip": t("inspector.dragDissolve"), onpointerdown: (e: PointerEvent) => this.env.dragDissolve(e) }, inlineIcon("dissolve", 12), t("timeline.dissolve")),
    );
    return sec;
  }

  private cropSection(c: Clip, up: (patch: Partial<Clip>) => Project): HTMLElement {
    const frame = frameSize(this.store.project);
    const now = this.clipNow(c.id);
    const opposite = { cropLeft: "cropRight", cropRight: "cropLeft", cropTop: "cropBottom", cropBottom: "cropTop" } as const;
    // One stopwatch for the whole crop: once animated, a change keys every edge at the playhead.
    const keyed = CROP_PROPS.some((pr) => c.keyframes?.[pr]?.length);
    const setEdge = (prop: keyof typeof opposite, v: number): Project => {
      const k = now() ?? c;
      const tt = this.env.time() - k.start;
      const max = 0.99 - propValue(k, opposite[prop], tt, frame);
      const value = Math.max(0, Math.min(max, v));
      if (!keyed) return setPropAt(this.store.project, c.id, prop, tt, value);
      // One edit for the four edges (the same result as setting them one after the other).
      return setPropsAt(this.store.project, c.id, Object.fromEntries(CROP_PROPS.map((pr) => [pr, pr === prop ? value : propValue(k, pr, tt, frame)])), tt);
    };
    const edge = (prop: keyof typeof opposite, tip: string) =>
      this.scrub(
        () => {
          const k = now();
          return k && propValue(k, prop, this.env.time() - k.start, frame);
        },
        (v) => setEdge(prop, v),
        { min: 0, max: 99, step: 1, scale: 100, suffix: "%", tip },
      );
    const setFeather = (v: number) => up({ crop: { left: 0, top: 0, right: 0, bottom: 0, ...now()?.crop, feather: Math.max(0, Math.min(500, v)) } });
    const feather = dragText(
      t("inspector.feather"),
      c.crop?.feather ?? 0,
      { drag: (v) => this.store.transient(setFeather(v)), dragEnd: () => this.store.commit() },
      { min: 0, max: 500, step: 1, suffix: " px", tip: t("inspector.featherDrag") },
    );
    this.syncs.push(() => {
      const k = now();
      if (k) feather.setValue(k.crop?.feather ?? 0);
    });
    const reset =
      c.crop || keyed
        ? iconButton(
            "refresh",
            t("inspector.reset"),
            () => {
              const kf = { ...now()?.keyframes };
              for (const pr of CROP_PROPS) delete kf[pr];
              this.apply(up({ crop: undefined, keyframes: Object.keys(kf).length ? kf : undefined }));
            },
            { cls: "crop-reset" },
          )
        : null;
    const onPreview = this.env.cropOnPreview
      ? h("button", { class: "crop-on-preview", title: t("inspector.cropOnPreviewHint"), onclick: () => this.env.cropOnPreview?.(c.id) }, t("inspector.cropOnPreview"))
      : null;
    const sec = this.section(
      [t("inspector.crop"), t("inspector.cropHint")],
      onPreview,
      this.animated(c, [...CROP_PROPS], this.prow(t("inspector.cropTB"), edge("cropTop", t("inspector.cropTop")), edge("cropBottom", t("inspector.cropBottom")))),
      this.prow(t("inspector.cropLR"), edge("cropLeft", t("inspector.left")), edge("cropRight", t("inspector.right"))),
      feather,
      reset,
    );
    sec.classList.add("crop-sec");
    return sec;
  }

  /**
   * "Remove background": one line — the toggle, then a state mark (its
   * sentence in the tooltip) and, for a photo, the download of its PNG.
   */
  private cutoutSection(c: Clip, photo = false): HTMLElement {
    const on = !!c.cutout;
    const toggle = h("input", { type: "checkbox", checked: on, "data-act": "cutout-toggle" });
    toggle.addEventListener("change", () => this.apply(setClipCutout(this.store.project, c.id, toggle.checked)));
    const line = h("div", { class: "f cutout-line" }, h("label", { class: "f check", "data-tip": t("cutout.hint") }, toggle, h("span", {}, t("cutout.on"))));
    if (on) {
      const status = this.store.snapshot.cutout?.[c.id];
      const st = status?.state ?? "working";
      const pct = Math.round((status?.state === "working" ? status.progress : 0) * 100);
      const text =
        st === "ready" ? t("cutout.ready") : st === "error" ? t("cutout.failed", { message: (status as { error: string }).error }) : photo ? t("cutout.workingPhoto", { pct }) : t("cutout.working", { pct });
      const save = (url: string) => {
        // A photo: its cut-out PNG (same size as the photo, transparent around the person).
        const a = h("a", { class: "ib sm flat", "data-act": "cutout-save", "data-tip": t("cutout.savePng"), "aria-label": t("cutout.savePng"), href: url, download: t("cutout.pngName", { name: this.assetBaseName(c) }) });
        a.append(inlineIcon("download", 16));
        return a;
      };
      line.append(
        ...[
          stateBadge("cutout-state", st, text, st === "working" ? `${pct}%` : undefined),
          photo && status?.state === "ready" ? save(status.url) : null,
          st === "error" ? iconButton("refresh", t("cutout.retry"), () => void fetch(`/api/cutout/${encodeURIComponent(c.id)}/retry`, { method: "POST" }), { cls: "sm flat", data: { act: "cutout-retry" } }) : null,
        ].filter((x): x is HTMLElement => !!x),
      );
    }
    const sec = this.section([t("cutout.title"), t("cutout.tip")], line);
    sec.classList.add("cutout-sec");
    return sec;
  }

  /** The clip's file name without its extension. */
  private assetBaseName(c: Clip): string {
    const a = this.store.project.assets.find((x) => x.id === c.asset);
    return (a?.path.split(/[\\/]/).pop() ?? c.asset).replace(/\.[^.]+$/, "");
  }

  private backdropSection(c: Clip, up: (patch: Partial<Clip>) => Project): HTMLElement {
    const bd = c.backdrop;
    const toggle = h("input", { type: "checkbox", checked: !!bd });
    toggle.addEventListener("change", () => this.apply(up({ backdrop: toggle.checked ? { blur: 0.5 } : undefined })));
    return this.section(
      [t("inspector.backdrop"), t("inspector.backdropHint")],
      h("label", { class: "f check" }, toggle, h("span", {}, t("inspector.backdropOn"))),
      bd ? this.slider(t("inspector.blur"), () => this.clipNow(c.id)()?.backdrop?.blur, (v) => up({ backdrop: { blur: Math.max(0, Math.min(1, v)) } }), { min: 0, max: 100, step: 1, scale: 100, suffix: "%" }) : null,
    );
  }

  private chromaSection(c: Clip, up: (patch: Partial<Clip>) => Project): HTMLElement {
    const key = c.chromaKey;
    const enabled = !!key?.enabled;
    const color = resolveKeyColor(key?.color ?? "green");
    const now = this.clipNow(c.id);
    // The sliders change the key while this panel lives: the rest of it is read when the change is made.
    const set = (patch: Partial<NonNullable<Clip["chromaKey"]>>) => {
      const k = now()?.chromaKey ?? key;
      return up({ chromaKey: { enabled: true, color: k?.color ?? "green", similarity: k?.similarity ?? 0.15, blend: k?.blend ?? 0.08, ...patch } as never });
    };

    const toggle = h("input", { type: "checkbox", checked: enabled });
    toggle.addEventListener("change", () => {
      if (toggle.checked) this.apply(set({ enabled: true }));
      else this.apply(key ? up({ chromaKey: { enabled: false } as never }) : this.store.project);
    });

    // One row: the three usual key colors, a custom color (its hex beside it when chosen) and the eyedropper.
    const presetHexes = Object.values(CHROMA_PRESETS) as string[];
    const custom = enabled && !presetHexes.includes(color);
    const names = { green: t("inspector.pureGreen"), blue: t("inspector.pureBlue"), magenta: t("inspector.magenta") };
    const presetButtons = (Object.entries(CHROMA_PRESETS) as [keyof typeof CHROMA_PRESETS, string][]).map(([name, hex]) =>
      h(
        "button",
        { class: `swatch${enabled && color === hex ? " on" : ""}`, "data-color": name, "aria-label": names[name], title: `${names[name]} (${hex})`, onclick: () => this.apply(set({ color: name })) },
        h("i", { style: { background: hex } }),
      ),
    );
    const picker = h("input", { type: "color", value: color.toLowerCase(), title: t("inspector.anyColor"), "aria-label": t("inspector.anyColor") });
    picker.addEventListener("change", () => this.apply(set({ color: picker.value.toUpperCase() })));
    const customSwatch = h("label", { class: `swatch custom${custom ? " on" : ""}`, title: t("inspector.anyColor") }, picker, h("i", { style: { background: custom ? color : "transparent" } }));
    const hex = h("input", { type: "text", class: "hex", value: color, maxLength: 7, "aria-label": "Hex" });
    hex.addEventListener("change", () => {
      const v = hex.value.trim().toUpperCase();
      if (/^#?[0-9A-F]{6}$/.test(v)) this.apply(set({ color: v.startsWith("#") ? v : `#${v}` }));
    });
    const dropper = iconButton("eyedropper", t("inspector.pickTip"), () => {
      dropper.classList.add("on");
      this.env.pickColor((picked) => this.apply(set({ color: picked })));
    }, { cls: "dropper" });

    return this.section(
      [t("inspector.chroma"), t("inspector.chromaHint")],
      h("label", { class: "f check" }, toggle, h("span", {}, t("inspector.chromaToggle"))),
      enabled
        ? h(
            "div",
            {},
            h("div", { class: "presets" }, ...presetButtons, customSwatch, dropper, custom ? hex : null),
            this.slider(t("inspector.tolerance"), () => now()?.chromaKey?.similarity, (v) => set({ similarity: Math.max(0.01, Math.min(1, v)) }), { min: 1, max: 100, step: 1, scale: 100, suffix: "%" }),
            this.slider(t("inspector.softness"), () => now()?.chromaKey?.blend, (v) => set({ blend: Math.max(0, Math.min(1, v)) }), { min: 0, max: 100, step: 1, scale: 100, suffix: "%" }),
          )
        : null,
    );
  }

  // ------------------------------------------------------------ subtitles

  private subtitlePanel(p: Project, index: number): HTMLElement[] {
    const it = p.subtitles.items[index];
    const item = () => this.store.project.subtitles.items[index];
    const ta = h("textarea", { rows: 2, class: "sub-text", "data-focus": "subtext", spellcheck: true }) as HTMLTextAreaElement;
    ta.value = it.text;
    let base: Project | null = null;
    ta.addEventListener("input", () => {
      base ??= this.store.project;
      this.store.transient(updateSubtitle(base, index, { text: ta.value }));
    });
    ta.addEventListener("change", () => {
      base = null;
      this.store.commit();
    });
    // Enter keeps the text (as in the preview's inline edit); Shift+Enter breaks the line
    // (with an animation, a new phrase starts there); Esc puts the text back.
    ta.addEventListener("keydown", (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        ta.blur();
      } else if (e.key === "Escape" && base) {
        e.preventDefault();
        ta.value = base.subtitles.items[index]?.text ?? "";
        this.store.cancel();
        base = null;
        ta.blur();
      }
    });
    const grow = () => {
      ta.style.height = "auto";
      ta.style.height = `${Math.min(220, ta.scrollHeight + 2)}px`;
    };
    ta.addEventListener("input", grow);
    requestAnimationFrame(grow);
    // Edited elsewhere (on the preview, undo): the box follows, unless the person is typing in it.
    this.syncs.push(() => {
      const text = item()?.text;
      if (text === undefined || document.activeElement === ta || ta.value === text) return;
      ta.value = text;
      grow();
    });
    const own = it.x !== undefined || it.y !== undefined;
    const st = p.subtitles.style;
    const frame = frameSize(p);
    const ownToggle = h("input", { type: "checkbox", checked: own });
    ownToggle.addEventListener("change", () =>
      this.apply(
        ownToggle.checked
          ? updateSubtitle(this.store.project, index, { x: st.x ?? frame.width / 2, y: st.y ?? frame.height * 0.8 })
          : updateSubtitle(this.store.project, index, { x: undefined, y: undefined }),
      ),
    );
    return [
      h("div", { class: "insp-head" }, h("div", { class: "title" }, t("inspector.caption", { n: index + 1 })), h("div", { class: "sub" }, it.clip ? t("inspector.linked") : t("inspector.unlinked"))),
      this.section(
        [t("captionStyle.text"), t("inspector.textHint")],
        ta,
        h(
          "div",
          { class: "tgrid" },
          h("div", { class: "tcell" }, h("label", {}, t("inspector.start")), this.scrub(() => item()?.start, (v) => updateSubtitle(this.store.project, index, { start: Math.max(0, v) }), { step: 1 / p.format.fps, digits: 2, min: 0, suffix: "s" })),
          h("div", { class: "tcell" }, h("label", {}, t("inspector.end")), this.scrub(() => item()?.end, (v) => updateSubtitle(this.store.project, index, { end: v }), { step: 1 / p.format.fps, digits: 2, min: 0, suffix: "s" })),
          h("div", { class: "tcell go" }, iconButton("toStart", t("inspector.goTo"), () => this.env.seek((item() ?? it).start + 0.001), { cls: "sm flat" })),
        ),
        h("label", { class: "f check" }, ownToggle, h("span", {}, t("inspector.ownPosition"))),
        own
          ? this.prow(
              t("inspector.position"),
              this.scrub(() => item() && (item().x ?? frame.width / 2), (v) => updateSubtitle(this.store.project, index, { x: v }), { suffix: "X" }),
              this.scrub(() => item() && (item().y ?? frame.height * 0.8), (v) => updateSubtitle(this.store.project, index, { y: v }), { suffix: "Y", tip: t("inspector.baseline") }),
            )
          : null,
      ),
    ];
  }

  private stylePanel(p: Project): HTMLElement[] {
    const st = p.subtitles.style;
    const frame = frameSize(p);
    const styleNow = () => this.store.project.subtitles.style;
    // Copies only the path that changes (this runs on every step of a drag of these fields).
    const setStyle = (patch: Partial<typeof st>): Project => {
      const now = this.store.project;
      const style = { ...now.subtitles.style } as Record<string, unknown>;
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete style[k];
        else style[k] = v;
      }
      return { ...now, subtitles: { ...now.subtitles, style: style as typeof st } };
    };
    const font = fontInput(st.fontFamily, (v) => this.apply(setStyle({ fontFamily: v })));
    const alignSel = h("select", {}, ...(["left", "center", "right"] as const).map((a) => h("option", { value: a, selected: st.align === a }, { left: t("inspector.left"), center: t("inspector.centerAlign"), right: t("inspector.right") }[a])));
    alignSel.addEventListener("change", () => this.apply(setStyle({ align: alignSel.value as typeof st.align })));
    const change = (patch: Partial<typeof st>) => this.apply(setStyle(patch));

    // The animation is chosen here too (not only in the transcription screen); the
    // project's custom one (✦, made by the assistant) and "+ ask the AI" are in the menu.
    const custom = isCustomCaption(st);
    const ASK = "__ask";
    const animSel = h(
      "select",
      { class: "insp-anim", "data-tip": captionAnimationChoices(st).find((a) => a.id === st.animation)?.hint ?? "" },
      ...captionAnimationChoices(st).map((a) => h("option", { value: a.id, selected: st.animation === a.id }, a.label)),
      h("option", { value: ASK }, `＋ ${t("captionCustom.askNew")}…`),
    );
    animSel.addEventListener("change", () => {
      if (animSel.value === ASK) {
        animSel.value = st.animation;
        askNewCaptionAnimation();
        return;
      }
      change({ animation: animSel.value as typeof st.animation });
    });
    const params = captionParamControls(st, change);
    const styleSection = this.section(
      [t("inspector.captionStyle"), t("inspector.captionStyleHint")],
      captionLookChips(st, frame, change),
      h("div", { class: "f" }, h("span", {}, t("captionStyle.animation")), custom ? h("span", { class: "cs-custom-row" }, animSel, customStateMark(), askCaptionAdjustButton(st)) : animSel),
      ...params,
      ...(st.animation !== "none" && !custom
        ? captionLineControls(st, change, () =>
            this.scrub(() => styleNow().wordsPerGroup, (n) => setStyle({ wordsPerGroup: Math.min(12, Math.max(1, Math.round(n))) }), { min: 1, max: 12, perPx: 0.1, tip: t("captionStyle.wordsPerLine") }),
          )
        : []),
    );
    // ☆ save as my default / ↺ apply it: small icons on the section's title.
    styleSection.querySelector("h3")?.append(captionDefaultButtons(st, frame, change, (m) => this.env.message?.(m)));

    // Made by the assistant: only font, size and text color (with its declared colors above); the rest is asked for.
    const textSection = custom
      ? this.section(
          t("captionStyle.text"),
          h("label", { class: "f" }, h("span", {}, t("captionStyle.font")), font),
          h("div", { "data-prop": "caption-size" }, this.prow(t("captionStyle.size"), this.scrub(() => styleNow().fontSize, (v) => setStyle({ fontSize: Math.max(8, Math.round(v)) }), { min: 8, max: 600, suffix: "px", tip: t("captionStyle.sizeTip") }))),
          this.color(t("captionStyle.color"), st.color, (v) => setStyle({ color: v })),
        )
      : null;
    return [
      styleSection,
      textSection ??
      this.section(
        t("captionStyle.text"),
        h("label", { class: "f" }, h("span", {}, t("captionStyle.font")), font),
        h(
          "div",
          { "data-prop": "caption-size" },
          this.prow(
            t("captionStyle.size"),
            this.scrub(() => styleNow().fontSize, (v) => setStyle({ fontSize: Math.max(8, Math.round(v)) }), { min: 8, max: 600, suffix: "px", tip: t("captionStyle.sizeTip") }),
            this.scrub(() => styleNow().letterSpacing ?? -0.5, (v) => setStyle({ letterSpacing: Math.round(v * 10) / 10 }), { min: -20, max: 100, step: 0.5, digits: 1, suffix: "AV", tip: t("captionStyle.letterSpacingTip") }),
          ),
        ),
        h("div", { class: "f", "data-prop": "caption-toggles" }, h("span", {}, t("captionStyle.textStyle")), captionTextToggles(st, change)),
        this.color(t("captionStyle.color"), st.color, (v) => setStyle({ color: v })),
        this.withExtra(this.color(t("inspector.outline"), st.outlineColor, (v) => setStyle({ outlineColor: v })), outlineScrub(st, change)),
        h("div", { class: "f", "data-prop": "caption-box" }, h("span", { "data-tip": t("captionStyle.boxTip") }, t("captionStyle.box")), captionBoxControls(st, change)),
        h("div", { class: "f" }, h("span", {}, t("inspector.align")), alignSel),
      ),
      // Where the whole caption sits: X is its center (or edge, by the alignment), Y its baseline.
      this.section(
        [t("inspector.captionPlace"), t("inspector.captionPlaceHint")],
        h(
          "div",
          { "data-prop": "caption-position" },
          this.prow(
            t("inspector.position"),
            this.scrub(() => styleNow().x ?? frame.width / 2, (v) => setStyle({ x: Math.round(v) }), { suffix: "X" }),
            this.scrub(() => styleNow().y ?? Math.round(frame.height * 0.8), (v) => setStyle({ y: Math.round(v) }), { suffix: "Y", tip: t("inspector.baseline") }),
          ),
        ),
        h(
          "div",
          { "data-prop": "caption-width" },
          this.prow(t("inspector.maxWidth"), this.scrub(() => styleNow().maxWidth ?? Math.round(frame.width * 0.85), (v) => setStyle({ maxWidth: Math.max(50, Math.round(v)) }), { suffix: "px", min: 50 })),
        ),
      ),
    ];
  }

  /** A row with one more control at its end (a div: inside a label, a click on it would open the color well). */
  private withExtra(row: HTMLElement, extra: HTMLElement): HTMLElement {
    return h("div", { class: row.className }, ...row.childNodes, extra);
  }

  private subtitleList(p: Project): HTMLElement[] {
    const file = h("input", { type: "file", accept: ".srt,text/plain", style: { display: "none" } });
    file.addEventListener("change", async () => {
      const f = file.files?.[0];
      if (!f) return;
      try {
        const items = parseSrt(await f.text());
        if (!items.length) throw new Error(t("inspector.srtEmpty"));
        if (p.subtitles.items.length && !confirm(t("inspector.srtReplace", { current: p.subtitles.items.length, incoming: items.length }))) return;
        const now = this.store.project;
        this.apply({ ...now, subtitles: { ...now.subtitles, items, source: f.name } });
      } catch (e) {
        alert(t("inspector.srtError", { message: (e as Error).message }));
      }
    });
    const exportSrt = () => {
      const blob = new Blob([toSrt(p.subtitles.items)], { type: "text/plain" });
      const a = h("a", { href: URL.createObjectURL(blob), download: `${p.name ?? folderName("subtitles")}.srt` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    const list = h(
      "ol",
      { class: "sublist" },
      ...p.subtitles.items.map((it, i) =>
        h(
          "li",
          {
            onclick: () => {
              this.env.seek(it.start + 0.001);
              this.store.select({ kind: "subtitle", index: i });
            },
          },
          h("b", {}, `${fmtSec(it.start)}s`),
          ` ${it.text.replace(/\n/g, " / ")}`,
        ),
      ),
    );
    return [
      this.section(
        t("inspector.captionsCount", { count: p.subtitles.items.length }),
        h(
          "div",
          { class: "row" },
          h("button", { class: "btn sm", onclick: () => file.click() }, t("inspector.importSrt")),
          h("button", { class: "btn sm", onclick: exportSrt, disabled: !p.subtitles.items.length }, t("inspector.exportSrt")),
          file,
        ),
        list,
      ),
    ];
  }
}
