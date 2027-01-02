/**
 * Inspector: properties of the current selection.
 *  - nothing selected → project (format, fps, background)
 *  - a clip          → time, position/size, chroma key, audio
 *  - a subtitle      → its text, times and position + shared subtitle style
 *  - "Legendas" head → style, SRT import/export, list of items
 *
 * Sliders update live (transient) and become one undo step on release.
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
  deleteClip, keyframeTimes, lengthOf, propValue, setAnimated, setClipVariable, setKeyframeEase, setPropAt, setTransition, toggleKeyframe, trimEnd, updateClip, updateSubtitle, setAudioFade, setClipVoice, setClipCutout, setClipDuck, lockDuck, unlockDuck, setClipSpeed,

} from "../../../src/core/edit.js";
import { parseSrt, toSrt } from "../../../src/core/srt.js";
import { coerceValue, type VariableDecl, type VariableValue } from "../../../src/core/hf-variables.js";
import { CHROMA_PRESETS, CROP_PROPS, clipSpeed, frameSize, isAnimationAsset, MAX_SPEED, MIN_SPEED, speedApplies, resolveKeyColor, type Aspect, type KeyProp as Animatable, type Clip, type Ease, type Project } from "../../../src/schema/project.js";
import { canHaveBackdrop } from "../../../src/core/layout.js";
import { applyReframe, PERSON_COLOURS, reframeSettings, reframeWho, reviewTrack, type ReframeFraming, type ReframeSettings, type ReframeTarget, type ReframeTrack } from "../../../src/core/reframe.js";
import { canReframeClip, openReframeDialog } from "./reframe-dialog.js";
import { fetchReframeTrack, loadedTracks, loadReframeTrack } from "./reframe-tracks.js";
import { flipped } from "./flip.js";
import { canReverse, reversed } from "./reverse.js";
import type { EditorStore } from "../state/store.js";
import { api } from "../api.js";
import { fmtSec, h } from "./dom.js";
import { iconButton, info, inlineIcon } from "./icons.js";
import { fontInput } from "../system-fonts.js";
import { fmtSpeed } from "./timeline.js";
import { fmtNumber, t, tn } from "../../../src/i18n/index.js";
import { duckKeyframes, duckPlan, duckSettings, type ClipDuck } from "../../../src/core/ducking.js";
import { applyLevel, gainLabel, LEVEL_TARGET, levelApplies, removeLevel, type LoudnessMeasure } from "../../../src/core/loudness.js";
import type { ResolvedTimeline } from "../../../src/core/timeline.js";
import { COLOR_CONTROLS, COLOR_LOOKS, colorApplies, colorSignature, copyColorToFile, hasColorKeys, setClipColor, type ColorSettings } from "../../../src/core/color-grade.js";

/** A clip's colour keyframes alone (what "reset motion" leaves): undefined when it has none. */
function colorKeysOf(c: Clip): Clip["keyframes"] {
  const kept = Object.fromEntries(COLOR_CONTROLS.flatMap((k) => (c.keyframes?.[k]?.length ? [[k, c.keyframes[k]]] : [])));
  return Object.keys(kept).length ? kept : undefined;
}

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
  /** Opens the auto reframe dialog for a clip (the "Follow person" tile). Without it the tile is not shown. */
  reframe?(clipId: string): void;
  /** A short note to the person (e.g. "saved as your default style"). */
  message?(text: string): void;
  /** The preview's resolved timeline (automatic ducking reads it). */
  timelineNow?(): ResolvedTimeline | null;
  /** Colour: show this clip without its colour while the person holds "see the original" (null: back). */
  plainColor?(clipId: string | null): void;
  /** Colour: the state of a clip's LUT file in the preview (asked for on first use). */
  lutState?(lut: string): { state: "loading" | "ready" | "error"; error?: string };
  /** "Open in Text" on a caption (E4): Text mode on the editor's Captions tab with that caption selected. Without it the button is not shown. */
  openInText?(captionIndex: number): void;
}

export interface ScrubOptions {
  step?: number;
  min?: number;
  max?: number;
  /** Shown value = value × scale (e.g. 100 for percent). */
  scale?: number;
  digits?: number;
  suffix?: string;
  tip?: string;
  perPx?: number;
}

/**
 * A number changed like in Premiere: drag it sideways (Shift = 10×, Alt = fine),
 * click to type, ↑/↓ to step. `drag` runs live while dragging and `dragEnd` on
 * release; typing and the arrows call `set`. Values given to the handlers are
 * unscaled. Also used by the sequence inspector (ui/sequence.ts).
 */
export function scrubInput(value: number, on: { drag(v: number): void; dragEnd(): void; set(v: number): void }, o: ScrubOptions = {}): HTMLElement {
  const k = o.scale ?? 1;
  const digits = o.digits ?? 0;
  const step = o.step ?? 1;
  const clamp = (v: number) => Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, v));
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
  return h("span", { class: "sc" }, input, o.suffix ? h("em", {}, o.suffix) : null);
}

/**
 * A value changed by dragging its text sideways (the label and the number
 * together, like a slider without the track): Shift = 10×, Alt = fine.
 * `drag` runs live, `dragEnd` on release. Values are unscaled, as in scrubInput.
 */
export function dragText(label: string, value: number, on: { drag(v: number): void; dragEnd(): void }, o: ScrubOptions = {}): HTMLElement {
  const k = o.scale ?? 1;
  const digits = o.digits ?? 0;
  const clamp = (v: number) => Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, v));
  const fmt = (v: number) => fmtNumber(Math.round(v * 10 ** digits) / 10 ** digits, { maximumFractionDigits: digits, useGrouping: false });
  const val = h("b", {}, `${fmt(value * k)}${o.suffix ?? ""}`);
  const el = h("div", { class: "f drag-text", "data-tip": o.tip ?? "" }, h("span", {}, label), val, h("i", { class: "dt-arrows" }, "↔"));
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

export function section(title: string | [string, string], ...children: (HTMLElement | null)[]): HTMLElement {
  const head = typeof title === "string" ? h("h3", {}, title) : h("h3", {}, title[0], info(title[1]));
  return h("section", {}, head, ...children);
}


/** Analyses (`/reframe/<name>.json`) fetched by the auto reframe section; a name never changes content. */
/** The chosen person is found in the cached track (worked out once per track and target). */
const foundCache = new WeakMap<ReframeTrack, Map<string, boolean>>();
function targetFoundIn(track: ReframeTrack, target: ReframeTarget): boolean {
  let m = foundCache.get(track);
  if (!m) foundCache.set(track, (m = new Map()));
  const key = JSON.stringify(target);
  let v = m.get(key);
  if (v === undefined) m.set(key, (v = reviewTrack(track, track.range, target).targetFound !== false));
  return v;
}

