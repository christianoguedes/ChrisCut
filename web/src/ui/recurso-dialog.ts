/**
 * "Comes with…": the dialog of a library file or folder. Tags and a
 * description (files), a note (folders), and what a clip made from it gets
 * (its own preset; src/core/resource-preset.ts): each effect is a switch line
 * whose controls show only while on. A value inherited from a parent folder
 * shows with a folder mark; changing it makes it the item's own, switching it
 * off writes `null` (off here, even if the folder has it). "Copy from clip"
 * takes the selected clip's settings (`presetFromClip`). Nothing is explained
 * on screen: every explanation is a tooltip.
 */
import { api } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";
import { section } from "./inspector.js";
import { presetChain, presetFromClip, resolvePreset, PLACE_ANCHORS, type PlaceAnchor, type ResolvedPreset, type ResourcePreset } from "../../../src/core/resource-preset.js";
import { flatFolders, flatItems } from "../../../src/core/resources-text.js";
import type { RecursoFolder, RecursoItem, RecursosState } from "../../../src/server/types.js";
import { CHROMA_PRESETS, frameSize, isAnimationAsset } from "../../../src/schema/project.js";
import { t, type MessageKey } from "../../../src/i18n/index.js";

/** The localised names of what a preset gives (the list's badge tooltip). */
export function presetLabels(p: ResolvedPreset | ResourcePreset): string[] {
  const out: string[] = [];
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  if (p.chromaKey) out.push(`${t("recursos.pChroma")} ${p.chromaKey.color ?? "green"}`);
  if (p.fit) out.push(`${t("recursos.pFit")}: ${t(FIT_LABEL[p.fit])}`);
  if (p.place) out.push(`${t("recursos.pPlace")}: ${p.place.anchor ?? "center"}${p.place.width ? `, ${pct(p.place.width)}` : ""}`);
  if (p.opacity !== undefined && p.opacity !== null) out.push(`${t("recursos.pOpacity")} ${pct(p.opacity)}`);
  if (p.duration) out.push(`${t("recursos.pDuration")} ${p.duration}s`);
  if (p.audio?.volume !== undefined) out.push(`${t("recursos.pVolume")} ${pct(p.audio.volume)}`);
  if (p.audio?.duck) out.push(t("recursos.pDuck"));
  if (p.audio?.muted) out.push(t("recursos.pk.muted"));
  if (p.fadeIn) out.push(`${t("recursos.pFadeIn")} ${p.fadeIn}s`);
  if (p.fadeOut) out.push(`${t("recursos.pFadeOut")} ${p.fadeOut}s`);
  for (const k of EXTRA_KEYS) if (has(p, k)) out.push(t(`recursos.pk.${k}` as MessageKey));
  return out;
}

const FIT_LABEL = { contain: "recursos.fitContain", cover: "recursos.fitCover", fill: "recursos.fitFill", none: "recursos.fitNone" } as const;
/** Keys the dialog has no row for: shown as removable chips, kept untouched on save. */
const EXTRA_KEYS = ["rotation", "speed", "crop", "backdrop", "cutout", "role", "variables"] as const;
const has = (p: ResourcePreset | ResolvedPreset, k: string) => (p as Record<string, unknown>)[k] !== undefined && (p as Record<string, unknown>)[k] !== null;

/** The editor's default when a row is switched on with nothing inherited. */
const DEFAULTS: ResourcePreset = {
  chromaKey: { color: "green", similarity: 0.15, blend: 0.08 },
  fit: "cover",
  place: { anchor: "top-right", width: 0.22, margin: 0.04 },
  opacity: 1,
  duration: 5,
  fadeIn: 1,
  fadeOut: 1,
};

type Kind = "video" | "image" | "audio" | "animation" | "folder";

export interface RecursoDialogEnv {
  store: EditorStore;
  state: RecursosState;
  reload(): Promise<void>;
  message(text: string, kind?: "error" | "warn" | "info"): void;
}

/** A switch line: label (with marks), switch; the controls under it only while on. */
function switchRow(label: string, on: boolean, change: (on: boolean) => void, marks: (HTMLElement | null)[], controls: () => (HTMLElement | null)[], act: string): HTMLElement {
  const input = h("input", { type: "checkbox", checked: on, "data-act": act, "aria-label": label });
  input.addEventListener("change", () => change(input.checked));
  const head = h("div", { class: "fx-head" }, h("span", { class: "fx-label" }, label), ...marks.filter(Boolean), h("label", { class: "sw" }, input, h("i", {})));
  const body = on ? controls().filter(Boolean) : [];
  return h("div", { class: `fx rec-p${on ? " on" : ""}`, "data-key": act }, head, body.length ? h("div", { class: "fx-body" }, ...(body as HTMLElement[])) : null);
}

