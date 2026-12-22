/** S5. Framing: who the camera follows, shot by shot, before the build (docs/AI-JOURNEY.md 13). */
import { beatMoment, setField, value, type JourneyDraft, type ShotFraming } from "../../../../../src/core/journey-draft.js";
import type { ScriptBeat } from "../../../../../src/core/journey.js";
import { cropFor, isFraming, type ReframeFraming } from "../../../../../src/core/reframe.js";
import { ASPECT_SIZES } from "../../../../../src/schema/project.js";
import { t, tn } from "../../../../../src/i18n/index.js";
import { api, type ApiFailure } from "../../../api.js";
import { h } from "../../dom.js";
import { iconButton, inlineIcon } from "../../icons.js";
import { reframeModelPanel } from "../../reframe-model-panel.js";
import { askInput } from "../ask.js";
import { openFramingDialog } from "../framing-dialog.js";
import { seg } from "../controls.js";
import { registerJourneyScreen } from "../journey-mode.js";
import { sourceMark } from "../source-mark.js";
import { nextSpec } from "../step-footer.js";
import type { JourneyCtx } from "../types.js";

const MAX_CARDS = 12;
/** What a shot can have for itself (`ShotFraming`); each is also a field of the step. */
const LOOKS = ["framing", "smoothness", "position"] as const;
const PARALLEL = 3;
type Person = { box: [number, number, number, number]; score: number };
type Found = { people: Person[] } | { error: string; model?: boolean };

/** Kept for the journey's life (13, "results kept in memory"). */
const found = new Map<string, Found>();
const key = (asset: string, at: number) => `${asset}@${at.toFixed(2)}`;

/** The frame's size for the draft's aspect. */
function frameOf(d: JourneyDraft, fallback: { width: number; height: number }): { width: number; height: number } {
  const a = value(d, "format.aspect") as keyof typeof ASPECT_SIZES | undefined;
  return a && ASPECT_SIZES[a] ? ASPECT_SIZES[a] : fallback;
}

export interface Shot {
  beat: ScriptBeat;
  n: number;
  asset: string;
  at: number;
  source: { width: number; height: number };
}

/** The camera lines whose video needs framing (13, "Data in"). */
export function framingShots(ctx: JourneyCtx): Shot[] {
  const d = ctx.draft();
  const frame = frameOf(d, { width: 1080, height: 1920 });
  const out: Shot[] = [];
  (d.script?.beats ?? []).forEach((b, i) => {
    if (b.type !== "camera") return;
    const asset = b.words?.asset ?? b.source;
    const info = asset ? ctx.sources().get(asset) : undefined;
    if (!asset || !info || info.kind !== "video" || !info.width || !info.height) return;
    if (Math.abs(info.width / info.height - frame.width / frame.height) / (frame.width / frame.height) <= 0.02) return;
    out.push({ beat: b, n: i + 1, asset, at: beatMoment(d.script, b, info.duration), source: { width: info.width, height: info.height } });
  });
  return out;
}

function mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void {
  const { main, side } = host;
  let closed = false;
  let selected: string | null = null;
  let showAll = false;
  let modelPanel: ReturnType<typeof reframeModelPanel> | null = null;
  const head = h("div", { class: "jm-step-head" });
  const controls = h("div", { class: "jm-controls" });
  const modelLine = h("div", { class: "jm-model-line", hidden: true });
  const grid = h("div", { class: "jm-shots" });
  main.append(head, controls, modelLine, grid);
  const result = h("div", { class: "jm-result" });
  const sideControls = h("div", { class: "jm-controls" });
  side.append(h("div", { class: "jm-small-caps" }, t("journey.framing.result")), result, sideControls, h("div", { class: "jm-gap" }), askInput({ placeholder: t("journey.framing.ask"), where: { step: "framing" }, ctx }));

  const shots = () => framingShots(ctx);
  const framing = (): ReframeFraming => {
    const v = value(ctx.draft(), "framing.framing");
    return isFraming(v) ? v : "medium";
  };
  const position = () => (value(ctx.draft(), "framing.position") as "center" | "left" | "right" | undefined) ?? "center";
  const smoothness = () => (value(ctx.draft(), "framing.smoothness") as ShotFraming["smoothness"]) ?? "mid";
  /** How this shot is framed: what was set for it alone, else what counts for every shot. */
  const looks = (s: Shot) => {
    const own = ctx.draft().framing.shots[s.beat.id];
    return { framing: own?.framing ?? framing(), smoothness: own?.smoothness ?? smoothness(), position: own?.position ?? position() };
  };

  /** The chosen person of a shot: the person's pick, else the largest box. */
  const chosen = (s: Shot): Person["box"] | null => {
    const pick = ctx.draft().framing.shots[s.beat.id]?.target?.box;
    if (pick) return pick;
    const f = found.get(key(s.asset, s.at));
    if (!f || !("people" in f) || !f.people.length) return null;
    return [...f.people].sort((a, b) => (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]) - (a.box[2] - a.box[0]) * (a.box[3] - a.box[1]))[0].box;
  };
  const needsCheck = (s: Shot): boolean => {
    const f = found.get(key(s.asset, s.at));
    return !!f && "people" in f && f.people.length >= 2 && !ctx.draft().framing.shots[s.beat.id]?.checked;
  };
  const windowOf = (s: Shot) => cropFor(chosen(s), looks(s).framing, s.source, frameOf(ctx.draft(), s.source), looks(s).position, aimOf(s));
  /** Where the person put the frame of this shot, if they did. */
  function aimOf(s: Shot): { center?: true; offset?: { x: number; y: number } } {
    const f = ctx.draft().framing.shots[s.beat.id];
    return f?.center ? { center: true } : f?.offset ? { offset: f.offset } : {};
  }
  let closeDialog: (() => void) | null = null;
  /** The shot opens in its own window: the frame dragged up, down or sideways, how close, how still. */
  const adjust = (s: Shot) => {
    const f = found.get(key(s.asset, s.at));
    const d = ctx.draft();
    closeDialog?.();
    closeDialog = openFramingDialog({
      n: s.n,
      title: s.beat.title,
      asset: s.asset,
      at: s.at,
      source: s.source,
      frame: frameOf(d, s.source),
      people: f && "people" in f ? f.people.map((p) => p.box) : [],
      box: chosen(s),
      value: { shot: d.framing.shots[s.beat.id] ?? {}, ...looks(s) },
      many: shots().length > 1,
      apply: (v, all) => {
        ctx.update((x) => {
          let n = x;
          const every = { framing: framing(), smoothness: smoothness(), position: position() };
          if (all) for (const k of LOOKS) if (v[k] !== every[k]) n = setField(n, `framing.${k}`, v[k], "chose");
          // Only this shot: what is not what every shot has stays with it.
          const own = all ? {} : Object.fromEntries(LOOKS.filter((k) => v[k] !== every[k]).map((k) => [k, v[k]]));
          const next: Record<string, ShotFraming> = { ...n.framing.shots, [s.beat.id]: { ...v.shot, ...own } };
          // Every shot: the same look and place in the frame; each keeps the person it follows.
          if (all) for (const o of framingShots(ctx)) if (o.beat.id !== s.beat.id) next[o.beat.id] = { ...(next[o.beat.id]?.target ? { target: next[o.beat.id].target } : {}), ...(next[o.beat.id]?.checked ? { checked: true as const } : {}), ...(v.shot.center ? { center: true as const } : v.shot.offset ? { offset: v.shot.offset } : {}) };
          return { ...n, framing: { shots: next } };
        });
        paint();
      },
    });
  };

  // ------------------------------------------------------------ detection, three at a time
  const queue: Shot[] = [];
  let running = 0;
  const detect = (s: Shot) => {
    if (found.has(key(s.asset, s.at))) return;
    if (!queue.some((q) => q.asset === s.asset && q.at === s.at)) queue.push(s);
    pump();
  };
  const pump = () => {
    while (running < PARALLEL && queue.length) {
      const s = queue.shift()!;
      running++;
      api
        .reframeAssetDetect(s.asset, s.at)
        .then(
          (r) => found.set(key(s.asset, s.at), { people: r.people }),
          (e: ApiFailure) => found.set(key(s.asset, s.at), { error: e.message, model: e.code === "model-missing" }),
        )
        .finally(() => {
          running--;
          if (!closed) {
            paint();
            pump();
          }
        });
    }
  };

  /** The step's own controls count for every shot: what one shot had for itself gives way. */
  const set = (field: string, v: string) => {
    ctx.update((d) => {
      const n = setField(d, field, v, "chose");
      const k = LOOKS.find((x) => field === `framing.${x}`);
      return k ? { ...n, framing: { shots: Object.fromEntries(Object.entries(n.framing.shots).map(([id, s]) => [id, { ...s, [k]: undefined }])) } } : n;
    });
    paint();
  };

  const card = (s: Shot): HTMLElement => {
    const d = ctx.draft();
    const f = found.get(key(s.asset, s.at));
    const w = windowOf(s);
    const img = h("img", { class: "jm-shot-img", src: api.reframeAssetFrameUrl(s.asset, s.at), alt: "", draggable: "false" });
    const frameBox = h("div", { class: "jm-shot-frame", style: `aspect-ratio:${s.source.width}/${s.source.height}` }, img);
    img.onerror = () => frameBox.replaceChildren(h("span", { class: "jm-shot-error", "data-tip": t("journey.framing.frameError") }, inlineIcon("warning", 18)));
    frameBox.append(h("div", { class: "jm-crop", style: `left:${w.left * 100}%;top:${w.top * 100}%;width:${w.width * 100}%;height:${w.height * 100}%` }));
    const pick = d.framing.shots[s.beat.id]?.target?.box;
    // Boxes only where there is someone to choose.
    if (f && "people" in f && f.people.length > 1) {
      f.people.forEach((p, i) => {
        const [x1, y1, x2, y2] = p.box;
        const sel = pick ? pick.join() === p.box.join() : chosen(s)?.join() === p.box.join();
        const b = h(
          "button",
          { type: "button", class: `rf-box${sel ? " sel" : ""}`, "data-act": "shot-person", "data-beat": s.beat.id, "data-i": String(i), "aria-label": t("reframe.person", { n: i + 1 }), style: `left:${x1 * 100}%;top:${y1 * 100}%;width:${(x2 - x1) * 100}%;height:${(y2 - y1) * 100}%` },
          h("span", { class: "rf-tag" }, String(i + 1)),
        );
        b.onclick = (e) => {
          e.stopPropagation();
          ctx.update((x) => ({ ...x, framing: { shots: { ...x.framing.shots, [s.beat.id]: { ...x.framing.shots[s.beat.id], target: { t: s.at, box: p.box }, checked: true } } } }));
          selected = s.beat.id;
          paint();
        };
        frameBox.append(b);
      });
    }
    const top = h("div", { class: "jm-shot-head" }, h("span", { class: "jm-num" }, String(s.n)), h("span", { class: "jm-shot-title" }, s.beat.title));
    if (needsCheck(s)) {
      top.append(h("span", { class: "jm-src-guess", "data-tip": t("journey.framing.check") }, "?"));
      top.append(
        iconButton("check", t("journey.framing.ok"), () => {
          ctx.update((x) => ({ ...x, framing: { shots: { ...x.framing.shots, [s.beat.id]: { ...x.framing.shots[s.beat.id], checked: true } } } }));
          paint();
        }, { cls: "sm flat", data: { act: "shot-ok", beat: s.beat.id } }),
      );
    }
    const set_ = d.framing.shots[s.beat.id];
    if (set_?.offset || set_?.center || LOOKS.some((k) => set_?.[k])) top.append(h("span", { class: "jm-mark", "data-tip": t("journey.framing.adjusted") }, inlineIcon("move", 13)));
    top.append(
      iconButton("sliders", t("journey.framing.adjust"), () => {
        selected = s.beat.id;
        paint();
        adjust(s);
      }, { cls: "sm flat", data: { act: "shot-adjust", beat: s.beat.id } }),
    );
    const el = h("div", { class: `jm-shot${selected === s.beat.id ? " on" : ""}`, "data-act": "shot", "data-beat": s.beat.id }, top, frameBox);
    el.onclick = (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      selected = s.beat.id;
      paint();
      adjust(s);
    };
    if (f && "error" in f && !f.model) el.append(h("span", { class: "jm-shot-error", "data-tip": f.error }, inlineIcon("warning", 14)));
    return el;
  };

  const paintResult = (list: Shot[]) => {
    const s = list.find((x) => x.beat.id === selected) ?? list[0];
    if (!s) {
      result.replaceChildren();
      return;
    }
    const frame = frameOf(ctx.draft(), s.source);
    const w = windowOf(s);
    // The picture cropped to the window with CSS: the image scaled so the window fills the box.
    const img = h("img", { src: api.reframeAssetFrameUrl(s.asset, s.at), alt: "", draggable: "false", style: `position:absolute;width:${100 / w.width}%;height:${100 / w.height}%;left:${(-w.left / w.width) * 100}%;top:${(-w.top / w.height) * 100}%;max-width:none` });
    result.replaceChildren(h("div", { class: "jm-result-box", "data-act": "framing-result", style: `aspect-ratio:${frame.width}/${frame.height};--ar:${frame.width / frame.height}` }, img));
  };

  const marked = (label: string, field: string, control: HTMLElement) => {
    const row = h("div", { class: "jm-row", "data-field": field }, h("span", { class: "jm-row-label" }, label), control);
    const m = sourceMark({ field, ctx, control });
    if (m) row.append(m);
    return row;
  };

  const paint = () => {
    const d = ctx.draft();
    const list = shots();
    const toCheck = list.filter(needsCheck).length;
    const people = (s: Shot) => {
      const f = found.get(key(s.asset, s.at));
      return f && "people" in f ? f.people.length : null;
    };
    // One person at most in every shot: there is nobody to choose, only how each one is framed.
    const oneOnly = list.length > 0 && list.every((s) => people(s) !== null && people(s)! <= 1);
    head.replaceChildren(
      h("h1", { class: "jm-h1" }, oneOnly ? t("journey.framing.titleOne") : t("journey.framing.title")),
      toCheck ? h("span", { class: "jm-badge warn" }, tn("journey.framing.toCheck", toCheck)) : h("span", { class: "jm-badge ok" }, inlineIcon("check", 12), t("journey.framing.allChecked")),
    );
    const anyone = list.some((s) => {
      const f = found.get(key(s.asset, s.at));
      return f && "people" in f && f.people.length > 0;
    });
    const allKnown = list.every((s) => found.has(key(s.asset, s.at)));
    const follow = value(d, "framing.follow") ?? "person";
    const ctl: HTMLElement[] = [];
    if (allKnown && !anyone && list.length) {
      ctl.push(marked(t("journey.framing.position"), "framing.position", seg(["center", "left", "right"].map((v) => ({ value: v, label: t(`journey.value.framing.position.${v}` as "journey.value.framing.position.center") })), position(), (v) => set("framing.position", v), { act: "position" })));
    } else if (!oneOnly) {
      ctl.push(marked(t("journey.framing.follow"), "framing.follow", seg(["speaker", "person"].map((v) => ({ value: v, label: t(`journey.value.framing.follow.${v}` as "journey.value.framing.follow.speaker") })), follow, (v) => set("framing.follow", v), { act: "follow" })));
    }
    controls.hidden = !ctl.length;
    controls.replaceChildren(...ctl);
    const modelMissing = list.some((s) => {
      const f = found.get(key(s.asset, s.at));
      return f && "error" in f && f.model;
    });
    modelLine.hidden = !modelMissing;
    if (modelMissing && !modelPanel) {
      modelPanel = reframeModelPanel({ message: (text, kind) => ctx.message(text, kind === "error" ? "error" : "info") });
      modelLine.replaceChildren(modelPanel.el);
      // Once installed, detect again.
      const poll = window.setInterval(() => {
        void api.reframeModel().then((st) => {
          if (st.installed) {
            window.clearInterval(poll);
            for (const [k, v] of found) if ("error" in v && v.model) found.delete(k);
            modelPanel?.dispose();
            modelPanel = null;
            if (!closed) paint();
          }
        }, () => {});
      }, 2000);
      drops.push(() => window.clearInterval(poll));
    }
    const shown = showAll ? list : list.slice(0, MAX_CARDS);
    for (const s of shown) if (!found.has(key(s.asset, s.at))) detect(s);
    grid.replaceChildren(...shown.map(card));
    if (list.length > MAX_CARDS && !showAll) {
      const all = h("button", { type: "button", class: "jm-link", "data-act": "shots-all" }, t("journey.framing.all", { n: list.length }));
      all.onclick = () => {
        showAll = true;
        paint();
      };
      grid.append(all);
    }
    if (!list.length) grid.replaceChildren(h("div", { class: "jm-empty" }, t("journey.framing.none")));
    paintResult(list);
    const sc: HTMLElement[] = [
      marked(t("journey.framing.framing"), "framing.framing", seg(["tight", "medium", "wide"].map((v) => ({ value: v, label: t(`journey.value.framing.framing.${v}` as "journey.value.framing.framing.tight") })), framing(), (v) => set("framing.framing", v), { act: "framing" })),
      marked(
        t("journey.framing.smoothness"),
        "framing.smoothness",
        seg(["low", "mid", "high"].map((v) => ({ value: v, label: t(`journey.value.framing.smoothness.${v}` as "journey.value.framing.smoothness.low"), tip: t(`journey.framing.smoothTip.${v}` as "journey.framing.smoothTip.low") })), smoothness(), (v) => set("framing.smoothness", v), { act: "smoothness" }),
      ),
    ];
    if (follow === "speaker" && !oneOnly) sc.push(marked(t("journey.framing.transition"), "framing.transition", seg(["cut", "smooth"].map((v) => ({ value: v, label: t(`journey.value.framing.transition.${v}` as "journey.value.framing.transition.cut") })), value(d, "framing.transition") ?? "cut", (v) => set("framing.transition", v), { act: "transition" })));
    sideControls.replaceChildren(...(list.length > 1 ? [h("div", { class: "jm-small-caps" }, t("journey.framing.everyShot"))] : []), ...sc);
    ctx.setFooter({ remove: { label: t("journey.remove.framing"), tip: t("journey.remove.tip"), onClick: () => (ctx.removeStep("framing"), ctx.next()) }, next: nextSpec(ctx) });
  };

  const drops: (() => void)[] = [];
  paint();
  drops.push(
    ctx.onEvent((ev) => {
      if ((ev as { type: string }).type === "journey-draft") paint();
    }),
  );
  return () => {
    closed = true;
    closeDialog?.();
    queue.length = 0;
    modelPanel?.dispose();
    for (const fn of drops) fn();
  };
}

registerJourneyScreen({ id: "framing", mount });
