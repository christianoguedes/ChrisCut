/** S7. Music: the track chosen by listening, and how it sits under the voice (docs/AI-JOURNEY.md 15). */
import { DUCK_DEFAULTS, duckDepthAt, duckSpans, mergeSpans } from "../../../../../src/core/ducking.js";
import { beatStarts, setField, value, type MusicTrack } from "../../../../../src/core/journey-draft.js";
import type { CatalogTrack, RecursoItem } from "../../../../../src/server/types.js";
import { t } from "../../../../../src/i18n/index.js";
import { api, type BeatsView } from "../../../api.js";
import { spinner } from "../../ai-busy.js";
import { h } from "../../dom.js";
import { icon, iconButton, inlineIcon } from "../../icons.js";
import { player } from "../../player.js";
import { fmtClock } from "../../script-view.js";
import { askInput } from "../ask.js";
import { seg, switchEl } from "../controls.js";
import { registerJourneyScreen } from "../journey-mode.js";
import { sourceMark } from "../source-mark.js";
import { nextSpec } from "../step-footer.js";
import type { JourneyCtx } from "../types.js";

/** The catalog's mood for each journey mood (incompetech's "feel"). */
const CATALOG_MOOD = { calm: "Calming", upbeat: "Uplifting" } as const;
const LEVEL_GAIN = { low: 0.12, medium: 0.25, high: 0.45 } as const;
const SVG = "http://www.w3.org/2000/svg";
const BEAT_FIRM = 0.5;

function mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void {
  const { main, side } = host;
  let closed = false;
  let search = "";
  let own: RecursoItem[] | null = null;
  let catalog: CatalogTrack[] | null = null;
  let catalogError: string | null = null;
  let page = 1;
  let pages = 1;
  let searchTimer = 0;
  const beats = new Map<string, BeatsView>();
  /** The list on screen: the person's own files, or the catalog's calm or upbeat tracks. */
  let tab: "own" | "calm" | "upbeat" | null = null;
  const head = h("div", { class: "jm-step-head" });
  const bar = h("div", { class: "jm-controls" });
  const lists = h("div", { class: "jm-tracks" });
  const strip = h("div", { class: "jm-inedit" });
  const picked = h("div", { class: "jm-picked" });
  const current = h("section", { class: "jm-music-now" }, h("div", { class: "jm-small-caps" }, t("journey.music.current")), picked);
  const options = h("section", { class: "jm-music-list" }, h("div", { class: "jm-small-caps" }, t("journey.music.options")), bar, lists);
  main.append(head, current, options, strip);
  const mix = h("div", { class: "jm-card" });
  side.append(mix, h("div", { class: "jm-gap" }), askInput({ placeholder: t("journey.music.ask"), where: { step: "music" }, ctx }));

  const mood = () => (value(ctx.draft(), "music.mood") as "calm" | "upbeat" | undefined) ?? "calm";
  const musicOn = () => value(ctx.draft(), "music.on") !== "no";
  const scriptSeconds = () => ctx.draft().script?.seconds ?? 0;
  const voiced = () => (ctx.draft().script?.beats ?? []).some((b) => !!b.says);

  /** Opens on what is decided: the chosen track's list, the person's files when the plan prefers them, else the mood. */
  const shownTab = (): "own" | "calm" | "upbeat" => {
    if (tab) return tab;
    const tr = chosen();
    if (tr ? tr.from === "own" : value(ctx.draft(), "music.source") === "own" && own?.length !== 0) return "own";
    return mood();
  };
  const loadOwn = async () => {
    try {
      const r = await api.recursos();
      own = r.categories.find((c) => c.id === "musicas")?.items.filter((i) => i.kind === "audio") ?? [];
    } catch {
      own = [];
    }
    if (!closed) paint();
  };
  const loadCatalog = async (more = false) => {
    catalogError = null;
    if (!more) page = 1;
    try {
      const r = await api.catalogSearch({ provider: "incompetech", mood: CATALOG_MOOD[mood()], q: search, commercial: true, page });
      catalog = more ? [...(catalog ?? []), ...r.tracks] : r.tracks;
      pages = r.pages;
    } catch (e) {
      catalogError = (e as Error).message;
    }
    if (!closed) paint();
  };

  const trackKey = (tr: MusicTrack) => `${tr.from}:${tr.id}`;
  const chosen = () => ctx.draft().music.track;
  const beatsOf = (tr: MusicTrack | undefined) => (tr ? beats.get(trackKey(tr)) : undefined);
  const firm = (b: BeatsView | undefined) => !!b && !("none" in b) && b.confidence >= BEAT_FIRM;

  const fetchBeats = async (tr: MusicTrack) => {
    const k = trackKey(tr);
    if (beats.has(k)) return;
    try {
      let b: BeatsView;
      if (tr.from === "catalog") b = await api.catalogBeats(tr.id);
      else {
        const asset = ctx.store.project.assets.find((a) => a.path.replace(/\\/g, "/").endsWith(tr.id)) ?? null;
        const id = asset?.id ?? (await api.recursosImport(tr.id)).assetId;
        b = await api.beats(id);
      }
      beats.set(k, b);
    } catch {
      beats.set(k, { none: true });
    }
    if (!closed) paint();
  };

  const choose = (tr: MusicTrack) => {
    ctx.update((d) => ({ ...setField(setField(d, "music.track", trackKey(tr), "chose"), "music.source", tr.from, "chose"), music: { track: tr } }));
    paint();
    void fetchBeats(tr);
  };

  const row = (tr: MusicTrack, url: string, meta: string, extra: HTMLElement[]): HTMLElement => {
    const k = trackKey(tr);
    const on = chosen() && trackKey(chosen()!) === k;
    const play = h("button", { type: "button", class: "ib sm", "data-act": "track-play", "aria-label": t("journey.music.listen") });
    play.innerHTML = icon(player.playing(k) ? "pause" : "play", 13);
    play.onclick = (e) => {
      e.stopPropagation();
      player.toggle(k, url, tr.title);
    };
    const marks: HTMLElement[] = [];
    if (on) {
      const m = sourceMark({ field: "music.track", ctx, size: 12 });
      if (m) marks.push(m);
    }
    if (tr.seconds && tr.seconds < scriptSeconds()) marks.push(h("span", { class: "jm-mark", "data-tip": t("journey.music.repeats") }, inlineIcon("refresh", 12)));
    const b = beats.get(k);
    if (b && !firm(b)) marks.push(h("span", { class: "jm-tag" }, t("journey.music.noBeat")));
    const el = h("div", { class: `jm-track${on ? " on" : ""}`, role: "button", tabindex: "0", "aria-pressed": String(!!on), "data-act": "track", "data-from": tr.from, "data-id": tr.id }, play, h("span", { class: "jm-track-title" }, tr.title), h("span", { class: "jm-muted" }, meta), ...marks, ...extra);
    // The whole row picks the track: it shows in the strip above the list.
    el.onclick = () => {
      if (!on) choose(tr);
    };
    el.onkeydown = (e) => {
      if (e.target !== el || (e.key !== "Enter" && e.key !== " ") || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      if (!on) choose(tr);
    };
    return el;
  };

  /** The track in use, whatever list is open; without one it says so, and who picks it. */
  const paintPicked = () => {
    const tr = musicOn() ? chosen() : undefined;
    picked.classList.toggle("none", !tr);
    if (!musicOn()) return picked.replaceChildren(inlineIcon("mute", 16), h("b", {}, t("journey.music.off")));
    if (!tr) return picked.replaceChildren(inlineIcon("mute", 16), h("b", {}, t("journey.music.unpicked")), h("span", { class: "jm-muted" }, t("journey.music.unpickedSub")));
    const k = trackKey(tr);
    const play = iconButton(player.playing(k) ? "pause" : "play", t("journey.music.listen"), () => player.toggle(k, tr.from === "own" ? api.recursoUrl(tr.id) : api.catalogPreviewUrl(tr.id), tr.title), { cls: "sm", data: { act: "picked-play" } });
    const drop = iconButton("close", t("journey.music.unpick"), () => {
      ctx.update((d) => {
        const { "music.track": _t, ...fields } = d.fields;
        return { ...d, fields, music: {} };
      });
      paint();
    }, { cls: "sm flat", data: { act: "track-unpick" } });
    picked.replaceChildren(play, h("b", {}, tr.title), h("span", { class: "jm-muted" }, tr.seconds ? fmtClock(tr.seconds) : ""), h("span", { class: "jm-gap" }), drop);
  };

  const paintLists = () => {
    paintPicked();
    const at = shownTab();
    lists.hidden = !musicOn();
    if (!musicOn()) return lists.replaceChildren();
    const q = search.trim().toLowerCase();
    const els: HTMLElement[] = [];
    const mine = (own ?? []).filter((i) => !q || i.name.toLowerCase().includes(q));
    if (at === "own") {
      if (own === null) els.push(h("div", { class: "jm-busy-line" }, spinner(14)));
      else if (!mine.length) els.push(h("div", { class: "jm-empty" }, own.length ? t("common.nothingFound") : t("journey.music.ownEmpty")));
      for (const i of mine) {
        const tr: MusicTrack = { from: "own", id: i.path, title: i.name, seconds: i.duration ?? 0, ...(i.credit ? { credit: i.credit } : {}) };
        const extra = i.license ? [h("span", { class: "jm-tag", ...(i.credit ? { "data-tip": i.credit } : {}) }, i.license)] : [];
        els.push(row(tr, api.recursoUrl(i.path), i.duration ? fmtClock(i.duration) : "", extra));
      }
      return lists.replaceChildren(...els);
    }
    if (catalogError) {
      const retry = h("button", { type: "button", class: "btn sm", "data-act": "catalog-retry" }, t("journey.retry"));
      retry.onclick = () => void loadCatalog();
      els.push(h("div", { class: "jm-error" }, inlineIcon("warning", 14), h("span", {}, catalogError), retry));
    } else if (!catalog) els.push(h("div", { class: "jm-busy-line" }, spinner(14)));
    else {
      for (const c of catalog) {
        const tr: MusicTrack = { from: "catalog", id: c.id, title: c.title, seconds: c.duration, ...(c.bpm ? { bpm: c.bpm } : {}), credit: c.credit };
        const meta = [fmtClock(c.duration), c.bpm ? `${c.bpm} bpm` : "", c.genres[0] ?? ""].filter(Boolean).join(" · ");
        const extra = [h("span", { class: "jm-tag", "data-tip": c.credit }, c.license.replace(/^Creative Commons\s*/i, "CC "))];
        if (!c.commercial) extra.push(h("span", { class: "jm-tag red" }, "NC"));
        els.push(row(tr, api.catalogPreviewUrl(c.id), meta, extra));
      }
      if (page < pages) {
        const more = h("button", { type: "button", class: "jm-link", "data-act": "catalog-more" }, t("journey.music.more"));
        more.onclick = () => {
          page++;
          void loadCatalog(true);
        };
        els.push(more);
      }
    }
    lists.replaceChildren(...els);
  };

  /** "In the edit" (6): voice blocks, the music band (level, ducking, fade) and the cuts, over the script's length. */
  const paintStrip = () => {
    const d = ctx.draft();
    const s = d.script;
    const total = Math.max(1, s?.layout === "layers" ? (s.background?.seconds ?? s.seconds) : (s?.seconds ?? 1));
    const W = 600;
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} 60`);
    svg.setAttribute("preserveAspectRatio", "none");
    svg.classList.add("jm-inedit-svg");
    const x = (sec: number) => (sec / total) * W;
    const starts = s ? beatStarts(s) : [];
    const speech = mergeSpans((s?.beats ?? []).map((b, i) => ({ start: starts[i], end: starts[i] + b.seconds, says: !!b.says })).filter((b) => b.says).map((b): [number, number] => [b.start, b.end]));
    for (const [a, b] of speech) {
      const r = document.createElementNS(SVG, "rect");
      Object.entries({ x: x(a), y: 2, width: Math.max(1, x(b) - x(a)), height: 14, class: "jm-ie-voice" }).forEach(([k, v]) => r.setAttribute(k, String(v)));
      svg.append(r);
    }
    const level = LEVEL_GAIN[(value(d, "music.level") as keyof typeof LEVEL_GAIN) ?? "medium"] ?? 0.25;
    const duck = value(d, "music.duck") === "yes";
    const fade = value(d, "music.fadeOut") !== "no";
    const spans = duck ? duckSpans(speech, DUCK_DEFAULTS) : [];
    const pts: string[] = [];
    const N = 120;
    for (let i = 0; i <= N; i++) {
      const tt = (i / N) * total;
      let g = level * (duck ? duckDepthAt(spans, tt, DUCK_DEFAULTS) : 1);
      if (fade && tt > total - 2) g *= Math.max(0, (total - tt) / 2);
      pts.push(`${x(tt)},${56 - (g / 0.5) * 30}`);
    }
    const path = document.createElementNS(SVG, "polygon");
    path.setAttribute("points", `0,56 ${pts.join(" ")} ${W},56`);
    path.setAttribute("class", "jm-ie-music");
    svg.append(path);
    for (const st of starts) {
      const l = document.createElementNS(SVG, "line");
      Object.entries({ x1: x(st), x2: x(st), y1: 18, y2: 58, class: "jm-ie-cut" }).forEach(([k, v]) => l.setAttribute(k, String(v)));
      svg.append(l);
    }
    const b = beatsOf(chosen());
    if (b && !("none" in b)) {
      for (const bt of b.beats) {
        if (bt > total) break;
        const l = document.createElementNS(SVG, "line");
        Object.entries({ x1: x(bt), x2: x(bt), y1: 50, y2: 58, class: "jm-ie-beat" }).forEach(([k, v]) => l.setAttribute(k, String(v)));
        svg.append(l);
      }
    }
    strip.replaceChildren(h("div", { class: "jm-small-caps" }, t("journey.music.inEdit")), svg);
  };

  const paintMix = () => {
    const d = ctx.draft();
    const marked = (label: string, field: string, control: HTMLElement) => {
      const r = h("div", { class: "jm-row", "data-field": field }, h("span", { class: "jm-row-label" }, label), control);
      const m = sourceMark({ field, ctx, control });
      if (m) r.append(m);
      return r;
    };
    const set = (f: string, v: string) => (ctx.update((x) => setField(x, f, v, "chose")), paint());
    const rows: HTMLElement[] = [
      h("div", { class: "jm-small-caps" }, t("journey.music.mix")),
      marked(t("journey.music.level"), "music.level", seg(["low", "medium", "high"].map((v) => ({ value: v, label: t(`journey.value.music.level.${v}` as "journey.value.music.level.low") })), value(d, "music.level") ?? "medium", (v) => set("music.level", v), { act: "level" })),
    ];
    if (voiced()) rows.push(marked(t("journey.music.duck"), "music.duck", switchEl(value(d, "music.duck") === "yes", (on) => set("music.duck", on ? "yes" : "no"), { act: "duck", label: t("journey.music.duck") })));
    const b = beatsOf(chosen());
    const beatWhy = voiced() ? t("journey.music.beatCuts.voice") : b && !firm(b) ? t("journey.music.beatCuts.none") : undefined;
    rows.push(marked(t("journey.music.beatCuts"), "music.beatCuts", switchEl(value(d, "music.beatCuts") === "yes", (on) => set("music.beatCuts", on ? "yes" : "no"), { act: "beat-cuts", label: t("journey.music.beatCuts"), ...(beatWhy ? { tip: beatWhy, disabled: true } : {}) })));
    rows.push(marked(t("journey.music.fadeOut"), "music.fadeOut", switchEl(value(d, "music.fadeOut") !== "no", (on) => set("music.fadeOut", on ? "yes" : "no"), { act: "fade-out", label: t("journey.music.fadeOut") })));
    const tr = chosen();
    const nothing = !tr || (!ctx.store.project.clips.length && !d.request.material.length);
    const audition = h("button", { type: "button", class: "btn sm", "data-act": "audition", "data-tip": t("journey.music.auditionTip"), disabled: nothing }, inlineIcon("play", 13), t("journey.music.audition"));
    audition.onclick = () => {
      if (!tr) return;
      const k = trackKey(tr);
      if (player.playing(k)) {
        player.stop();
        ctx.playback.pause();
        return;
      }
      ctx.playback.seek(0);
      player.toggle(k, tr.from === "own" ? api.recursoUrl(tr.id) : api.catalogPreviewUrl(tr.id), tr.title);
      player.audio.volume = Math.min(1, LEVEL_GAIN[(value(d, "music.level") as keyof typeof LEVEL_GAIN) ?? "medium"] * 2);
      ctx.playback.play();
    };
    rows.push(audition);
    mix.replaceChildren(...rows);
  };

  const paint = () => {
    const d = ctx.draft();
    head.replaceChildren(h("h1", { class: "jm-h1" }, t("journey.music.title")));
    const input = bar.querySelector<HTMLInputElement>("[data-act=music-search]") ?? (h("input", { type: "search", "data-act": "music-search", placeholder: t("journey.music.search"), "aria-label": t("journey.music.search") }) as HTMLInputElement);
    input.oninput = () => {
      search = input.value;
      clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        paintLists();
        void loadCatalog();
      }, 400);
    };
    input.onkeydown = (e) => e.stopPropagation();
    const moodSeg = seg(
      [
        { value: "own", label: t("journey.music.own") },
        { value: "calm", label: t("journey.value.music.mood.calm") },
        { value: "upbeat", label: t("journey.value.music.mood.upbeat") },
        { value: "none", label: t("journey.music.none") },
      ],
      musicOn() ? shownTab() : "none",
      (v) => {
        if (v === "none") ctx.update((x) => setField(x, "music.on", "no", "chose"));
        else {
          tab = v as "own" | "calm" | "upbeat";
          const was = mood();
          ctx.update((x) => {
            const on = musicOn() ? x : setField(x, "music.on", "yes", "chose");
            return v === "own" ? on : setField(on, "music.mood", v, "chose");
          });
          if (v !== "own" && (v !== was || !catalog)) {
            catalog = null;
            void loadCatalog();
          }
        }
        paint();
      },
      { act: "mood" },
    );
    const moodRow = h("div", { class: "jm-row", "data-field": "music.mood" }, moodSeg);
    const m = sourceMark({ field: "music.mood", ctx, control: moodSeg });
    if (m) moodRow.append(m);
    if (!input.isConnected) bar.replaceChildren(moodRow, h("span", { class: "jm-search" }, inlineIcon("search", 14), input));
    else bar.replaceChild(moodRow, bar.children[0]);
    (bar.children[1] as HTMLElement).hidden = !musicOn();
    paintLists();
    paintStrip();
    paintMix();
    void d;
    ctx.setFooter({ remove: { label: t("journey.remove.music"), tip: t("journey.remove.tip"), onClick: () => (ctx.removeStep("music"), ctx.next()) }, next: nextSpec(ctx) });
  };

  void loadOwn();
  void loadCatalog();
  const tr = chosen();
  if (tr) void fetchBeats(tr);
  paint();
  const offPlayer = player.on(() => {
    if (!closed) paintLists();
  });
  const offEv = ctx.onEvent((ev) => {
    if ((ev as { type: string }).type === "journey-draft") paint();
  });
  return () => {
    closed = true;
    clearTimeout(searchTimer);
    offPlayer();
    offEv();
    player.stop();
  };
}

registerJourneyScreen({ id: "music", mount });