function numberInput(value: number, o: { min: number; max: number; step: number; scale?: number; suffix?: string; label: string }, set: (v: number) => void): HTMLElement {
  const k = o.scale ?? 1;
  const input = h("input", { type: "number", min: o.min, max: o.max, step: o.step, value: String(Number((value * k).toFixed(3))), "aria-label": o.label });
  input.addEventListener("change", () => {
    const v = Number(input.value);
    if (Number.isFinite(v)) set(Math.min(o.max, Math.max(o.min, v)) / k);
  });
  return h("label", { class: "rec-num" }, h("span", {}, o.label), input, o.suffix ? h("span", { class: "unit" }, o.suffix) : null);
}

export function openRecursoDialog(target: { item: RecursoItem } | { folder: RecursoFolder }, env: RecursoDialogEnv): void {
  const item = "item" in target ? target.item : undefined;
  const folder = "folder" in target ? target.folder : undefined;
  const path = item ? item.path : folder!.path;
  const kind: Kind = item ? (item.kind ?? "video") : "folder";
  const isAudio = kind === "audio";
  const picture = kind === "video" || kind === "image" || kind === "animation" || kind === "folder";
  const sound = kind === "audio" || (kind === "video" && item?.hasAudio !== false) || kind === "folder";
  // What the folders above give (the item's own preset excluded).
  const folders = flatFolders(env.state.root);
  const folderPreset = (p: string) => folders.find((f) => f.path === p)?.own;
  const chain = presetChain(path, folderPreset, undefined, kind === "folder").slice(0, -1);
  const inh = resolvePreset(chain, item?.name);
  const fromWhich = (key: keyof ResourcePreset): string => {
    const parts = path.split("/");
    const above = parts.slice(0, -1);
    for (let i = above.length; i >= 0; i--) {
      const p = above.slice(0, i).join("/");
      const own = folderPreset(p);
      if (own && has(own, key)) return p ? p.split("/").pop()! : env.state.root.name;
    }
    return env.state.root.name;
  };

  let own: ResourcePreset = structuredClone((item ? item.own : folder!.own) ?? {});
  let tags = [...(item?.tags ?? [])];
  const desc = h("input", { type: "text", class: "rec-desc", maxLength: 300, value: item?.description ?? "", "aria-label": t("recursos.description") });
  const note = h("input", { type: "text", class: "rec-note", maxLength: 200, value: folder?.note ?? "", "aria-label": t("recursos.note") });
  const audioItems = flatItems(env.state.root).filter((x) => x.kind === "audio" && x.path !== path);
  let withPath = item?.with ?? "";

  const dlg = h("dialog", { class: "rec-dialog" });
  const rowsHost = h("div", { class: "rec-rows" });

  /** The value a row shows: own, else inherited (null = off here). */
  const value = <K extends keyof ResourcePreset>(k: K): { v: NonNullable<ResourcePreset[K]> | undefined; inherited: boolean } => {
    if (own[k] === null) return { v: undefined, inherited: false };
    if (own[k] !== undefined) return { v: own[k] as NonNullable<ResourcePreset[K]>, inherited: false };
    const iv = (inh as ResourcePreset)[k];
    return { v: (iv ?? undefined) as NonNullable<ResourcePreset[K]> | undefined, inherited: iv !== undefined && iv !== null };
  };
  const set = <K extends keyof ResourcePreset>(k: K, v: ResourcePreset[K]) => {
    own = { ...own, [k]: v };
    draw();
  };
  const toggle = <K extends keyof ResourcePreset>(k: K, on: boolean, def: ResourcePreset[K]) => {
    if (on) set(k, (value(k).v ?? def) as ResourcePreset[K]);
    else if ((inh as ResourcePreset)[k] !== undefined) set(k, null as ResourcePreset[K]);
    else {
      const next = { ...own };
      delete next[k];
      own = next;
      draw();
    }
  };
  const badge = (k: keyof ResourcePreset) => (value(k).inherited ? inlineIcon("folder", 12, t("recursos.fromFolder", { folder: fromWhich(k) })) : null);

  const chromaRow = () => {
    const { v } = value("chromaKey");
    const ck = { ...DEFAULTS.chromaKey!, ...(v ?? {}) };
    const color = ck.color ?? "green";
    const hex = (CHROMA_PRESETS as Record<string, string>)[color] ?? color;
    const named = color in CHROMA_PRESETS ? color : "custom";
    const sel = h(
      "select",
      { "aria-label": t("recursos.pChroma") },
      ...(["green", "blue", "magenta", "custom"] as const).map((c) =>
        h("option", { value: c, selected: c === named }, t(c === "custom" ? "recursos.colorCustom" : c === "green" ? "recursos.colorGreen" : c === "blue" ? "recursos.colorBlue" : "recursos.colorMagenta")),
      ),
    );
    const picker = h("input", { type: "color", value: hex.toLowerCase(), "aria-label": t("recursos.colorCustom") });
    sel.addEventListener("change", () => set("chromaKey", { ...ck, color: sel.value === "custom" ? picker.value.toUpperCase() : sel.value }));
    picker.addEventListener("change", () => set("chromaKey", { ...ck, color: picker.value.toUpperCase() }));
    const measure = item && (kind === "video" || kind === "image")
      ? iconButton("eyedropper", t("recursos.measureTip"), async () => {
          try {
            const r = await api.recursosDetect(path);
            if (!r.chroma) env.message(t("recursos.measureNone"), "info");
            else set("chromaKey", { ...ck, color: r.chroma.color });
          } catch (e) {
            env.message((e as Error).message, "error");
          }
        }, { cls: "sm flat rec-measure" })
      : null;
    return switchRow(t("recursos.pChroma"), !!v, (on) => toggle("chromaKey", on, DEFAULTS.chromaKey), [badge("chromaKey")], () => [
      h("div", { class: "rec-line" }, sel, picker, measure),
      numberInput(ck.similarity ?? 0.15, { min: 1, max: 100, step: 1, scale: 100, suffix: "%", label: t("recursos.pSimilarity") }, (x) => set("chromaKey", { ...ck, similarity: Math.max(0.01, x) })),
      numberInput(ck.blend ?? 0.08, { min: 0, max: 100, step: 1, scale: 100, suffix: "%", label: t("recursos.pBlend") }, (x) => set("chromaKey", { ...ck, blend: x })),
    ], "chromaKey");
  };
  const fitRow = () => {
    const { v } = value("fit");
    const sel = h("select", { "aria-label": t("recursos.pFit") }, ...(["contain", "cover", "fill", "none"] as const).map((f) => h("option", { value: f, selected: f === (v ?? "cover") }, t(FIT_LABEL[f]))));
    sel.addEventListener("change", () => set("fit", sel.value as ResourcePreset["fit"]));
    return switchRow(t("recursos.pFit"), !!v, (on) => {
      // Fit and a size exclude each other.
      if (on && value("place").v?.width !== undefined) own = { ...own, place: (inh as ResourcePreset).place ? null : undefined };
      toggle("fit", on, DEFAULTS.fit);
    }, [badge("fit")], () => [sel], "fit");
  };
  const placeRow = () => {
    const { v } = value("place");
    const pl = { anchor: "top-right" as PlaceAnchor, margin: 0.04, ...(v ?? {}) };
    const grid = h(
      "div",
      { class: "rec-anchors" },
      ...PLACE_ANCHORS.map((a) => h("button", { type: "button", class: `rec-anchor${pl.anchor === a ? " on" : ""}`, "data-anchor": a, "aria-label": a, onclick: () => set("place", { ...pl, anchor: a }) })),
    );
    return switchRow(t("recursos.pPlace"), !!v, (on) => {
      if (on && value("fit").v) own = { ...own, fit: (inh as ResourcePreset).fit ? null : undefined };
      toggle("place", on, DEFAULTS.place);
    }, [badge("place")], () => [
      grid,
      numberInput(pl.width ?? 0.22, { min: 1, max: 200, step: 1, scale: 100, suffix: "%", label: t("recursos.pWidth") }, (x) => set("place", { ...pl, width: Math.max(0.01, x) })),
      numberInput(pl.margin ?? 0.04, { min: 0, max: 45, step: 0.5, scale: 100, suffix: "%", label: t("recursos.pMargin") }, (x) => set("place", { ...pl, margin: x })),
    ], "place");
  };
  const opacityRow = () => {
    const { v } = value("opacity");
    return switchRow(t("recursos.pOpacity"), v !== undefined, (on) => toggle("opacity", on, DEFAULTS.opacity), [badge("opacity")], () => [
      numberInput(v ?? 1, { min: 0, max: 100, step: 1, scale: 100, suffix: "%", label: t("recursos.pOpacity") }, (x) => set("opacity", x)),
    ], "opacity");
  };
  const durationRow = () => {
    const { v } = value("duration");
    return switchRow(t("recursos.pDuration"), v !== undefined, (on) => toggle("duration", on, DEFAULTS.duration), [badge("duration")], () => [
      numberInput(v ?? 5, { min: 0.1, max: 3600, step: 0.1, suffix: "s", label: t("recursos.pDuration") }, (x) => set("duration", x)),
    ], "duration");
  };
  // Volume and ducking share the preset's `audio` object.
  const audioOf = () => value("audio").v ?? {};
  const setAudio = (patch: Partial<NonNullable<ResourcePreset["audio"]>>, drop?: "volume" | "duck") => {
    const next = { ...audioOf(), ...patch };
    if (drop) delete next[drop];
    if (!Object.keys(next).length) {
      if ((inh as ResourcePreset).audio) set("audio", null);
      else {
        const o2 = { ...own };
        delete o2.audio;
        own = o2;
        draw();
      }
    } else set("audio", next);
  };
  const volumeRow = () => {
    const a = audioOf();
    return switchRow(t("recursos.pVolume"), a.volume !== undefined, (on) => (on ? setAudio({ volume: 1 }) : setAudio({}, "volume")), [badge("audio")], () => [
      numberInput(a.volume ?? 1, { min: 0, max: 400, step: 1, scale: 100, suffix: "%", label: t("recursos.pVolume") }, (x) => setAudio({ volume: x })),
    ], "volume");
  };
  const duckRow = () => {
    const a = audioOf();
    return switchRow(t("recursos.pDuck"), !!a.duck, (on) => (on ? setAudio({ duck: true }) : setAudio({}, "duck")), [badge("audio")], () => [], "duck");
  };
  const fadeRow = (k: "fadeIn" | "fadeOut") => {
    const { v } = value(k);
    const label = t(k === "fadeIn" ? "recursos.pFadeIn" : "recursos.pFadeOut");
    return switchRow(label, v !== undefined, (on) => toggle(k, on, 1), [badge(k)], () => [numberInput(v ?? 1, { min: 0.1, max: 30, step: 0.1, suffix: "s", label }, (x) => set(k, x))], k);
  };
  const roleRow = () => {
    const { v } = value("role");
    return switchRow(t("recursos.pRole"), !!v, (on) => toggle("role", on, "tarja"), [badge("role")], () => [], "role");
  };
  const withRow = () => {
    const sel = h("select", { class: "rec-with", "aria-label": t("recursos.pWith") }, h("option", { value: "" }, "—"), ...audioItems.map((a) => h("option", { value: a.path, selected: a.path === withPath }, a.path)));
    sel.addEventListener("change", () => (withPath = sel.value));
    return h("div", { class: "fx rec-p on", "data-key": "with" }, h("div", { class: "fx-head" }, h("span", { class: "fx-label" }, t("recursos.pWith")), sel));
  };
  const variablesBox = () => {
    const vars = item?.variables ?? [];
    if (!vars.length) return null;
    const cur = (value("variables").v ?? {}) as Record<string, string | number | boolean>;
    return section(
      t("inspector.vars"),
      ...vars.map((vr) => {
        const input = h("input", { type: "text", value: String(cur[vr.name] ?? ""), placeholder: vr.value, "aria-label": vr.name, "data-var": vr.name });
        input.addEventListener("change", () => {
          const next = { ...cur };
          if (input.value) next[vr.name] = input.value;
          else delete next[vr.name];
          set("variables", Object.keys(next).length ? next : undefined);
        });
        return h("label", { class: "rec-num" }, h("span", {}, vr.name), input);
      }),
    );
  };
  const extraChips = () => {
    const keys = EXTRA_KEYS.filter((k) => has(own, k) && !(kind === "animation" && (k === "role" || k === "variables")));
    if (!keys.length) return null;
    return h(
      "div",
      { class: "rec-extra" },
      ...keys.map((k) =>
        h("span", { class: "rec-chip", "data-key": k }, t(`recursos.pk.${k}` as MessageKey), iconButton("close", t("common.close"), () => {
          const next = { ...own };
          delete next[k];
          own = next;
          draw();
        }, { cls: "sm flat" })),
      ),
    );
  };

  function draw(): void {
    const rows: (HTMLElement | null)[] = [];
    if (picture && !isAudio && kind !== "animation") rows.push(chromaRow(), fitRow(), placeRow());
    if (kind === "animation") rows.push(placeRow(), roleRow());
    if (picture && !isAudio) rows.push(opacityRow());
    if (kind === "image" || kind === "folder") rows.push(durationRow());
    if (sound) rows.push(volumeRow(), duckRow());
    rows.push(fadeRow("fadeIn"), fadeRow("fadeOut"));
    if (item && (kind === "video" || kind === "image" || kind === "animation")) rows.push(withRow());
    rows.push(extraChips(), variablesBox());
    rowsHost.replaceChildren(...rows.filter((x): x is HTMLElement => !!x));
  }

  // Tags: Enter or a comma makes a chip.
  const tagBox = h("div", { class: "rec-tags" });
  const tagInput = h("input", { type: "text", class: "rec-tag-input", "aria-label": t("recursos.tags") });
  const drawTags = () => {
    tagBox.replaceChildren(
      ...tags.map((tg, i) =>
        h("span", { class: "rec-chip" }, tg, iconButton("close", t("common.close"), () => {
          tags = tags.filter((_, j) => j !== i);
          drawTags();
        }, { cls: "sm flat" })),
      ),
      tagInput,
    );
  };
  const commitTag = () => {
    for (const part of tagInput.value.split(",")) {
      const tg = part.trim();
      if (tg && !tags.some((x) => x.toLowerCase() === tg.toLowerCase())) tags.push(tg.slice(0, 40));
    }
    tagInput.value = "";
    drawTags();
    tagInput.focus();
  };
  tagInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commitTag();
    }
  });

  // Copy from clip: the selected clip's settings.
  const selClip = () => {
    const s = env.store.selection;
    return s?.kind === "clip" ? env.store.project.clips.find((c) => c.id === s.id) : undefined;
  };
  const copy = h(
    "button",
    {
      class: "btn sm rec-copy",
      "data-tip": t("recursos.copyFromClipTip"),
      disabled: !selClip(),
      onclick: () => {
        const c = selClip();
        if (!c) return;
        const asset = env.store.project.assets.find((a) => a.id === c.asset);
        const info = env.store.media[c.asset];
        const k = isAnimationAsset(asset) ? "animation" : info?.kind === "image" || info?.kind === "audio" ? info.kind : "video";
        const p = presetFromClip(c, { source: { width: info?.width ?? 0, height: info?.height ?? 0 }, frame: frameSize(env.store.project), kind: k });
        // What the clip has replaces the rows; what it does not have stays off here (so nothing inherited sneaks in).
        own = { ...p };
        draw();
      },
    },
    t("recursos.copyFromClip"),
  );

  const save = h(
    "button",
    {
      class: "btn primary sm rec-save",
      onclick: async () => {
        if (tagInput.value.trim()) commitTag();
        const clean: ResourcePreset = {};
        for (const [k, v] of Object.entries(own)) if (v !== undefined) (clean as Record<string, unknown>)[k] = v;
        try {
          await api.recursosMeta(path, item
            ? { tags, description: desc.value.trim() || null, preset: Object.keys(clean).length ? clean : null, with: withPath || null }
            : { note: note.value.trim() || null, preset: Object.keys(clean).length ? clean : null });
          dlg.close();
          await env.reload();
        } catch (e) {
          env.message((e as Error).message, "error");
        }
      },
    },
    t("recursos.save"),
  );

  const thumb = item ? (document.querySelector<HTMLElement>(`.rec-item[data-path="${CSS.escape(path)}"] .rec-thumb`)?.cloneNode(true) as HTMLElement | null) : null;
  dlg.append(
    h("header", {}, h("h2", {}, item ? item.name : folder!.name || env.state.root.name), iconButton("close", t("common.close"), () => dlg.close(), { cls: "flat" })),
    h(
      "div",
      { class: "body" },
      item
        ? h("div", { class: "rec-meta-fields" }, thumb, h("div", { class: "rec-fields" }, h("label", {}, h("span", {}, t("recursos.tags")), tagBox), h("label", {}, h("span", {}, t("recursos.description")), desc)))
        : h("div", { class: "rec-fields" }, h("label", {}, h("span", {}, t("recursos.note")), note)),
      section([t("recursos.comesWith"), t("recursos.comesWithTip")], rowsHost),
    ),
    h("footer", {}, copy, h("span", { class: "spacer" }), h("button", { class: "btn sm", onclick: () => dlg.close() }, t("common.cancel")), save),
  );
  drawTags();
  draw();
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