async function reframeCall(method: string, url: string, body?: unknown): Promise<unknown> {
  const r = await fetch(url, { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

type ClipTab = "image" | "effects" | "audio";
type FoldKey = "vars" | "reframe" | "motion" | "crop";

export class Inspector {
  private root = h("div", { class: "insp" });
  private lastKey = "";
  private transcribed = new Set<string>();
  /** The clip panel's tab; remembered from one clip to the next. */
  private clipTab: ClipTab = "image";
  /** Foldable sections of the Image tab. `crop` undefined = open only when the clip has a crop. */
  private open: { vars: boolean; reframe: boolean; motion: boolean; crop: boolean | undefined } = { vars: true, reframe: true, motion: true, crop: undefined };
  /** The speed presets row under the time values. */
  private speedOpen = false;
  private textFocus: string | null = null;

  /** A range input of the panel is held down (its live edits must not redraw the panel). */
  private rangeHeld = false;

  constructor(host: HTMLElement, private readonly store: EditorStore, private readonly env: InspectorEnv) {
    host.appendChild(this.root);
    this.root.addEventListener("pointerdown", (e) => {
      if (!(e.target as HTMLElement).matches?.("input[type=range]")) return;
      this.rangeHeld = true;
      const up = () => {
        window.removeEventListener("pointerup", up, true);
        window.removeEventListener("pointercancel", up, true);
        this.rangeHeld = false;
        // The value's "change" fires before this: draw what it left.
        queueMicrotask(() => this.render());
      };
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", up, true);
    });
  }

  /** The files with a transcript (their clips are speech: no "lower under speech" switch to offer). */
  setTranscribed(ids: Iterable<string>): void {
    const next = new Set(ids);
    const same = next.size === this.transcribed.size && [...next].every((id) => this.transcribed.has(id));
    this.transcribed = next;
    if (!same && this.store.project) this.render();
  }

  /** Re-renders unless the user is interacting with the inspector itself. */
  render(force = false): void {
    const key = JSON.stringify(this.store.selection);
    // Only a field being edited holds the panel; a focused button must not keep stale closures.
    const a = document.activeElement;
    // Checkboxes, color wells and sliders commit at once: only a text field being typed in holds the panel.
    const focusedInside =
      !!a && this.root.contains(a) && a.matches("input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=range]), textarea");
    if (!force && focusedInside && key === this.lastKey) return;
    // A slider being dragged would be replaced under the pointer (and the drag lost): redraw on release.
    if (!force && this.rangeHeld && key === this.lastKey) return;
    const changed = key !== this.lastKey;
    this.lastKey = key;
    if (changed) {
      // A transition was selected (timeline, or "+ Dissolve"): its controls are in Effects.
      if (this.store.selection?.kind === "transition") this.clipTab = "effects";
      this.open.crop = undefined;
    }
    const sel = this.store.selection;
    const p = this.store.project;
    let body: HTMLElement[];
    const clipId = sel?.kind === "clip" ? sel.id : sel?.kind === "transition" ? sel.clipId : undefined;
    this.timeKey = "";
    if (clipId && p.clips.some((c) => c.id === clipId)) body = this.clipPanel(p, p.clips.find((c) => c.id === clipId)!);
    else if (sel?.kind === "subtitle" && p.subtitles.items[sel.index]) body = [...this.subtitlePanel(p, sel.index), ...this.stylePanel(p)];
    else if (sel?.kind === "subtitles") body = [...this.stylePanel(p), ...this.subtitleList(p)];
    else body = this.projectPanel(p);
    this.root.replaceChildren(...body);
    if (this.textFocus) {
      this.root.querySelector<HTMLTextAreaElement>(`[data-focus="${this.textFocus}"]`)?.focus();
      this.textFocus = null;
    }
  }

  private timeKey = "";
  /**
   * The playhead moved: the values of animated properties (and the ◆ state)
   * depend on it, so refresh when the selected clip has keyframes.
   */
  onTime(): void {
    const sel = this.store.selection;
    if (sel?.kind !== "clip") return;
    const c = this.store.project.clips.find((c) => c.id === sel.id);
    if (!c?.keyframes || !Object.values(c.keyframes).some((k) => k?.length)) return;
    const key = String(Math.round(this.env.time() * this.store.project.format.fps));
    if (key === this.timeKey) return;
    this.redrawKeepingFocus();
    this.timeKey = key;
  }

  /** Draws the panel again with the focus on the same field (e.g. after Enter in "X", then scrubbing). */
  private redrawKeepingFocus(): void {
    const a = document.activeElement as HTMLElement | null;
    const prop = a && this.root.contains(a) ? a.closest<HTMLElement>("[data-prop]")?.dataset.prop : undefined;
    const field = a ? a.tagName.toLowerCase() + (a instanceof HTMLInputElement ? `[type="${a.type}"]` : "") : "";
    this.render(true);
    if (prop && field) this.root.querySelector<HTMLElement>(`[data-prop="${prop}"] ${field}`)?.focus();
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

  /** Slider + number box; live preview while dragging, one undo step on release. */
  private slider(label: string, value: number, set: (v: number) => Project, o: { min: number; max: number; step: number; scale?: number; suffix?: string }): HTMLElement {
    const k = o.scale ?? 1;
    const range = h("input", { type: "range", min: String(o.min), max: String(o.max), step: String(o.step), value: String(value * k) });
    const box = h("input", { type: "number", min: String(o.min), max: String(o.max), step: String(o.step), value: String(Math.round(value * k * 100) / 100) });
    let base: Project | null = null;
    range.addEventListener("input", () => {
      base ??= this.store.project;
      box.value = range.value;
      this.store.transient(set(Number(range.value) / k));
    });
    range.addEventListener("change", () => {
      base = null;
      this.store.commit();
    });
    box.addEventListener("change", () => {
      const v = Number(box.value);
      if (Number.isFinite(v)) this.apply(set(v / k));
    });
    return h("label", { class: "f slider" }, h("span", {}, label), range, box, o.suffix ? h("em", {}, o.suffix) : null);
  }

  /**
   * A value you change like in Premiere: drag it sideways (Shift = 10×, Alt = fine),
   * click to type, ↑/↓ to step. Live while dragging, one undo step on release.
   */
  private scrub(value: number, set: (v: number) => Project, o: ScrubOptions = {}): HTMLElement {
    return scrubInput(
      value,
      {
        drag: (v) => this.store.transient(set(v)),
        dragEnd: () => this.store.commit(),
        set: (v) => this.apply(set(v)),
      },
      o,
    );
  }

  /** A property row: label, values, then (for animatable ones) the keyframe buttons. */
  private prow(label: string, ...vals: (HTMLElement | null)[]): HTMLElement {
    return prow(label, ...vals);
  }

  /** A section; a title given as [title, tip] gets a small ⓘ whose tooltip explains it. */
  private section(title: string | [string, string], ...children: (HTMLElement | null)[]): HTMLElement {
    return section(title, ...children);
  }

  /** An on/off switch: a real checkbox (tests check/uncheck it) drawn as a switch by CSS. */
  private switchInput(on: boolean, act: string, label: string, change: (on: boolean) => void): HTMLElement {
    const input = h("input", { type: "checkbox", checked: on, "data-act": act, "aria-label": label });
    input.addEventListener("change", () => change(input.checked));
    return h("label", { class: "sw" }, input, h("i", {}));
  }

  /**
   * One effect as a line: icon, name (its explanation is the tooltip), state marks, switch.
   * `body` (the effect's controls) shows under it only while it is on.
   */
  private fxRow(
    o: { cls: string; icon: string; label: string; tip: string; on: boolean; act: string; change(on: boolean): void; marks?: (HTMLElement | null)[] },
    ...body: (HTMLElement | null)[]
  ): HTMLElement {
    const head = h(
      "div",
      { class: "fx-head" },
      inlineIcon(o.icon, 16),
      h("span", { class: "fx-label", "data-tip": o.tip }, o.label),
      ...(o.marks ?? []),
      this.switchInput(o.on, o.act, o.label, o.change),
    );
    const shown = body.filter(Boolean);
    return h("div", { class: `fx ${o.cls}${o.on ? " on" : ""}` }, head, o.on && shown.length ? h("div", { class: "fx-body" }, ...shown) : null);
  }

  /**
   * A foldable section. The title is the h3's FIRST child (tests read it); its tooltip replaces the ⓘ.
   * `marks` (a state badge, a reset button, a short summary) sit between the title and the chevron.
   */
  private fold(key: FoldKey, title: [string, string], open: boolean, marks: (HTMLElement | null)[], ...children: (HTMLElement | null)[]): HTMLElement {
    const toggle = () => {
      this.open[key] = !open;
      this.render(true);
    };
    const chev = iconButton(open ? "up" : "down", t("inspector.fold"), toggle, { cls: "sm flat fold-btn" });
    chev.setAttribute("aria-expanded", String(open));
    const head = h("h3", { class: "fold-head" }, h("span", { class: "fold-title", "data-tip": title[1], onclick: toggle }, title[0]), ...marks, chev);
    const sec = h("section", { class: `fold${open ? " open" : ""}` }, head, ...(open ? children : []));
    sec.dataset.fold = key;
    return sec;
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
    nameInput.addEventListener("change", () => this.apply({ ...structuredClone(p), name: nameInput.value || undefined }));
    return [
      this.section(
        [t("inspector.project"), t("inspector.projectHint")],
        h("label", { class: "f" }, h("span", {}, t("inspector.name")), nameInput),
        h("div", { class: "f" }, h("span", {}, t("inspector.format")), h("div", { class: "seg wrap" }, aspectBtn("9:16"), aspectBtn("4:5"), aspectBtn("1:1"), aspectBtn("16:9"), customBtn)),
        sizeRow,
        this.num(t("inspector.fps"), p.format.fps, (v) => ({ ...structuredClone(p), format: { ...p.format, fps: Math.max(1, Math.min(120, v)) } }), { step: 1, min: 1, max: 120 }),
        this.color(t("inspector.background"), p.format.background, (v) => ({ ...structuredClone(p), format: { ...p.format, background: v } })),
      ),
    ];
  }

  // ------------------------------------------------------------ clip

  private clipPanel(p: Project, c: Clip): HTMLElement[] {
    const media = this.store.media[c.asset];
    const asset = p.assets.find((a) => a.id === c.asset);
    const isImage = (media?.kind ?? asset?.type) === "image";
    const isAudio = (media?.kind ?? asset?.type) === "audio";
    const len = (() => {
      try {
        return lengthOf(c, this.store.media, p.assets);
      } catch {
        return 0;
      }
    })();
    const up = (patch: Partial<Clip>) => updateClip(this.store.project, c.id, patch);
    const tt = c.transform;
    const frame = frameSize(p);

    // Header: the name is edited in place, the delete icon beside it; type and size underneath.
    const nameInput = h("input", { type: "text", class: "insp-name", value: c.name ?? "", placeholder: asset?.name ?? c.asset, "data-tip": t("inspector.clipName") });
    nameInput.addEventListener("change", () => this.apply(up({ name: nameInput.value || undefined })));
    nameInput.addEventListener("keydown", (e: KeyboardEvent) => e.key === "Enter" && nameInput.blur());
    const del = iconButton("trash", t("inspector.deleteClip"), () => this.apply(deleteClip(this.store.project, c.id)), { cls: "sm flat danger", data: { act: "delete-clip" } });
    const header = h(
      "div",
      { class: "insp-head" },
      h("div", { class: "insp-head-row" }, nameInput, del),
      h("div", { class: "sub" }, `${isImage ? t("inspector.kindImage") : isAudio ? t("inspector.kindAudio") : isAnimationAsset(asset) ? t("inspector.kindAnimation") : t("inspector.kindVideo")}${media?.width ? ` · ${media.width}×${media.height}` : ""} · ${c.id}`),
    );

    // Speed (video and audio clips): a 4th time value (0.1× to 10×); its presets fold out under the grid.
    // The clip keeps the same piece of the file, so it gets longer (slow motion) or shorter on the
    // timeline, and what follows on its track moves along.
    let speedCell: HTMLElement | null = null;
    let speedPresets: HTMLElement | null = null;
    if (speedApplies(asset?.type)) {
      const sp = clipSpeed(c);
      const setSp = (v: number) => setClipSpeed(this.store.project, this.store.media, c.id, v);
      const more = iconButton(this.speedOpen ? "up" : "down", t("inspector.speedPresets"), () => ((this.speedOpen = !this.speedOpen), this.render(true)), { cls: "sm flat", data: { act: "speed-more" } });
      more.setAttribute("aria-expanded", String(this.speedOpen));
      const quiet = sp < 0.25 || sp > 4;
      // Reverse (video files): a toggle beside the speed; the reversed preview copy's state as a small mark.
      let reverseBtn: HTMLElement | null = null;
      let reverseMark: HTMLElement | null = null;
      if (canReverse(this.store, c.id)) {
        reverseBtn = iconButton("reverse", t("inspector.reverse"), () => this.apply(reversed(this.store, c.id)), { cls: `sm${c.reverse ? " on" : ""}`, data: { act: "reverse" } });
        reverseBtn.setAttribute("aria-pressed", String(!!c.reverse));
        const rs = c.reverse ? this.store.snapshot.reversed?.[c.id] : undefined;
        // (a clip widened past its copy: the wider one on its way counts the same)
        const pct = rs?.state === "working" ? rs.progress : rs?.state === "ready" ? rs.more : undefined;
        if (pct !== undefined) reverseMark = stateBadge("reverse-state", "working", t("inspector.reverseWorking", { pct: Math.round(pct * 100) }), `${Math.round(pct * 100)}%`);
        else if (rs?.state === "error") reverseMark = stateBadge("reverse-state", "error", t("inspector.reverseFailed", { message: rs.error }));
      }
      speedCell = h(
        "div",
        { class: "tcell speed-cell" },
        h("label", { "data-tip": t("inspector.speedHint") }, t("inspector.speed")),
        h(
          "div",
          { class: "speed-val" },
          this.scrub(sp, (v) => setSp(Math.min(MAX_SPEED, Math.max(MIN_SPEED, v))), { step: 0.05, min: MIN_SPEED, max: MAX_SPEED, digits: 2, suffix: "×", tip: t("inspector.speedTip") }),
          quiet ? h("span", { class: "state-badge error", "data-speed-hint": "", "data-tip": t("inspector.speedQuiet"), "aria-label": t("inspector.speedQuiet") }, inlineIcon("mute", 13)) : null,
          reverseBtn,
          reverseMark,
          more,
        ),
      );
      if (this.speedOpen)
        speedPresets = h(
          "div",
          { class: "seg wrap speed-presets" },
          ...[0.25, 0.5, 1, 2, 4].map((v) => h("button", { class: Math.abs(sp - v) < 1e-6 ? "on" : "", "data-speed": String(v), onclick: () => this.apply(setSp(v)) }, fmtSpeed(v))),
        );
    }

    // Time: three values side by side (plus the speed).
    const tcell = (label: string, el: HTMLElement) => h("div", { class: "tcell" }, h("label", {}, label), el);
    const timeSec = h(
      "section",
      { class: "tgrid" },
      tcell(t("inspector.start"), this.scrub(c.start, (v) => up({ start: Math.max(0, v) }), { step: 1 / p.format.fps, min: 0, digits: 2, suffix: "s", tip: t("inspector.startTip") })),
      isImage ? null : tcell(t("inspector.in"), this.scrub(c.in, (v) => up({ in: Math.max(0, v) }), { step: 1 / p.format.fps, min: 0, digits: 2, suffix: "s", tip: t("inspector.inTip") })),
      tcell(t("inspector.duration"), this.scrub(len, (v) => trimEnd(this.store.project, this.store.media, c.id, c.start + Math.max(0.04, v)), { step: 1 / p.format.fps, min: 0.04, digits: 2, suffix: "s" })),
      speedCell,
      speedPresets,
    );

    const fitSel = h(
      "select",
      { class: "mini", "data-tip": t("inspector.fitTip") },
      ...(["contain", "cover", "fill", "none"] as const).map((f) =>
        h("option", { value: f, selected: tt.fit === f }, { contain: t("inspector.fitContain"), cover: t("inspector.fitCover"), fill: "Esticar", none: t("inspector.fitNone") }[f]),
      ),
    );
    fitSel.addEventListener("change", () => this.apply(up({ transform: { fit: fitSel.value as Clip["transform"]["fit"] } as never })));

    const quick = (icon: string, tip: string, tr: Partial<Clip["transform"]>, reset = false) =>
      iconButton(icon, tip, () => this.apply(updateClip(up({ transform: tr as never }), c.id, reset ? { keyframes: colorKeysOf(c) } : {})), { cls: "sm flat" });

    // Animatable properties show their value at the playhead; with the stopwatch on, edits add keyframes.
    const local = this.env.time() - c.start;
    const val = (prop: Animatable) => propValue(c, prop, local, frame);
    // The playhead may have moved since this panel was drawn: use its time when the edit happens.
    const setAt = (prop: Animatable) => (v: number) => setPropAt(this.store.project, c.id, prop, this.env.time() - c.start, v);

    const kind = media?.kind ?? (asset?.type === "image" ? "image" : asset?.type === "audio" ? "audio" : "video");
    const isAnim = !!asset && isAnimationAsset(asset);

    // ----- Image tab: quick tiles, then foldable sections.
    const tile = (id: string, icon: string, label: string, tip: string, run: () => void, cls = "") => {
      const b = h("button", { type: "button", class: cls, "data-tip": tip, onclick: run }, inlineIcon(icon, 18), h("span", {}, label));
      b.dataset.quick = id;
      return b;
    };
    const canFollow = !!this.env.reframe && canReframeClip(p, this.store.media, c);
    const following = !!c.reframe || !!this.store.snapshot.reframe?.[c.id];
    const quickRow = isAudio
      ? null
      : h(
          "div",
          { class: "quick" },
          tile("center", "dot", t("inspector.quickCenter"), t("inspector.center"), () => this.apply(up({ transform: { x: undefined, y: undefined } as never }))),
          tile("fill", "fit", t("inspector.quickFill"), t("inspector.fillScreen"), () => this.apply(up({ transform: { fit: "cover", scale: 1, x: undefined, y: undefined, rotation: 0 } as never }))),
          this.env.cropOnPreview
            ? tile(
                "crop",
                "crop",
                t("inspector.quickCrop"),
                t("inspector.cropOnPreviewHint"),
                () => {
                  this.open.crop = true;
                  this.env.cropOnPreview?.(c.id);
                  this.render(true);
                },
                "crop-on-preview",
              )
            : null,
          canFollow
            ? tile(
                "follow",
                "person",
                t("inspector.quickFollow"),
                t("reframe.tip"),
                () => {
                  if (following) {
                    this.open.reframe = true;
                    this.render(true);
                  } else this.env.reframe?.(c.id);
                },
                following ? "on" : "",
              )
            : null,
        );

    const varsSec = isAnim ? this.variablesSection(c, media?.hyperframes?.variables ?? []) : null;
    const reframeSec = this.reframeSection(c);

    const resetMotion = quick("refresh", t("inspector.reset"), { fit: isImage ? "none" : "contain", scale: 1, x: undefined, y: undefined, rotation: 0, opacity: 1, flipH: undefined, flipV: undefined }, true);
    // Flip: two toggles; the name and the shortcut are in their tooltips.
    const flipBtn = (axis: "h" | "v") => {
      const on = !!(axis === "h" ? tt.flipH : tt.flipV);
      const b = iconButton(axis === "h" ? "flipH" : "flipV", axis === "h" ? t("inspector.flipH") : t("inspector.flipV"), () => this.apply(flipped(this.store, c.id, axis)), {
        cls: `sm${on ? " on" : ""}`,
        key: axis === "h" ? "Shift+H" : "Shift+V",
        data: { act: axis === "h" ? "flip-h" : "flip-v" },
      });
      b.setAttribute("aria-pressed", String(on));
      return b;
    };
    const flipRow = this.prow(t("inspector.flip"), flipBtn("h"), flipBtn("v"));
    flipRow.classList.add("flip-row");
    const motionSec = isAudio
      ? null
      : this.fold(
          "motion",
          [t("inspector.motion"), t("inspector.motionHint")],
          this.open.motion,
          [resetMotion],
          this.animated(c, ["x", "y"], local, this.prow(t("inspector.position"), this.scrub(val("x"), setAt("x"), { suffix: "X", tip: t("inspector.xTip") }), this.scrub(val("y"), setAt("y"), { suffix: "Y", tip: t("inspector.yTip") }))),
          this.animated(c, "scale", local, this.prow(t("inspector.zoom"), this.scrub(val("scale"), (v) => setAt("scale")(v), { scale: 100, min: 1, max: 1000, suffix: "%" }))),
          this.animated(c, "rotation", local, this.prow(t("inspector.rotation"), this.scrub(val("rotation"), setAt("rotation"), { min: -3600, max: 3600, suffix: "°" }))),
          this.animated(c, "opacity", local, this.prow(t("inspector.opacity"), this.scrub(val("opacity"), setAt("opacity"), { scale: 100, min: 0, max: 100, suffix: "%" }))),
          flipRow,
          this.easeRow(c, local),
          h("div", { class: "f prow" }, h("span", {}, t("inspector.fit")), h("div", { class: "vals" }, fitSel)),
        );

    const cropSec = isAudio ? null : this.cropSection(c, up);

    // ----- Effects tab: transitions as two cards, then one switch line per effect.
    const transitionSec = isAudio ? null : this.transitionSection(c, len);
    const cutoutSec = (kind === "video" || kind === "image") && !media?.alpha && !isAnim ? this.cutoutSection(c, kind === "image") : null;
    const backdropSec = canHaveBackdrop(kind, media?.alpha ?? (asset ? isAnimationAsset(asset) : false)) ? this.backdropSection(c, up) : null;
    const chromaSec = isAudio ? null : this.chromaSection(c, up);
    const colorSec = colorApplies(p, c) ? this.colorSection(c) : null;
    const fxItems = [colorSec, cutoutSec, backdropSec, chromaSec].filter((x): x is HTMLElement => !!x);
    const fxList = fxItems.length ? h("section", { class: "fx-list" }, ...fxItems) : null;

    // ----- Audio tab: volume and fade, then ducking and "Improve voice" as switch lines.
    let audioSec: HTMLElement | null = null;
    if (!(isImage || (media && !media.hasAudio))) {
      const volScrub = this.scrub(val("volume"), setAt("volume"), { scale: 100, min: 0, max: 400, suffix: "%" });
      const volRange = h("input", { type: "range", class: "vol-range", min: "0", max: "200", step: "1", value: String(Math.min(200, Math.round(val("volume") * 100))), "aria-label": t("inspector.volume") });
      volRange.addEventListener("input", () => {
        volScrub.querySelector("input")!.value = volRange.value;
        this.store.transient(setAt("volume")(Number(volRange.value) / 100));
      });
      volRange.addEventListener("change", () => this.store.commit());
      const volumeRow = this.animated(
        c,
        "volume",
        local,
        this.prow(
          t("inspector.volume"),
          volRange,
          volScrub,
          iconButton(c.audio.muted ? "mute" : "volume", c.audio.muted ? t("timeline.unmute") : t("timeline.mute"), () => this.apply(up({ audio: { muted: !c.audio.muted } as never })), {
            cls: `sm flat${c.audio.muted ? " on" : ""}`,
          }),
        ),
      );
      const fadeRow = this.prow(
        t("inspector.fade"),
        this.scrub(c.audio.fadeIn ?? 0, (v) => setAudioFade(this.store.project, this.store.media, c.id, "in", v), { step: 0.05, digits: 2, min: 0, suffix: "s ↗", tip: t("inspector.fadeIn") }),
        this.scrub(c.audio.fadeOut ?? 0, (v) => setAudioFade(this.store.project, this.store.media, c.id, "out", v), { step: 0.05, digits: 2, min: 0, suffix: "s ↘", tip: t("inspector.fadeOut") }),
      );
      audioSec = h("div", {}, h("section", { class: "audio-sec" }, volumeRow, fadeRow), isAnim ? null : h("section", { class: "fx-list" }, this.levelRows(c), this.duckRows(c), this.voiceRows(c)));
    }

    // ----- The tabs.
    const hasAudioTab = !!audioSec;
    const tabsAvail: ClipTab[] = isAudio ? ["audio"] : hasAudioTab ? ["image", "effects", "audio"] : ["image", "effects"];
    // The remembered tab may not exist for this clip (an audio clip has only Audio): show the first, keep the memory.
    const tab = tabsAvail.includes(this.clipTab) ? this.clipTab : tabsAvail[0];

    const fxCount = [c.transitionIn, c.transitionOut, c.color, c.cutout, c.backdrop, c.chromaKey?.enabled].filter(Boolean).length;
    const audioCount = [c.audio.level, c.audio.duck, c.audio.voice].filter(Boolean).length;
    const tabDefs: Record<ClipTab, { label: string; icon: string; count: number }> = {
      image: { label: t("inspector.tabImage"), icon: "image", count: 0 },
      effects: { label: t("inspector.tabEffects"), icon: "sparkle", count: fxCount },
      audio: { label: t("inspector.tabAudio"), icon: "volume", count: audioCount },
    };
    const tabBar =
      tabsAvail.length > 1
        ? h(
            "div",
            { class: "insp-tabs", role: "tablist", "aria-label": t("inspector.tabs") },
            ...tabsAvail.map((id) => {
              const d = tabDefs[id];
              const b = h(
                "button",
                { type: "button", class: id === tab ? "on" : "", role: "tab", "aria-selected": String(id === tab), onclick: () => ((this.clipTab = id), this.render(true)) },
                inlineIcon(d.icon, 15),
                h("span", {}, d.label),
                d.count ? h("b", { class: "tab-count" }, String(d.count)) : null,
              );
              b.dataset.tab = id;
              return b;
            }),
          )
        : null;

    const body = tab === "image" ? [quickRow, varsSec, reframeSec, motionSec, cropSec] : tab === "effects" ? [transitionSec, fxList] : [audioSec];
    const pane = h("div", { class: "insp-tab" }, ...body.filter((x): x is HTMLElement => !!x));
    pane.dataset.tab = tab;
    return [h("div", { class: "insp-top" }, header, timeSec, tabBar), pane];
  }

  /**
   * Automatic ducking: on/off, how much it goes down, what it found, and
   * "Lock as keyframes" / "Restore automatic". Not offered on a clip that is
   * the speech itself (its file was transcribed, or is known to speak): turned
   * on there it lowered the voice under the other voices. One already on stays.
   */
  private duckRows(c: Clip): HTMLElement | null {
    const d = c.audio.duck;
    if (!d && (this.transcribed.has(c.asset) || !!this.store.snapshot.speech?.[c.asset]?.length)) return null;
    const wrap = h("div", { class: `fx duck${d ? " on" : ""}`, "data-duck": d ? (d.locked ? "locked" : "on") : "off" });
    const head = h(
      "div",
      { class: "fx-head" },
      inlineIcon("waves", 16),
      h("span", { class: "fx-label", "data-tip": t("ducking.tip") }, t("ducking.title")),
      this.switchInput(!!d, "duck-toggle", t("ducking.title"), (v) => this.apply(v ? setClipDuck(this.store.project, c.id, {}) : unlockAndOff(this.store.project, c.id))),
    );
    wrap.append(head);
    const body = h("div", { class: "fx-body" });
    if (!d) return wrap;
    if (d.locked) {
      body.append(
        h("div", { class: "row end" }, h("button", { class: "btn sm", "data-act": "duck-restore", "data-tip": t("ducking.lockedHint"), onclick: () => this.apply(unlockDuck(this.store.project, c.id)) }, t("ducking.restore"))),
      );
      wrap.append(body);
      return wrap;
    }
    const s = duckSettings(d);
    body.append(
      this.prow(
        t("ducking.amount"),
        this.scrub(-s.amount, (v) => setClipDuck(this.store.project, c.id, { ...d, amount: Math.round(Math.max(1, Math.min(40, -v)) * 10) / 10 }), { step: 0.5, min: -40, max: -1, digits: 1, suffix: " dB", tip: t("ducking.amountTip") }),
      ),
    );
    const tl = this.env.timelineNow?.();
    const plan = tl ? duckPlan(tl.clips, this.store.snapshot.speech) : new Map<string, ClipDuck>();
    const spans = plan.get(c.id)?.spans ?? [];
    const rc = tl?.clips.find((x) => x.clip.id === c.id);
    const inside = rc ? spans.filter(([a, b]) => b + s.release > rc.start && a - s.lead < rc.end).length : 0;
    const pending = (this.store.snapshot.speechPending ?? []).length > 0;
    const state = pending ? t("ducking.finding") : inside ? tn("ducking.found", inside) : t("ducking.none");
    const badge = stateBadge("duck-state", pending ? "working" : inside ? "ready" : "none", state, pending ? undefined : String(inside));
    badge.dataset.state = pending ? "pending" : String(inside);
    head.insertBefore(badge, head.lastChild);
    if (rc && inside) {
      body.append(
        h(
          "div",
          { class: "row end" },
          h(
            "button",
            {
              class: "btn sm",
              "data-act": "duck-lock",
              "data-tip": t("ducking.lockTip"),
              onclick: () => this.apply(lockDuck(this.store.project, c.id, duckKeyframes(c, c.start, lengthOf(c, this.store.media, this.store.project.assets), spans, s))),
            },
            t("ducking.lock"),
          ),
        ),
      );
    }
    wrap.append(body);
    return wrap;
  }

  /** Clip whose "Improve voice" choice (local or online) is open. */
  private voiceChoosing: string | null = null;

  /**
   * "Improve voice": off, a button that opens the choice between the local
   * engine (offline, free) and the online one (ElevenLabs, uses credits); on,
   * the engine, the strength (local), the state of the cleaned sound and
   * "Restore original audio".
   */
  /** Clips whose file is being measured for "Level volume", and the ones it could not level (why). */
  private levelBusy = new Set<string>();
  /** How far the file being measured is (0 to 1), while a measurement runs. */
  private levelPct: number | undefined;
  private levelFailed = new Map<string, string>();

  /** "Level volume": the clip at the standard loudness for speech. The mark is the gain it got; its second button gives the same to every clip of the file. */
  private levelRows(c: Clip): HTMLElement {
    const p = this.store.project;
    const lv = c.audio.level;
    const busy = this.levelBusy.has(c.id);
    const failed = this.levelFailed.get(c.id);
    const same = p.clips.filter((x) => x.asset === c.asset && levelApplies(p, x));
    const rest = same.filter((x) => x.id !== c.id && x.audio.level?.gain !== lv?.gain);
    const lufs = (v: number) => `${v < 0 ? "−" : ""}${fmtNumber(Math.abs(v), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} LUFS`;
    const marks = [
      busy
        ? stateBadge("level-state", "working", t("inspector.levelMeasuring"), this.levelPct === undefined ? undefined : `${Math.round(this.levelPct * 100)}%`)
        : failed
          ? stateBadge("level-state", "error", failed)
          : lv
            ? h("span", { class: "fx-chip level-gain", "data-gain": String(lv.gain), "data-tip": lv.lufs !== undefined ? t("inspector.levelGainTip", { from: lufs(lv.lufs), to: lufs(LEVEL_TARGET) }) : null }, gainLabel(lv.gain))
            : null,
      lv && !busy && rest.length ? iconButton("layers", tn("inspector.levelAll", same.length), () => void this.levelClips(same.map((x) => x.id), c.id), { cls: "sm flat", data: { act: "level-all" } }) : null,
    ];
    return this.fxRow({
      cls: "level",
      icon: "sliders",
      label: t("inspector.level"),
      tip: t("inspector.levelTip"),
      on: !!lv || busy,
      act: "level-toggle",
      change: (on) => {
        this.levelFailed.delete(c.id);
        if (on) void this.levelClips([c.id], c.id);
        else this.apply(removeLevel(this.store.project, [c.id]));
      },
      marks,
    });
  }

  /**
   * The server's progress of the measurement under way. Only the mark's number changes: the events come
   * several times a second, and drawing the whole inspector for each would take the focus from what the person is doing.
   */
  levelProgress(fraction: number): void {
    if (!this.levelBusy.size) return;
    this.levelPct = fraction;
    const badge = this.root.querySelector<HTMLElement>(".level-state.working");
    if (!badge) return;
    const label = badge.querySelector("small") ?? badge.appendChild(h("small", {}));
    label.textContent = `${Math.round(fraction * 100)}%`;
  }

  /** Measures the files of these clips (once each, cached by the server) and levels them in one step. */
  private async levelClips(ids: string[], shown: string): Promise<void> {
    this.levelBusy.add(shown);
    this.levelPct = undefined;
    this.levelFailed.delete(shown);
    this.render(true);
    try {
      const assets = [...new Set(ids.map((id) => this.store.project.clips.find((x) => x.id === id)?.asset).filter((a): a is string => !!a))];
      const measures: Record<string, LoudnessMeasure> = {};
      for (const a of assets) {
        this.levelProgress(0);
        measures[a] = await api.loudness(a);
      }
      const r = applyLevel(this.store.project, ids, measures);
      if (!r.levelled.some((x) => x.clip === shown)) this.levelFailed.set(shown, t("inspector.levelNothing"));
      if (r.project !== this.store.project) this.apply(r.project);
    } catch (e) {
      this.levelFailed.set(shown, (e as Error).message);
    } finally {
      this.levelBusy.delete(shown);
      this.levelPct = undefined;
      this.render(true);
    }
  }

  private voiceRows(c: Clip): HTMLElement {
    const v = c.audio.voice;
    const set = (voice: Clip["audio"]["voice"]) => {
      this.voiceChoosing = null;
      this.apply(setClipVoice(this.store.project, c.id, voice));
    };
    const wrap = h("div", { class: `fx voice${v ? " on" : ""}`, "data-voice": v?.engine ?? "off" });
    const choosing = this.voiceChoosing === c.id;
    const head = h(
      "div",
      { class: "fx-head" },
      inlineIcon("sparkle", 16),
      h("span", { class: "fx-label", "data-tip": t("inspector.voiceTip") }, t("inspector.voiceImprove")),
      this.switchInput(!!v || choosing, v ? "voice-restore" : "voice-open", t("inspector.voiceImprove"), (on) => {
        if (v) set(undefined); // on → off: back to the original sound
        else ((this.voiceChoosing = on ? c.id : null), this.render(true)); // off → the choice of engine
      }),
    );
    wrap.append(head);
    const body = h("div", { class: "fx-body" });
    if (!v) {
      if (!choosing) return wrap;
      // Nothing is processed (and no credits spent) until an engine is chosen; turning the switch off cancels.
      const card = (engine: "local" | "elevenlabs", title: string, hint: string) =>
        h("button", { class: "voice-card", "data-engine": engine, "data-tip": hint, onclick: () => set({ engine }) }, inlineIcon(engine === "local" ? "cpu" : "cloud", 16), h("b", {}, title));
      // Two short buttons; what each is and costs is in its tooltip (no paragraphs in the inspector).
      body.append(h("div", { class: "voice-cards" }, card("local", t("inspector.voiceLocal"), t("inspector.voiceLocalHint")), card("elevenlabs", t("inspector.voiceOnline"), `${t("inspector.voiceOnlineHint")} ${t("inspector.voiceCost")}`)));
      wrap.append(body);
      return wrap;
    }
    const segBtn = (on: boolean, label: string, tip: string, fn: () => void, attr: Record<string, string>) => h("button", { class: on ? "on" : "", "data-tip": tip, onclick: fn, ...attr }, label);
    const engineSeg = h(
      "div",
      { class: "seg" },
      segBtn(v.engine === "local", t("inspector.voiceLocalShort"), t("inspector.voiceLocalHint"), () => v.engine !== "local" && set({ engine: "local" }), { "data-engine": "local" }),
      segBtn(v.engine === "elevenlabs", t("inspector.voiceOnlineShort"), `${t("inspector.voiceOnlineHint")} ${t("inspector.voiceCost")}`, () => v.engine !== "elevenlabs" && set({ engine: "elevenlabs" }), { "data-engine": "elevenlabs" }),
    );
    body.append(h("div", { class: "f prow" }, h("span", {}, t("inspector.voice")), h("div", { class: "vals" }, engineSeg)));
    if (v.engine === "local") {
      const st = v.strength ?? "medium";
      const sb = (s: "light" | "medium" | "strong", label: string) =>
        segBtn(st === s, label, t("inspector.voiceStrengthTip"), () => st !== s && set({ engine: "local", strength: s === "medium" ? undefined : s }), { "data-strength": s });
      body.append(
        h("div", { class: "f prow" }, h("span", {}, t("inspector.voiceStrength")), h("div", { class: "vals" }, h("div", { class: "seg" }, sb("light", t("inspector.voiceLight")), sb("medium", t("inspector.voiceMedium")), sb("strong", t("inspector.voiceStrong"))))),
      );
    }
    const status = this.store.snapshot.voice?.[c.id];
    const st = status?.state ?? "working";
    const text = st === "ready" ? t("inspector.voiceReady") : st === "error" ? t("inspector.voiceError", { error: (status as { error: string }).error }) : t("inspector.voiceWorking");
    // The state mark and the retry sit in the head, just before the switch (which restores the original).
    head.insertBefore(stateBadge("voice-state", st, text), head.lastChild);
    if (st === "error")
      head.insertBefore(iconButton("refresh", t("inspector.voiceRetry"), () => void fetch(`/api/voice/${encodeURIComponent(c.id)}/retry`, { method: "POST" }), { cls: "sm flat", data: { act: "voice-retry" } }), head.lastChild);
    wrap.append(body);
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
      return this.fold("vars", [t("inspector.vars"), tip], this.open.vars, [], h("p", { class: "hint" }, t("inspector.noVars")));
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
    return this.fold("vars", [t("inspector.vars"), tip], this.open.vars, [], ...rows);
  }

  /**
   * Adds the stopwatch and keyframe buttons to a property row. `nav: false`: without previous / next
   * (a row with a slider has no room for them; the [ and ] keys and the timeline's diamonds go there).
   */
  private animated(c: Clip, props: Animatable | Animatable[], local: number, row: HTMLElement, o: { nav?: boolean } = {}): HTMLElement {
    const frame = frameSize(this.store.project);
    const list = Array.isArray(props) ? props : [props];
    const prop = list.join("");
    const times = [...new Set(list.flatMap((pr) => keyframeTimes(c, pr)))].sort((a, b) => a - b);
    const on = times.length > 0;
    const half = 0.5 / this.store.project.format.fps;
    const here = times.some((tt) => Math.abs(tt - local) <= half);
    const prev = [...times].reverse().find((tt) => tt < local - half);
    const next = times.find((tt) => tt > local + half);
    const btn = (name: string, tip: string, fn: () => void, cls = "", disabled = false, key?: string) =>
      iconButton(name, tip, (e) => (e.preventDefault(), fn()), { cls: `sm kf ${cls}`, disabled, key });
    row.classList.add("anim");
    if (on) row.classList.add("animated");
    row.dataset.prop = prop;
    const watch = btn(
      "stopwatch",
      on ? t("inspector.animOff") : t("inspector.animOn"),
      () => this.apply(list.reduce((p, pr) => setAnimated(p, c.id, pr, local, !on, frame), this.store.project)),
      on ? "on watch" : "watch",
    );
    const kfs = h("span", { class: "kfs" }, watch);
    // Previous / diamond / next only once the row has keyframes: an idle row shows one quiet button.
    if (on) {
      const nav = o.nav !== false;
      kfs.append(
        ...(nav ? [btn("keyPrev", t("inspector.kfPrev"), () => this.env.seek(c.start + prev!), "flat", prev === undefined, "[")] : []),
        btn(
          "keyframe",
          here ? t("inspector.kfRemove") : t("inspector.kfAdd"),
          () => this.apply(list.reduce((p, pr) => toggleKeyframe(p, c.id, pr, local, frame), this.store.project)),
          here ? "on dia" : "flat dia",
          false,
          "Alt+K",
        ),
        ...(nav ? [btn("keyNext", t("inspector.kfNext"), () => this.env.seek(c.start + next!), "flat", next === undefined, "]")] : []),
      );
    }
    row.append(kfs);
    return row;
  }

  /** Interpolation of the keyframes under the playhead (applies to the segment that starts there). `only`: of these properties alone. */
  private easeRow(c: Clip, local: number, only?: readonly Animatable[]): HTMLElement | null {
    const half = 0.5 / this.store.project.format.fps;
    const props = (Object.keys(c.keyframes ?? {}) as Animatable[]).filter((pr) => (!only || only.includes(pr)) && c.keyframes![pr]!.some((k) => Math.abs(k.t - local) <= half));
    if (!props.length) return null;
    const current = c.keyframes![props[0]]!.find((k) => Math.abs(k.t - local) <= half)!.ease;
    const sel = h(
      "select",
      {},
      ...(["linear", "ease", "easeIn", "easeOut", "hold"] as const).map((e) =>
        h("option", { value: e, selected: e === current }, { linear: t("inspector.easeLinear"), ease: t("inspector.easeEase"), easeIn: t("inspector.easeIn"), easeOut: t("inspector.easeOut"), hold: t("inspector.easeHold") }[e]),
      ),
    );
    sel.addEventListener("change", () => {
      let next = this.store.project;
      for (const pr of props) next = setKeyframeEase(next, c.id, pr, local, sel.value as Ease);
      this.apply(next);
    });
    sel.classList.add("mini");
    sel.dataset.tip = t("inspector.easeTip");
    return this.prow(t("inspector.curve"), sel);
  }

  private transitionSection(c: Clip, len: number): HTMLElement {
    const row = (side: "in" | "out") => {
      const tr = side === "in" ? c.transitionIn : c.transitionOut;
      const label = side === "in" ? t("inspector.transIn") : t("inspector.transOut");
      const kind = tr
        ? tr.cross
          ? inlineIcon("dissolve", 14, t("inspector.crossTip"))
          : inlineIcon(side === "in" ? "fadeIn" : "fadeOut", 14, side === "in" ? t("inspector.fromTransparent") : t("inspector.toTransparent"))
        : null;
      const r = !tr
        ? this.prow(
            label,
            h("button", { class: "btn sm flat btn-ico add-tr", "data-tip": t("inspector.addDissolve"), onclick: () => this.env.addDissolve(c.id, side) }, inlineIcon("plus", 12), t("timeline.dissolve")),
          )
        : this.prow(
            label,
            kind,
            this.scrub(tr.duration, (v) => setTransition(this.store.project, c.id, side, v), { step: 0.05, digits: 2, min: 0.04, max: Math.max(0.04, len), suffix: "s" }),
            iconButton("close", t("inspector.removeTrans"), () => this.apply(setTransition(this.store.project, c.id, side, undefined)), { cls: "sm flat" }),
          );
      const card = h("div", { class: "tr-card" }, r);
      card.dataset.side = side;
      return card;
    };
    return h(
      "section",
      { class: "tr-sec" },
      h(
        "h3",
        {},
        h("span", { "data-tip": t("inspector.transHint") }, t("inspector.transitions")),
        h("span", { class: "dz-chip sm", "data-tip": t("inspector.dragDissolve"), onpointerdown: (e: PointerEvent) => this.env.dragDissolve(e) }, inlineIcon("dissolve", 12), t("timeline.dissolve")),
      ),
      h("div", { class: "tr-cards" }, row("in"), row("out")),
    );
  }

  private cropSection(c: Clip, up: (patch: Partial<Clip>) => Project): HTMLElement {
    const frame = frameSize(this.store.project);
    const local = this.env.time() - c.start;
    const opposite = { cropLeft: "cropRight", cropRight: "cropLeft", cropTop: "cropBottom", cropBottom: "cropTop" } as const;
    // One stopwatch for the whole crop: once animated, a change keys every edge at the playhead.
    const keyed = CROP_PROPS.some((pr) => c.keyframes?.[pr]?.length);
    const setEdge = (prop: keyof typeof opposite, v: number): Project => {
      const tt = this.env.time() - c.start;
      const max = 0.99 - propValue(c, opposite[prop], tt, frame);
      const value = Math.max(0, Math.min(max, v));
      if (!keyed) return setPropAt(this.store.project, c.id, prop, tt, value);
      return CROP_PROPS.reduce((p, pr) => setPropAt(p, c.id, pr, tt, pr === prop ? value : propValue(c, pr, tt, frame)), this.store.project);
    };
    const edge = (prop: keyof typeof opposite, tip: string) =>
      this.scrub(propValue(c, prop, local, frame), (v) => setEdge(prop, v), { min: 0, max: 99, step: 1, scale: 100, suffix: "%", tip });
    const feather = c.crop?.feather ?? 0;
    const setFeather = (v: number) => up({ crop: { left: 0, top: 0, right: 0, bottom: 0, ...c.crop, feather: Math.max(0, Math.min(500, v)) } });
    const reset =
      c.crop || keyed
        ? iconButton(
            "refresh",
            t("inspector.reset"),
            () => {
              const kf = { ...c.keyframes };
              for (const pr of CROP_PROPS) delete kf[pr];
              this.apply(up({ crop: undefined, keyframes: Object.keys(kf).length ? kf : undefined }));
            },
            { cls: "crop-reset" },
          )
        : null;
    // "Crop on the preview" is the Image tab's Crop tile; the section opens by itself when the clip has a crop.
    const cropOpen = this.open.crop ?? (!!c.crop || keyed);
    const sec = this.fold(
      "crop",
      [t("inspector.crop"), t("inspector.cropHint")],
      cropOpen,
      [cropOpen || c.crop || keyed ? null : h("small", { class: "fold-sum" }, t("inspector.cropNone")), cropOpen ? reset : null],
      this.animated(c, [...CROP_PROPS], local, this.prow(t("inspector.cropTB"), edge("cropTop", t("inspector.cropTop")), edge("cropBottom", t("inspector.cropBottom")))),
      this.prow(t("inspector.cropLR"), edge("cropLeft", t("inspector.left")), edge("cropRight", t("inspector.right"))),
      dragText(
        t("inspector.feather"),
        feather,
        { drag: (v) => this.store.transient(setFeather(v)), dragEnd: () => this.store.commit() },
        { min: 0, max: 500, step: 1, suffix: " px", tip: t("inspector.featherDrag") },
      ),
    );
    sec.classList.add("crop-sec");
    return sec;
  }

  /**
   * "Enquadramento automático" (auto reframe), above "Movimento": shown when
   * the clip was reframed or an analysis runs or failed. The title carries
   * the state (spinner with %, check with the number of keyframes, warning);
   * "Seguir" shows who is followed (the chosen person's head from the frame
   * picked in the dialog) with icon buttons: stop the analysis, choose
   * another person (the dialog), remove. Smoothness and framing recompute the
   * keyframes here, from the cached analysis (live while dragging, one undo
   * step); without it (the clip changed) they analyse again.
   */
  private reframeSection(c: Clip): HTMLElement | null {
    const status = this.store.snapshot.reframe?.[c.id];
    if (!c.reframe && !status) return null;
    if (!canReframeClip(this.store.project, this.store.media, c)) return null;
    const s = reframeSettings(c.reframe);
    const id = c.id;
    const st = status?.state;
    const track = status?.state === "ready" ? loadReframeTrack(status.track, () => this.render()) : undefined;
    const clipNow = () => this.store.project.clips.find((x) => x.id === id);
    const post = (settings: Partial<ReframeSettings>) =>
      void reframeCall("POST", `/api/reframe/${encodeURIComponent(id)}`, settings).catch((e: Error) => this.env.message?.(e.message));
    const cancel = () => void reframeCall("DELETE", `/api/reframe/${encodeURIComponent(id)}`).catch(() => undefined);
    const dialog = () => {
      const cl = clipNow();
      openReframeDialog({ store: this.store, time: this.env.time, message: (m) => this.env.message?.(m) }, id, cl?.reframe ?? {});
    };

    // The state, at the right of the title.
    let badge: HTMLElement | null = null;
    if (status?.state === "working") {
      const pct = Math.round(status.progress * 100);
      badge = stateBadge("rf-state", "working", t("reframe.working", { pct }), `${pct}%`);
    } else if (status?.state === "error") badge = stateBadge("rf-state", "error", t("reframe.failed", { message: status.error }));
    else if (st === "ready") {
      const times = new Set([...(c.keyframes?.x ?? []), ...(c.keyframes?.y ?? [])].map((k) => k.t));
      badge = stateBadge("rf-state", "ready", tn("reframe.ready", times.size), String(times.size));
    } else badge = stateBadge("rf-state", "error", t("reframe.stale"));
    // "Who speaks" was not sure who speaks in this piece: that is what the title says.
    if (c.reframe?.unsure && st !== "working" && st !== "error") badge = stateBadge("rf-state", "error", t("reframe.unsureTip"));

    // Who is followed: the chosen person's head, cut from the frame they were picked on.
    const lost = st === "ready" && !!track && !!c.reframe?.target && !targetFoundIn(track, c.reframe.target);
    const target = c.reframe ? s.target : undefined;
    const chip = h("span", { class: `rf-chip${lost ? " lost" : ""}`, "data-act": "reframe-who" });
    const media = this.store.media[c.asset];
    if (target && media?.width && media.height) {
      const W = media.width;
      const H = media.height;
      const [x1, y1, x2] = target.box;
      const side = Math.max(1, (x2 - x1) * W);
      const k = 18 / side;
      const face = h("i", { class: "rf-face" });
      face.style.backgroundImage = `url("/api/reframe/${encodeURIComponent(id)}/frame?t=${target.t}")`;
      face.style.backgroundSize = `${W * k}px ${H * k}px`;
      face.style.backgroundPosition = `${-x1 * W * k}px ${-y1 * H * k}px`;
      chip.append(face);
    } else chip.append(h("i", { class: "rf-dot" }));
    // The person's number and colour, the same as the dot on the timeline.
    const n = c.reframe?.target ? reframeWho(this.store.project).get(id) : undefined;
    if (n !== undefined) {
      const dot = h("i", { class: "rf-who-dot" });
      dot.style.background = PERSON_COLOURS[n % PERSON_COLOURS.length];
      chip.prepend(dot);
      chip.dataset.tip = [t("reframe.whoTip", { n: n + 1 }), c.reframe?.by === "speaker" ? t("reframe.bySpeakerTip") : ""].filter(Boolean).join(" · ");
    }
    const who = !c.reframe && st !== "working" ? null : c.reframe && !s.target ? t("reframe.auto") : n !== undefined ? t("reframe.who", { n: n + 1 }) : t("reframe.chosen");
    chip.append(h("span", {}, who ?? "—"));
    if (lost) {
      chip.dataset.tip = t("reframe.targetLost");
      chip.append(inlineIcon("warning", 12));
    }
    const act = (icon: string, tip: string, fn: () => void, name: string) => iconButton(icon, tip, fn, { cls: "sm flat", data: { act: name } });
    const remove = () => {
      cancel();
      const cl = clipNow();
      if (!cl?.reframe) return;
      const kf = { ...cl.keyframes };
      delete kf.x;
      delete kf.y;
      this.apply(updateClip(this.store.project, id, { reframe: undefined, keyframes: Object.keys(kf).length ? kf : undefined, transform: { x: undefined, y: undefined, scale: 1 } as never }));
    };
    const whoRow = this.prow(
      t("reframe.follow"),
      chip,
      ...(st === "working"
        ? [act("close", t("reframe.cancel"), cancel, "reframe-cancel")]
        : [
            st === "error" && c.reframe ? act("refresh", t("reframe.retry"), () => post(reframeSettings(clipNow()?.reframe)), "reframe-retry") : null,
            act("target", t("reframe.change"), dialog, "reframe-change"),
            act("trash", t("reframe.remove"), remove, "reframe-remove"),
          ]),
    );
    // While it works, failed or went stale the section stays open: the person must see it.
    const rfOpen = this.open.reframe || st !== "ready";
    const sec = this.fold("reframe", [t("reframe.title"), t("reframe.tip")], rfOpen, [badge], whoRow);
    sec.classList.add("rf-sec");
    sec.dataset.reframe = st ?? "stale";
    if (st === "working" || !c.reframe || !rfOpen) return sec;

    // Smoothness and framing: recomputed from the cached analysis, else analysed again.
    const change = (patch: Partial<ReframeSettings>, live: boolean) => {
      const cl = clipNow();
      if (!cl) return;
      const next = { ...reframeSettings(cl.reframe), ...patch };
      const snap = this.store.snapshot.reframe?.[id];
      const tr = snap?.state === "ready" ? loadedTracks.get(snap.track) : undefined;
      if (tr) {
        const p = applyReframe(this.store.project, id, tr, next);
        if (live) this.store.transient(p);
        else if (this.store.dragging) this.store.commit();
        else this.apply(p);
        return;
      }
      if (live) return;
      if (snap?.state === "ready")
        void fetchReframeTrack(snap.track).then(
          (t2) => clipNow() && this.apply(applyReframe(this.store.project, id, t2, next)),
          () => post(next),
        );
      else post(next);
    };
    const pct = Math.round(s.smoothness * 100);
    const range = h("input", { type: "range", min: "0", max: "100", step: "1", value: String(pct), "data-act": "reframe-smooth" });
    const val = h("em", { class: "rf-val" }, `${pct}%`);
    range.addEventListener("input", () => {
      val.textContent = `${range.value}%`;
      // Live only while dragged (the keyboard's steps arrive with their "change" at once).
      if (this.rangeHeld) change({ smoothness: Number(range.value) / 100 }, true);
    });
    range.addEventListener("change", () => change({ smoothness: Number(range.value) / 100 }, false));
    const smooth = h("label", { class: "f slider prow rf-smooth", "data-tip": t("reframe.smoothTip") }, h("span", {}, t("reframe.smoothness")), range, val);
    const framings: [ReframeFraming, string, string][] = [
      ["tight", t("reframe.tight"), t("reframe.tightTip")],
      ["medium", t("reframe.medium"), t("reframe.mediumTip")],
      ["wide", t("reframe.wide"), t("reframe.wideTip")],
    ];
    const seg = h(
      "div",
      { class: "seg rf-framing" },
      ...framings.map(([f, label, tip]) =>
        h("button", { class: s.framing === f ? "on" : "", "data-framing": f, "data-tip": tip, onclick: () => s.framing !== f && change({ framing: f }, false) }, label),
      ),
    );
    // Where the person sits in the frame: automatic centring, or (while it is off) the frame moved up or down.
    const centerSw = this.switchInput(!!s.center, "reframe-center", t("reframe.centerTip"), (on) => change({ center: on }, false));
    centerSw.dataset.tip = t("reframe.centerTip");
    const oy = Math.round((s.offset?.y ?? 0) * 100);
    const moved = !s.center && !!(s.offset?.x || s.offset?.y);
    const reset = moved ? act("undo", t("reframe.offsetReset"), () => change({ offset: undefined }, false), "reframe-offset-reset") : null;
    const centerRow = this.prow(t("reframe.center"), centerSw, reset);
    const offsetOf = (v: string) => ({ offset: { x: s.offset?.x ?? 0, y: Number(v) / 100 } });
    const oyRange = h("input", { type: "range", min: "-50", max: "50", step: "1", value: String(oy), "data-act": "reframe-offset-y" });
    oyRange.addEventListener("input", () => this.rangeHeld && change(offsetOf(oyRange.value), true));
    oyRange.addEventListener("change", () => change(offsetOf(oyRange.value), false));
    const vertical = s.center ? null : h("label", { class: "f slider prow rf-offset", "data-tip": t("reframe.offsetYTip") }, h("span", {}, t("reframe.offsetY")), oyRange);
    sec.append(smooth, this.prow(t("reframe.framing"), seg), centerRow, vertical ?? "");
    return sec;
  }

  /**
   * "Remove background": one line — the toggle, then a state mark (its
   * sentence in the tooltip) and, for a photo, the download of its PNG.
   */
  private cutoutSection(c: Clip, photo = false): HTMLElement {
    const on = !!c.cutout;
    const marks: (HTMLElement | null)[] = [];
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
      marks.push(
        stateBadge("cutout-state", st, text, st === "working" ? `${pct}%` : undefined),
        photo && status?.state === "ready" ? save(status.url) : null,
        st === "error" ? iconButton("refresh", t("cutout.retry"), () => void fetch(`/api/cutout/${encodeURIComponent(c.id)}/retry`, { method: "POST" }), { cls: "sm flat", data: { act: "cutout-retry" } }) : null,
      );
    }
    return this.fxRow({
      cls: "cutout-sec",
      icon: "person",
      label: t("cutout.title"),
      tip: `${t("cutout.tip")}\n${t("cutout.hint")}`,
      on,
      act: "cutout-toggle",
      change: (v) => this.apply(setClipCutout(this.store.project, c.id, v)),
      marks,
    });
  }

  /** The clip's file name without its extension. */
  private assetBaseName(c: Clip): string {
    const a = this.store.project.assets.find((x) => x.id === c.asset);
    return (a?.path.split(/[\\/]/).pop() ?? c.asset).replace(/\.[^.]+$/, "");
  }

  /** A LUT file that could not be saved (not a LUT, too large): the message, by clip. */
  private lutFailed = new Map<string, string>();

  /**
   * Colour: a look, four controls and a LUT file with its strength. Its head
   * has the three actions as icons: hold to see the original, reset, and give
   * the same colour to the other clips of the file.
   */
  private colorSection(c: Clip): HTMLElement {
    const col = c.color;
    const now = (): ColorSettings => this.store.project.clips.find((x) => x.id === c.id)?.color ?? {};
    const set = (patch: Partial<ColorSettings>): Project => setClipColor(this.store.project, c.id, { ...now(), ...patch });
    const mine = colorSignature(c);
    const others = this.store.project.clips.filter((x) => x.asset === c.asset && x.id !== c.id && colorSignature(x) !== mine);
    // The four controls take keyframes: their sliders show the value at the playhead, as the Image tab's do.
    const local = this.env.time() - c.start;
    const frame = frameSize(this.store.project);

    const eye = iconButton("eye", t("color.compare"), undefined, { cls: "sm flat", data: { act: "color-compare" } });
    const show = (plain: boolean) => {
      eye.classList.toggle("on", plain);
      this.env.plainColor?.(plain ? c.id : null);
    };
    eye.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      show(true);
      const up = () => {
        window.removeEventListener("pointerup", up, true);
        window.removeEventListener("pointercancel", up, true);
        show(false);
      };
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", up, true);
    });
    const marks = col
      ? [
          eye,
          iconButton("refresh", t("color.reset"), () => this.apply(setClipColor(this.store.project, c.id, {}, { keys: "drop" })), {
            cls: "sm flat",
            data: { act: "color-reset" },
            disabled: !Object.keys(col).length && !hasColorKeys(c),
          }),
          others.length
            ? iconButton("layers", tn("color.toAll", others.length), () => this.apply(copyColorToFile(this.store.project, c.id).project), { cls: "sm flat", data: { act: "color-all" } })
            : null,
        ]
      : [];

    const lookBtn = (look: ColorSettings["look"] | undefined) => {
      const b = h("button", { type: "button", class: (col?.look ?? "") === (look ?? "") ? "on" : "", onclick: () => this.apply(set({ look })) }, t(`color.look.${look ?? "none"}`));
      b.dataset.look = look ?? "none";
      return b;
    };
    const control = (k: (typeof COLOR_CONTROLS)[number]) => {
      const row = this.slider(
        t(`color.${k}`),
        propValue(c, k, local, frame),
        // The playhead may have moved since this panel was drawn: use its time when the edit happens.
        (v) => setPropAt(this.store.project, c.id, k, this.env.time() - c.start, Math.max(-1, Math.min(1, v))),
        { min: -100, max: 100, step: 1, scale: 100 },
      );
      row.dataset.color = k;
      // A field being typed in holds the panel; once its value is in, the ◆ of this row has to say so.
      row.querySelector('input[type="number"]')!.addEventListener("change", () => this.redrawKeepingFocus());
      return this.animated(c, k, local, row, { nav: false });
    };

    // The LUT file: chosen from the computer, copied into the project by the server (checked there).
    const pick = h("input", { type: "file", accept: ".cube", class: "color-lut-file", hidden: true });
    pick.addEventListener("change", () => {
      const f = pick.files?.[0];
      if (!f) return;
      this.lutFailed.delete(c.id);
      void f
        .text()
        .then((text) => api.saveLut(f.name, text))
        .then(
          (r) => this.apply(set({ lut: r.path })),
          (e: Error) => {
            this.lutFailed.set(c.id, e.message);
            this.render(true);
          },
        );
    });
    const failed = this.lutFailed.get(c.id);
    const file = col?.lut ? this.env.lutState?.(col.lut) : undefined;
    const lutName = col?.lut?.split(/[\\/]/).pop()?.replace(/\.cube$/i, "");
    const lutRow = this.prow(
      t("color.lut"),
      lutName ? h("span", { class: "fx-chip color-lut-name", "data-tip": col!.lut! }, lutName) : null,
      failed ? stateBadge("color-lut-state", "error", failed) : file?.state === "error" ? stateBadge("color-lut-state", "error", file.error ?? t("color.lutMissing", { file: col!.lut! })) : null,
      iconButton("folder", t("color.lutChoose"), () => pick.click(), { cls: "sm flat", data: { act: "color-lut" } }),
      col?.lut ? iconButton("trash", t("color.lutRemove"), () => this.apply(set({ lut: undefined, lutStrength: undefined })), { cls: "sm flat", data: { act: "color-lut-remove" } }) : null,
      pick,
    );
    lutRow.classList.add("color-lut");
    const strength = col?.lut
      ? this.slider(t("color.lutStrength"), col.lutStrength ?? 1, (v) => set({ lutStrength: Math.max(0, Math.min(1, v)) }), { min: 0, max: 100, step: 1, scale: 100, suffix: "%" })
      : null;
    if (strength) strength.dataset.color = "lutStrength";

    return this.fxRow(
      {
        cls: "color-sec",
        icon: "palette",
        label: t("color.title"),
        tip: t("color.tip"),
        on: !!col,
        act: "color-toggle",
        change: (v) => {
          this.lutFailed.delete(c.id);
          this.apply(setClipColor(this.store.project, c.id, v ? {} : undefined));
        },
        marks,
      },
      h("div", { class: "seg wrap color-looks" }, lookBtn(undefined), ...COLOR_LOOKS.map((l) => lookBtn(l))),
      ...COLOR_CONTROLS.map(control),
      this.easeRow(c, local, COLOR_CONTROLS),
      lutRow,
      strength,
    );
  }

  private backdropSection(c: Clip, up: (patch: Partial<Clip>) => Project): HTMLElement {
    const bd = c.backdrop;
    return this.fxRow(
      {
        cls: "backdrop-sec",
        icon: "drop",
        label: t("inspector.backdrop"),
        tip: t("inspector.backdropHint"),
        on: !!bd,
        act: "backdrop-toggle",
        change: (v) => this.apply(up({ backdrop: v ? { blur: 0.5 } : undefined })),
      },
      bd ? this.slider(t("inspector.blur"), bd.blur, (v) => up({ backdrop: { blur: Math.max(0, Math.min(1, v)) } }), { min: 0, max: 100, step: 1, scale: 100, suffix: "%" }) : null,
    );
  }

  private chromaSection(c: Clip, up: (patch: Partial<Clip>) => Project): HTMLElement {
    const key = c.chromaKey;
    const enabled = !!key?.enabled;
    const color = resolveKeyColor(key?.color ?? "green");
    const set = (patch: Partial<NonNullable<Clip["chromaKey"]>>) =>
      up({ chromaKey: { enabled: true, color: key?.color ?? "green", similarity: key?.similarity ?? 0.15, blend: key?.blend ?? 0.08, ...patch } as never });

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

    return this.fxRow(
      {
        cls: "chroma-sec",
        icon: "eyedropper",
        label: t("inspector.chroma"),
        tip: t("inspector.chromaHint"),
        on: enabled,
        act: "chroma-toggle",
        change: (v) => {
          if (v) this.apply(set({ enabled: true }));
          else if (key) this.apply(up({ chromaKey: { enabled: false } as never }));
        },
      },
      h("div", { class: "presets" }, ...presetButtons, customSwatch, dropper, custom ? hex : null),
      this.slider(t("inspector.tolerance"), key?.similarity ?? 0.15, (v) => set({ similarity: Math.max(0.01, Math.min(1, v)) }), { min: 1, max: 100, step: 1, scale: 100, suffix: "%" }),
      this.slider(t("inspector.softness"), key?.blend ?? 0.08, (v) => set({ blend: Math.max(0, Math.min(1, v)) }), { min: 0, max: 100, step: 1, scale: 100, suffix: "%" }),
    );
  }

  // ------------------------------------------------------------ subtitles

  private subtitlePanel(p: Project, index: number): HTMLElement[] {
    const it = p.subtitles.items[index];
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
        ta.value = it.text;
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
      h(
        "div",
        { class: "insp-head" },
        h("div", { class: "title" }, t("inspector.caption", { n: index + 1 })),
        h("div", { class: "sub" }, it.clip ? t("inspector.linked") : t("inspector.unlinked")),
        this.env.openInText
          ? h(
              "button",
              { class: "btn sm btn-ico", "data-act": "open-in-text", "data-tip": t("inspector.openInTextTip"), style: { alignSelf: "flex-start", marginTop: "6px" }, onclick: () => this.env.openInText?.(index) },
              inlineIcon("caption", 14),
              t("inspector.openInText"),
            )
          : null,
      ),
      this.section(
        [t("captionStyle.text"), t("inspector.textHint")],
        ta,
        h(
          "div",
          { class: "tgrid" },
          h("div", { class: "tcell" }, h("label", {}, t("inspector.start")), this.scrub(it.start, (v) => updateSubtitle(this.store.project, index, { start: Math.max(0, v) }), { step: 1 / p.format.fps, digits: 2, min: 0, suffix: "s" })),
          h("div", { class: "tcell" }, h("label", {}, t("inspector.end")), this.scrub(it.end, (v) => updateSubtitle(this.store.project, index, { end: v }), { step: 1 / p.format.fps, digits: 2, min: 0, suffix: "s" })),
          h("div", { class: "tcell go" }, iconButton("toStart", t("inspector.goTo"), () => this.env.seek(it.start + 0.001), { cls: "sm flat" })),
        ),
        h("label", { class: "f check" }, ownToggle, h("span", {}, t("inspector.ownPosition"))),
        own
          ? this.prow(
              t("inspector.position"),
              this.scrub(it.x ?? frame.width / 2, (v) => updateSubtitle(this.store.project, index, { x: v }), { suffix: "X" }),
              this.scrub(it.y ?? frame.height * 0.8, (v) => updateSubtitle(this.store.project, index, { y: v }), { suffix: "Y", tip: t("inspector.baseline") }),
            )
          : null,
      ),
    ];
  }

  private stylePanel(p: Project): HTMLElement[] {
    const st = p.subtitles.style;
    const frame = frameSize(p);
    const setStyle = (patch: Partial<typeof st>) => {
      const next = structuredClone(this.store.project);
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete (next.subtitles.style as Record<string, unknown>)[k];
        else (next.subtitles.style as Record<string, unknown>)[k] = v;
      }
      return next;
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
        ? captionLineControls(st, change, (v) =>
            this.scrub(v, (n) => setStyle({ wordsPerGroup: Math.min(12, Math.max(1, Math.round(n))) }), { min: 1, max: 12, perPx: 0.1, tip: t("captionStyle.wordsPerLine") }),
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
          h("div", { "data-prop": "caption-size" }, this.prow(t("captionStyle.size"), this.scrub(st.fontSize, (v) => setStyle({ fontSize: Math.max(8, Math.round(v)) }), { min: 8, max: 600, suffix: "px", tip: t("captionStyle.sizeTip") }))),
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
            this.scrub(st.fontSize, (v) => setStyle({ fontSize: Math.max(8, Math.round(v)) }), { min: 8, max: 600, suffix: "px", tip: t("captionStyle.sizeTip") }),
            this.scrub(st.letterSpacing ?? -0.5, (v) => setStyle({ letterSpacing: Math.round(v * 10) / 10 }), { min: -20, max: 100, step: 0.5, digits: 1, suffix: "AV", tip: t("captionStyle.letterSpacingTip") }),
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
            this.scrub(st.x ?? frame.width / 2, (v) => setStyle({ x: Math.round(v) }), { suffix: "X" }),
            this.scrub(st.y ?? Math.round(frame.height * 0.8), (v) => setStyle({ y: Math.round(v) }), { suffix: "Y", tip: t("inspector.baseline") }),
          ),
        ),
        h(
          "div",
          { "data-prop": "caption-width" },
          this.prow(t("inspector.maxWidth"), this.scrub(st.maxWidth ?? Math.round(frame.width * 0.85), (v) => setStyle({ maxWidth: Math.max(50, Math.round(v)) }), { suffix: "px", min: 50 })),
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
        const next = structuredClone(this.store.project);
        next.subtitles.items = items;
        next.subtitles.source = f.name;
        this.apply(next);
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
