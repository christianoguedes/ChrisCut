/** S4. Script: the idea of the video, line by line (docs/AI-JOURNEY.md 12). */
import { beatMoment, beatStarts, canReorder, cutKeys, leftOut, moveBeat, removeBeat, restoreBeat, setField, value, type JourneyDraft } from "../../../../../src/core/journey-draft.js";
import { DURATION_BUCKETS, playsOver, sequenceSeconds, shotsOf, type ScriptBeat } from "../../../../../src/core/journey.js";
import { t, tn } from "../../../../../src/i18n/index.js";
import { api } from "../../../api.js";
import { h } from "../../dom.js";
import { iconButton, inlineIcon } from "../../icons.js";
import { openMenu, type MenuItem } from "../../menu.js";
import { fmtClock } from "../../script-view.js";
import { askInput, revise } from "../ask.js";
import { registerJourneyScreen } from "../journey-mode.js";
import { reorderRows } from "../reorder.js";
import { sourceMark, valueLabel } from "../source-mark.js";
import { nextSpec } from "../step-footer.js";
import type { JourneyCtx } from "../types.js";
import { syncDraft } from "./text.js";

const TYPE_ICON: Record<ScriptBeat["type"], string> = { camera: "video", animation: "motion", broll: "image", overlay: "layers", moment: "motion", scene: "motion" };
export const TYPE_COLOR: Record<ScriptBeat["type"], string> = { camera: "#4a90e2", animation: "#9b6bd8", scene: "#9b6bd8", moment: "#9b6bd8", broll: "#2bb3a3", overlay: "#f08a3c" };
const BASIS_COLOR = { memory: "#9b6bd8", material: "#4a90e2", request: "#3fb36b" } as const;
/** Fields whose change makes the script out of date (12.3). */
const RESCRIPT = new Set(["duration", "cuts.pace", "animations.on", "broll.on", "animations.lowerThird"]);

type Layout = "sequence" | "layers" | "single" | "scenes";
const layoutOf = (d: JourneyDraft): Layout => {
  const s = d.script;
  if (!s) return "sequence";
  if (s.layout !== "sequence") return s.layout;
  return s.beats.length && s.beats.every((b) => b.type === "scene") ? "scenes" : "sequence";
};
const DEFAULT_TYPE: Record<Layout, ScriptBeat["type"]> = { sequence: "camera", layers: "overlay", single: "moment", scenes: "scene" };

/** A beat's thumbnail (12.1, first cell): the source file's frame, else an icon tile by type. */
export function beatThumb(ctx: JourneyCtx, b: ScriptBeat, cls = "jm-thumb"): HTMLElement {
  const id = b.words?.asset ?? b.source;
  const a = id ? ctx.store.project.assets.find((x) => x.id === id) : undefined;
  if (a && (a.type === "video" || a.type === "image")) {
    const len = ctx.sources().get(a.id)?.duration ?? 0;
    const at = beatMoment(ctx.draft().script, b, len);
    return h("img", { class: cls, src: api.footageThumbUrl(a.id, at), alt: "", loading: "lazy", draggable: "false" });
  }
  return h("span", { class: `${cls} jm-thumb-icon`, style: `background:${TYPE_COLOR[b.type]}22;color:${TYPE_COLOR[b.type]}` }, inlineIcon(TYPE_ICON[b.type], 16));
}

/** The type tag of a line (12.1, second cell). */
export function typeTag(b: ScriptBeat): HTMLElement {
  return h("span", { class: `jm-type t-${b.type}`, style: `color:${TYPE_COLOR[b.type]}` }, inlineIcon(TYPE_ICON[b.type], 12), t(`journey.script.type.${b.type}` as "journey.script.type.camera"));
}

function mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void {
  const { main, side } = host;
  const drops: (() => void)[] = [];
  let open: string | null = null;
  let revising = false;
  const head = h("div", { class: "jm-script-head" });
  const notes = h("div", { class: "jm-notes" });
  const band = h("div", { class: "jm-band", "data-act": "band" });
  const cols = h("div", { class: "jm-script-cols" });
  const list = h("div", { class: "jm-beats", role: "list" });
  const tools = h("div", { class: "jm-script-tools" });
  main.append(head, notes, band, cols, list, tools);
  const sketch = h("div", { class: "jm-sketch" });
  const whole = h("div", { class: "jm-whole" });
  side.append(sketch, whole, h("div", { class: "jm-gap" }), askInput({ placeholder: t("journey.script.ask"), where: {}, ctx }));

  const assistant = () => !!ctx.start()?.assistant;
  const reorderable = () => {
    const d = ctx.draft();
    return !revising && !ctx.chat.busy() && (d.script?.beats.length ?? 0) > 1 && canReorder(d, ctx.store.project, assistant());
  };

  const move = (id: string, to: number) => {
    ctx.update((d) => moveBeat(d, id, to));
    open = open === id || open === null ? open : open;
    paint();
    requestAnimationFrame(() => {
      const row = list.querySelector<HTMLElement>(`[data-act=beat][data-beat="${CSS.escape(id)}"]`);
      if (row) {
        ctx.flash([row]);
        row.focus();
      }
    });
  };

  const askRevise = async (where: { beat?: string }, text: string) => {
    revising = true;
    paint();
    try {
      await revise(ctx, where, text);
    } catch (e) {
      ctx.message((e as Error).message, "error");
    }
    revising = false;
    paint();
  };

  // ------------------------------------------------------------ head (1, 2, 3)
  const paintHead = () => {
    const d = ctx.draft();
    const s = d.script!;
    const aspect = value(d, "format.aspect") ?? "";
    const pills: HTMLElement[] = [];
    if (d.plan?.model === false) {
      pills.push(h("span", { class: "jm-pill dashed" }, t("journey.script.noModel")));
      if (assistant()) {
        const retry = h("button", { type: "button", class: "jm-link", "data-act": "script-retry" }, inlineIcon("refresh", 13), t("journey.retry"));
        retry.onclick = () => ctx.go("waiting");
        pills.push(retry);
      }
    }
    head.replaceChildren(
      h("div", { class: "jm-script-title" }, h("h1", { class: "jm-h1" }, s.title || t("journey.step.script")), h("span", { class: "jm-muted" }, [fmtClock(s.seconds), aspect].filter(Boolean).join(" · ")), ...pills),
      ...(s.idea ? [h("div", { class: "jm-idea" }, inlineIcon("sparkle", 14), h("span", {}, s.idea))] : []),
    );
    notes.replaceChildren(...(d.plan?.cannot ?? []).map((c) => h("div", { class: "jm-cannot-line" }, inlineIcon("warning", 13), h("span", {}, t("journey.cannot.line", { step: t(`journey.step.${c.step}` as "journey.step.text"), because: c.because })))));
  };

  // ------------------------------------------------------------ the band (6)
  const paintBand = () => {
    const d = ctx.draft();
    const s = d.script!;
    const starts = beatStarts(s);
    if (s.layout === "layers") {
      const total = s.background?.seconds ?? s.seconds;
      band.className = "jm-band layers";
      band.replaceChildren(
        h("div", { class: "jm-band-bg" }),
        ...s.beats.map((b, i) => {
          const seg = h("button", { type: "button", class: `jm-band-seg${open === b.id ? " open" : ""}`, "data-beat": b.id, "aria-label": b.title, style: `left:${(starts[i] / total) * 100}%;width:${Math.max(1.5, (b.seconds / total) * 100)}%;background:${TYPE_COLOR[b.type]}` });
          seg.onclick = () => openLine(b.id, true);
          return seg;
        }),
      );
      return;
    }
    band.className = "jm-band";
    // The lines in a row share the band; an insert is a strip over the part of it that it covers.
    const row = shotsOf(s);
    const total = Math.max(0.1, s.seconds);
    band.replaceChildren(
      ...s.beats.map((b, i) => {
        const over = playsOver(s.layout, b) && !row.includes(b);
        const place = over ? `left:${(starts[i] / total) * 100}%;width:${Math.max(1.5, (Math.min(b.seconds, total - starts[i]) / total) * 100)}%` : `flex:${Math.max(0.2, b.seconds)}`;
        const seg = h("button", { type: "button", class: `jm-band-seg${over ? " over" : ""}${open === b.id ? " open" : ""}`, "data-beat": b.id, "aria-label": b.title, style: `${place};background:${TYPE_COLOR[b.type]}` });
        seg.onclick = () => openLine(b.id, true);
        return seg;
      }),
    );
  };

  const openLine = (id: string, scroll = false) => {
    open = open === id && !scroll ? null : id;
    paint();
    if (scroll) list.querySelector(`[data-act=beat][data-beat="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  };

  // ------------------------------------------------------------ the lines (7 to 11, 16)
  const cells = (b: ScriptBeat, i: number, starts: number[], lay: Layout, prev: ScriptBeat | undefined, has: { third: boolean; fourth: boolean }): HTMLElement[] => {
    const d = ctx.draft();
    const s = d.script!;
    const grip = h("button", { type: "button", class: "jm-grip", "data-act": "beat-drag", "data-beat": b.id, "aria-label": t("journey.script.drag"), "data-tip": canReorder(d, ctx.store.project, assistant()) ? t("journey.script.drag") : t("journey.script.dragOff"), disabled: !reorderable() && canReorder(d, ctx.store.project, assistant()) }, inlineIcon("grip", 14));
    if (!canReorder(d, ctx.store.project, assistant())) {
      grip.classList.add("off");
      grip.onclick = (e) => {
        e.stopPropagation();
        ctx.openSettings("assistentes");
      };
    } else grip.onclick = (e) => e.stopPropagation();
    const first = h(
      "div",
      { class: "jm-c1" },
      grip,
      beatThumb(ctx, b),
      h(
        "span",
        { class: "jm-c1-meta" },
        h("span", { class: "jm-num" }, String(i + 1), ...(b.basis ? [h("span", { class: "jm-basis", style: `background:${BASIS_COLOR[b.basis]}`, "data-tip": t(`journey.script.basis.${b.basis}` as "journey.script.basis.memory") })] : [])),
        h("span", { class: "jm-muted" }, `${fmtClock(starts[i])}`),
        h("span", { class: "jm-len jm-muted" }, `${Math.round(b.seconds * 10) / 10} s`),
      ),
    );
    const second = h("div", { class: "jm-c2" }, typeTag(b), h("b", { class: "jm-beat-title" }, b.title), ...(b.how ? [h("div", { class: "jm-muted" }, b.how)] : []));
    let third: HTMLElement;
    let fourth: HTMLElement;
    if (lay === "layers") {
      third = h("div", { class: "jm-c3" }, b.place ? t(`journey.place.${b.place}` as "journey.place.full") : "");
      fourth = h("div", { class: "jm-c4" }, b.sound ?? "");
    } else if (lay === "single") {
      third = h("div", { class: "jm-c3 jm-screen" }, b.screen ?? "");
      fourth = h("div", { class: "jm-c4" }, b.sound ?? "");
    } else {
      const narrated = b.uses.includes("narration");
      const moved = !!(b.words && prev?.words && prev.words.asset === b.words.asset && b.words.from < prev.words.from);
      third = h(
        "div",
        { class: "jm-c3" },
        ...(b.says ? [h("q", { class: "jm-says" }, b.says)] : []),
        ...(b.says || narrated
          ? [h("div", { class: "jm-muted jm-from" }, narrated ? t("journey.script.narration") : moved ? t("journey.script.moved", { time: fmtClock(b.words!.from) }) : b.words ? t("journey.script.fromSpeech") : "")]
          : b.type === "camera"
            ? [h("div", { class: "jm-muted" }, t("journey.script.ownSound"))]
            : []),
      );
      fourth = h("div", { class: "jm-c4 jm-screen" }, b.screen ?? "");
    }
    const rm = iconButton("close", t("journey.script.remove"), () => {
      ctx.update((x) => syncAfter(removeBeat(x, b.id, ctx.doc())));
      if (open === b.id) open = null;
      paint();
    }, { cls: "sm flat jm-beat-rm", data: { act: "beat-remove", beat: b.id }, disabled: revising });
    void s;
    return [first, second, ...(has.third ? [third] : []), ...(has.fourth ? [fourth] : []), rm];
  };

  /** Keeps the text true to a script change (removing a camera line cuts its words). */
  const syncAfter = (d: JourneyDraft): JourneyDraft => {
    const doc = ctx.doc();
    return syncDraft(d, doc, cutKeys(d, doc, ctx.scripts()));
  };

  const openPanel = (b: ScriptBeat): HTMLElement => {
    const panel = h("div", { class: "jm-beat-open" });
    if (b.why) panel.append(h("div", { class: "jm-why" }, ...(b.basis ? [h("span", { class: "jm-basis", style: `background:${BASIS_COLOR[b.basis]}` })] : []), h("span", {}, b.why)));
    if (b.alt?.length && assistant()) {
      panel.append(
        h(
          "div",
          { class: "jm-alts" },
          ...b.alt.map((label, i) => {
            const btn = h("button", { type: "button", class: "jm-chip", "data-act": "beat-alt", "data-i": String(i), disabled: revising || !ctx.canAsk() }, inlineIcon("refresh", 12), label);
            btn.onclick = (e) => {
              e.stopPropagation();
              void askRevise({ beat: b.id }, label);
            };
            return btn;
          }),
        ),
      );
    }
    if (assistant()) {
      const ask = askInput({ placeholder: b.title === t("journey.script.newLine") ? t("journey.script.describe") : t("journey.script.askHere"), where: { beat: b.id }, ctx, autofocus: b.title === t("journey.script.newLine") });
      ask.onclick = (e) => e.stopPropagation();
      panel.append(ask);
    } else {
      // Without an assistant the line is edited in place (12.2, control 5).
      const field = (key: "title" | "how" | "screen", max: number) => {
        const input = h("input", { type: "text", class: "jm-input", maxlength: String(max), value: (b[key] as string | undefined) ?? "", placeholder: t(`journey.script.field.${key}` as "journey.script.field.title"), "data-act": `beat-${key}` }) as HTMLInputElement;
        input.onclick = (e) => e.stopPropagation();
        input.onkeydown = (e) => e.stopPropagation();
        input.onchange = () => ctx.update((d) => editBeat(d, b.id, { [key]: input.value.trim() }), `beat-${key}-${b.id}`);
        return input;
      };
      const step = (by: number) => {
        const btn = iconButton(by < 0 ? "arrowLeft" : "arrowRight", by < 0 ? "−0,5 s" : "+0,5 s", () => {
          ctx.update((d) => editBeat(d, b.id, { seconds: Math.max(0.5, Math.round((b.seconds + by) * 2) / 2) }), `beat-len-${b.id}`);
          paint();
        }, { cls: "sm flat", data: { act: "beat-len" } });
        return btn;
      };
      panel.append(h("div", { class: "jm-beat-edit" }, field("title", 60), field("how", 200), field("screen", 80), h("span", { class: "jm-stepper" }, step(-0.5), h("span", {}, `${b.seconds} s`), step(0.5))));
    }
    return panel;
  };

  const paintList = () => {
    const d = ctx.draft();
    const s = d.script!;
    const lay = layoutOf(d);
    const starts = beatStarts(s);
    const colKeys = lay === "layers" ? ["when", "over", "where", "sound"] : lay === "single" ? ["time", "happens", "screen", "sound"] : lay === "scenes" ? ["scene", "sees", "hears", "screen"] : ["shot", "sees", "hears", "screen"];
    // A column with nothing in any line is not drawn: the others take its room.
    const has = {
      third: s.beats.some((b) => (lay === "layers" ? !!b.place : lay === "single" ? !!b.screen : !!b.says || b.uses.includes("narration"))),
      fourth: s.beats.some((b) => (lay === "layers" || lay === "single" ? !!b.sound : !!b.screen)),
    };
    for (const el of [cols, list]) {
      el.classList.toggle("no-third", !has.third);
      el.classList.toggle("no-fourth", !has.fourth);
    }
    cols.replaceChildren(...colKeys.filter((_, i) => (i !== 2 || has.third) && (i !== 3 || has.fourth)).map((k) => h("span", {}, t(`journey.script.col.${k}` as "journey.script.col.shot"))), h("span", {}));
    list.classList.toggle("dim", revising);
    const rows: HTMLElement[] = [];
    if (lay === "layers" && s.background) {
      const bg = s.background;
      const bgBeat: ScriptBeat = { id: "bg", title: bg.shows, seconds: bg.seconds, shows: bg.shows, how: "", uses: [], type: "camera", ...(bg.source ? { source: bg.source } : {}) };
      rows.push(h("div", { class: "jm-beat jm-beat-bg" }, h("div", { class: "jm-c1" }, beatThumb(ctx, bgBeat), h("span", { class: "jm-len" }, `${Math.round(bg.seconds)} s`)), h("div", { class: "jm-c2" }, h("b", {}, t("journey.script.background")), h("div", { class: "jm-muted" }, bg.shows))));
    }
    if (!s.beats.length) {
      rows.push(h("div", { class: "jm-empty" }, t("journey.script.empty")));
    }
    s.beats.forEach((b, i) => {
      const row = h("div", { class: `jm-beat t-${b.type}${open === b.id ? " open" : ""}`, role: "listitem", tabindex: "0", "data-act": "beat", "data-beat": b.id }, ...cells(b, i, starts, lay, s.beats[i - 1], has));
      row.onclick = (e) => {
        if (revising) return;
        if ((e.target as HTMLElement).closest("button, input, textarea, form")) return;
        openLine(b.id);
      };
      row.onkeydown = (e) => {
        if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          e.preventDefault();
          e.stopPropagation();
          if (!reorderable()) return;
          move(b.id, i + (e.key === "ArrowUp" ? -1 : 1));
        } else if (e.key === "Enter" && e.target === row) openLine(b.id);
      };
      if (open === b.id) row.append(openPanel(b));
      rows.push(row);
    });
    list.replaceChildren(...rows);
  };

  // ------------------------------------------------------------ restore and add (4, 5)
  const paintTools = () => {
    const d = ctx.draft();
    const lay = layoutOf(d);
    const els: HTMLElement[] = [];
    const add = h("button", { type: "button", class: "btn sm", "data-act": "beat-add", disabled: revising }, inlineIcon("plus", 13), t(`journey.script.add.${lay}` as "journey.script.add.sequence"));
    add.onclick = () => {
      const s = ctx.draft().script!;
      const used = new Set([...s.beats, ...ctx.draft().removedBeats].map((b) => b.id));
      let n = 1;
      while (used.has(`b${n}`)) n++;
      const id = `b${n}`;
      const last = s.beats[s.beats.length - 1];
      const starts = beatStarts(s);
      const start = last ? starts[starts.length - 1] + last.seconds : 0;
      const beat: ScriptBeat = { id, title: t("journey.script.newLine"), seconds: 3, shows: "", how: "", uses: [], type: DEFAULT_TYPE[lay], ...(s.layout !== "sequence" ? { start } : {}) };
      ctx.update((x) => ({ ...x, script: { ...x.script!, beats: [...x.script!.beats, beat], seconds: x.script!.layout === "sequence" ? Math.round((x.script!.seconds + 3) * 10) / 10 : x.script!.seconds } }));
      open = id;
      paint();
      list.querySelector(`[data-act=beat][data-beat="${id}"]`)?.scrollIntoView({ block: "nearest" });
    };
    els.push(add);
    if (d.removedBeats.length) {
      const back = h("button", { type: "button", class: "jm-link", "data-act": "beats-restore" }, h("span", {}, tn("journey.script.removed", d.removedBeats.length)), h("span", {}, t("journey.script.restore")));
      back.onclick = () => {
        const r = back.getBoundingClientRect();
        openMenu(
          r.left,
          r.bottom + 4,
          ctx.draft().removedBeats.map((b) => ({
            label: b.title,
            icon: "undo",
            run: () => {
              ctx.update((x) => syncAfter(restoreBeat(x, b.id, ctx.doc())));
              paint();
            },
          })),
        );
      };
      els.push(back);
    }
    tools.replaceChildren(...els);
  };

  // ------------------------------------------------------------ the sketch (12)
  const paintSketch = () => {
    const d = ctx.draft();
    const s = d.script!;
    const i = Math.max(0, s.beats.findIndex((b) => b.id === open));
    const b = s.beats[i];
    if (!b) {
      sketch.replaceChildren();
      return;
    }
    const [w, hh] = (value(d, "format.aspect") ?? "16:9").split(":").map(Number);
    const box = h("div", { class: "jm-sketch-box", style: `aspect-ratio:${w || 16}/${hh || 9};background:${TYPE_COLOR[b.type]}33` }, beatThumb(ctx, b, "jm-sketch-img"));
    if (b.screen) box.append(h("div", { class: "jm-sketch-text" }, b.screen));
    box.append(h("span", { class: "jm-sketch-tag", "data-tip": t("journey.script.sketchTag") }, inlineIcon("pencil", 11)));
    sketch.replaceChildren(h("div", { class: "jm-small-caps" }, t("journey.script.sketch", { n: i + 1, start: fmtClock(beatStarts(s)[i]) })), box);
  };

  // ------------------------------------------------------------ the whole video (13, 14)
  const ROWS: { id: string; field: string; icon: string; listed(d: JourneyDraft): boolean; shown?(d: JourneyDraft): string; menu(d: JourneyDraft): { label: string; run(): void }[] }[] = [
    {
      id: "cuts",
      field: "text.level",
      icon: "textLines",
      listed: (d) => value(d, "text.on") === "yes" && value(d, "text.review") === "no",
      menu: () => [
        ...["summary", "tight", "standard", "light"].map((v) => ({ label: valueLabel("text.level", v), run: () => pick("text.level", v) })),
        { label: t("journey.whole.noText"), run: () => pick("text.on", "no") },
        { label: t("journey.whole.reviewText"), run: () => (pick("text.review", "yes"), ctx.go("text")) },
      ],
    },
    {
      id: "framing",
      field: "framing.follow",
      icon: "video",
      listed: (d) => value(d, "framing.on") === "yes" && value(d, "framing.review") === "no",
      menu: () => [
        ...["speaker", "person"].map((v) => ({ label: valueLabel("framing.follow", v), run: () => pick("framing.follow", v) })),
        { label: t("journey.whole.noFraming"), run: () => pick("framing.on", "no") },
        { label: t("journey.whole.reviewFraming"), run: () => pick("framing.review", "yes") },
      ],
    },
    {
      id: "music",
      field: "music.mood",
      icon: "audio",
      listed: (d) => value(d, "music.on") === "yes" && value(d, "music.review") === "no",
      shown: (d) => [valueLabel("music.mood", value(d, "music.mood")), valueLabel("music.level", value(d, "music.level"))].filter(Boolean).join(", ") + (value(d, "music.duck") === "yes" ? `, ${t("journey.whole.ducked")}` : ""),
      menu: () => [
        ...["calm", "upbeat"].map((v) => ({ label: valueLabel("music.mood", v), run: () => pick("music.mood", v) })),
        { label: t("journey.whole.noMusic"), run: () => pick("music.on", "no") },
        { label: t("journey.whole.reviewMusic"), run: () => pick("music.review", "yes") },
      ],
    },
    {
      id: "animations",
      field: "animations.on",
      icon: "motion",
      listed: (d) => value(d, "animations.on") !== undefined,
      shown: (d) => (value(d, "animations.on") === "yes" ? (value(d, "animations.style") ?? t("journey.value.yes")) : t("journey.value.no")),
      menu: () => [
        { label: t("journey.whole.withAnimations"), run: () => pick("animations.on", "yes") },
        { label: t("journey.whole.noAnimations"), run: () => pick("animations.on", "no") },
      ],
    },
    { id: "lowerThird", field: "animations.lowerThird", icon: "layers", listed: (d) => value(d, "animations.lowerThird") !== undefined, menu: () => yesNo("animations.lowerThird") },
    { id: "broll", field: "broll.on", icon: "image", listed: (d) => value(d, "broll.on") !== undefined, menu: () => yesNo("broll.on") },
    {
      id: "voice",
      field: "voice.improve",
      icon: "audio",
      listed: (d) => value(d, "voice.improve") !== undefined,
      shown: (d) => (value(d, "voice.improve") === "yes" ? t("journey.whole.voiceClean") : t("journey.whole.voiceAsIs")),
      menu: () => [
        { label: t("journey.whole.voiceClean"), run: () => pick("voice.improve", "yes") },
        { label: t("journey.whole.voiceAsIs"), run: () => pick("voice.improve", "no") },
      ],
    },
    {
      id: "sounds",
      field: "sounds.on",
      icon: "audio",
      listed: (d) => value(d, "sounds.on") !== undefined,
      shown: (d) => (value(d, "sounds.on") === "yes" ? t("journey.whole.withSounds") : t("journey.whole.noSounds")),
      menu: () => [
        { label: t("journey.whole.withSounds"), run: () => pick("sounds.on", "yes") },
        { label: t("journey.whole.noSounds"), run: () => pick("sounds.on", "no") },
      ],
    },
    { id: "pace", field: "cuts.pace", icon: "film", listed: (d) => value(d, "cuts.pace") !== undefined && d.plan?.kind !== "talk", menu: () => ["slow", "medium", "fast"].map((v) => ({ label: valueLabel("cuts.pace", v), run: () => pick("cuts.pace", v) })) },
    { id: "duration", field: "duration", icon: "history", listed: (d) => value(d, "duration") !== undefined, shown: (d) => (Number(value(d, "text.target")) > 0 ? fmtClock(Number(value(d, "text.target"))) : valueLabel("duration", value(d, "duration"))), menu: () => DURATION_BUCKETS.map((v) => ({ label: valueLabel("duration", v), run: () => pick("duration", v) })) },
  ];
  const yesNo = (field: string) => [
    { label: t("journey.value.yes"), run: () => pick(field, "yes") },
    { label: t("journey.value.no"), run: () => pick(field, "no") },
  ];
  const pick = (field: string, v: string) => {
    ctx.update((d) => setField(d, field, v, "chose"));
    paint();
    if (RESCRIPT.has(field) && ctx.canAsk()) void askRevise({}, "");
  };

  const paintWhole = () => {
    const d = ctx.draft();
    const rows: HTMLElement[] = [];
    for (const r of ROWS) {
      if (!r.listed(d)) continue;
      const v = value(d, r.field);
      const shown = r.shown ? r.shown(d) : valueLabel(r.field, v);
      const b = h("button", { type: "button", class: "jm-whole-row", "data-act": "whole", "data-field": r.field }, inlineIcon(r.icon, 14), h("span", { class: "jm-small-caps" }, t(`journey.whole.${r.id}` as "journey.whole.cuts")), h("span", { class: "jm-whole-v" }, shown), inlineIcon("down", 12));
      b.onclick = () => {
        const rr = b.getBoundingClientRect();
        openMenu(rr.left, rr.bottom + 4, r.menu(ctx.draft()).map((m): MenuItem => ({ label: m.label, run: m.run })));
      };
      const m = sourceMark({ field: r.field, ctx, size: 12, control: b });
      const line = h("div", { class: "jm-whole-line" }, b);
      if (m) line.append(m);
      rows.push(line);
    }
    const adds: HTMLElement[] = [];
    for (const l of leftOut(d)) {
      if (!l.applicable) continue;
      const chip = h("button", { type: "button", class: "jm-chip dashed", "data-act": "whole-add", "data-step": l.id }, inlineIcon("plus", 12), t(`journey.step.${l.id}` as "journey.step.text"));
      chip.onclick = () => ctx.addStep(l.id);
      adds.push(chip);
    }
    for (const f of ["animations.on", "animations.lowerThird", "broll.on", "voice.improve", "sounds.on"]) {
      if (value(d, f) !== undefined) continue;
      const r = ROWS.find((x) => x.field === f)!;
      const chip = h("button", { type: "button", class: "jm-chip dashed", "data-act": "whole-add", "data-field": f }, inlineIcon("plus", 12), t(`journey.whole.${r.id}` as "journey.whole.cuts"));
      chip.onclick = () => pick(f, "yes");
      adds.push(chip);
    }
    whole.replaceChildren(
      h(
        "div",
        { class: "jm-card-head" },
        h("span", { class: "jm-small-caps" }, t("journey.script.whole")),
        h("span", { class: "jm-legend" }, h("span", { class: "jm-basis", style: `background:${BASIS_COLOR.memory}` }), t("journey.script.basis.memory"), h("span", { class: "jm-basis", style: `background:${BASIS_COLOR.material}` }), t("journey.script.basis.material")),
      ),
      ...rows,
      ...(adds.length ? [h("div", { class: "jm-adds" }, ...adds)] : []),
    );
  };

  const paint = () => {
    const d = ctx.draft();
    if (!d.script) return;
    paintHead();
    paintBand();
    paintList();
    paintTools();
    paintSketch();
    paintWhole();
    ctx.setFooter({ next: { ...nextSpec(ctx), disabled: !d.script.beats.length || revising } });
  };

  // The script follows the text once on entry (7.3).
  ctx.update((d) => syncAfter(d));
  const focus = ctx.takeFocus();
  open = focus ?? ctx.draft().script?.beats[0]?.id ?? null;
  paint();
  if (focus) list.querySelector(`[data-act=beat][data-beat="${CSS.escape(focus)}"]`)?.scrollIntoView({ block: "center" });
  drops.push(reorderRows(list, { row: "[data-act=beat]", grip: "[data-act=beat-drag]", scroller: main, enabled: reorderable, drop: move }));
  drops.push(
    ctx.onEvent((ev) => {
      if ((ev as { type: string }).type === "journey-draft" && !list.querySelector(".jm-dragging")) paint();
    }),
  );
  return () => {
    for (const fn of drops) fn();
  };
}

function editBeat(d: JourneyDraft, id: string, patch: Partial<ScriptBeat>): JourneyDraft {
  const s = d.script;
  if (!s) return d;
  const beats = s.beats.map((b) => (b.id === id ? { ...b, ...patch } : b));
  const seconds = s.layout === "sequence" ? sequenceSeconds(beats) : s.seconds;
  return { ...d, script: { ...s, beats, seconds } };
}

/** Moves the focused or open line one place (Alt+↑/↓ from the journey's key dispatch). */
export function nudgeBeat(ctx: JourneyCtx, by: -1 | 1): boolean {
  const row = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".jm [data-act=beat]") ?? document.querySelector<HTMLElement>(".jm [data-act=beat].open");
  const id = row?.dataset.beat;
  const s = ctx.draft().script;
  if (!id || !s) return false;
  const i = s.beats.findIndex((b) => b.id === id);
  if (i < 0) return false;
  ctx.update((d) => moveBeat(d, id, i + by));
  return true;
}

registerJourneyScreen({ id: "script", mount });
