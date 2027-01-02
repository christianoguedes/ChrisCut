/**
 * The media window: one file of the library, to search in it and take a part
 * of it into the edit. Opened from the library (the item's context menu, a
 * double click) and from a search hit whose moment is not on the timeline.
 *
 *  - a player of the file (its proxy when there is one), with a scrub bar;
 *  - a search field scoped to the file (POST /api/footage/search with
 *    `assets`): a click on a hit seeks the player and proposes the hit's range;
 *  - the scenes of the file's visual log, when it has one: a click seeks;
 *  - a range (in and out, set at the player's time with the two buttons or
 *    I / O) and "Add to timeline", which puts that part of the file at the
 *    playhead on a free track: one edit, one undo, like the library's "+".
 *
 * Keys (outside the field): Space plays, ← / → step a frame (Shift: a
 * second), I / O set the range.
 *
 * Opening a file that is not indexed yet asks for its index in front of
 * whatever waits (the file being searched jumps the queue).
 */
import "../styles/footage.css";
import { addClip, addTrack, lengthOf } from "../../../src/core/edit.js";
import type { VisualLog } from "../../../src/core/visual-log.js";
import type { Project } from "../../../src/schema/project.js";
import type { FootageSearchHit, FootageSearchResponse, ProjectSnapshot } from "../../../src/server/types.js";
import { t } from "../../../src/i18n/index.js";
import { api } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { fmtDuration, h } from "./dom.js";
import { clock, hitThumb, howIcon, lookedLine, onlyWeak, weakMore } from "./footage-search.js";
import { icon, iconButton, inlineIcon, setIcon } from "./icons.js";

export interface MediaWindowEnv {
  store: EditorStore;
  /** The playhead: where "Add to timeline" puts the range. */
  time(): number;
  message(text: string, kind?: "error" | "warn" | "info"): void;
}

/** Where to open: the player's time, a range ready to add, a query to run. */
export interface MediaWindowAt {
  time?: number;
  range?: [number, number];
  query?: string;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** The top track when nothing plays on it from `start` for `length` seconds (null: a new track is needed). */
function freeTrack(p: Project, media: ProjectSnapshot["media"], start: number, length: number): string | null {
  const top = p.tracks[p.tracks.length - 1];
  if (!top || top.locked || top.hidden) return null;
  for (const c of p.clips) {
    if (c.track !== top.id) continue;
    let len: number;
    try {
      len = lengthOf(c, media, p.assets);
    } catch {
      return null;
    }
    if (c.start < start + length - 1e-6 && c.start + len > start + 1e-6) return null;
  }
  return top.id;
}

/**
 * The project with a part of a file (`from`–`to` in the file's seconds; the
 * whole file without them) as a new clip at `start`, on the top track when it
 * is free there, else on a new one.
 */
export function addRange(p: Project, media: ProjectSnapshot["media"], o: { assetId: string; start: number; from?: number; to?: number }): { project: Project; clipId: string } {
  const info = media[o.assetId];
  const timed = !!info && info.kind !== "image" && info.duration > 0;
  const from = timed ? Math.max(0, Math.min(o.from ?? 0, info.duration)) : 0;
  const to = timed ? Math.max(from, Math.min(o.to ?? info.duration, info.duration)) : 0;
  let trackId = freeTrack(p, media, o.start, timed ? to - from : 5);
  if (!trackId) ({ project: p, trackId } = addTrack(p));
  const r = addClip(p, media, { assetId: o.assetId, trackId, start: o.start });
  const clip = r.project.clips.find((c) => c.id === r.clipId)!;
  if (timed && to > from) {
    clip.in = round3(from);
    clip.out = round3(to);
  }
  return r;
}

export function openMediaWindow(env: MediaWindowEnv, assetId: string, at: MediaWindowAt = {}): void {
  const { store } = env;
  const asset = store.project.assets.find((a) => a.id === assetId);
  const info = store.media[assetId];
  if (!asset || !info) return;
  document.querySelector<HTMLDialogElement>("dialog.mw-dlg")?.close();
  const name = asset.name ?? asset.path.split(/[\\/]/).pop() ?? assetId;
  const timed = info.kind !== "image" && info.duration > 0;
  const duration = timed ? info.duration : 0;
  const fps = info.fps && info.fps > 0 ? info.fps : 30;
  const url = info.url ?? `/media/${encodeURIComponent(assetId)}`;

  // ---------------------------------------------------------------- the player

  const video = timed ? h("video", { class: "mw-video", src: url, preload: "auto", playsInline: true }) : null;
  const stage = h(
    "div",
    { class: `mw-stage ${info.kind}` },
    video ?? h("img", { class: "mw-image", alt: "", src: `${url}${url.includes("?") ? "&" : "?"}variant=original` }),
    info.kind === "audio" ? h("span", { class: "mw-audio" }, inlineIcon("audio", 44)) : null,
  );
  const playBtn = iconButton("play", t("shortcuts.playPause"), () => toggle(), { cls: "mw-play", key: t("shortcuts.keySpace"), data: { act: "media-play" } });
  const timeEl = h("span", { class: "mw-time" });
  const head = h("div", { class: "mw-head" });
  const rangeEl = h("div", { class: "mw-range", hidden: true });
  const ticks = h("div", { class: "mw-ticks" });
  const scrub = h("div", { class: "mw-scrub", role: "slider", tabIndex: 0, "aria-valuemin": "0", "aria-valuemax": String(round3(duration)) }, rangeEl, ticks, head);
  const rangeLabel = h("span", { class: "mw-range-label", hidden: true });
  const inBtn = iconButton("toStart", t("footageUi.setIn"), () => setIn(), { cls: "sm flat", key: "I", data: { act: "media-in" } });
  const outBtn = iconButton("toEnd", t("footageUi.setOut"), () => setOut(), { cls: "sm flat", key: "O", data: { act: "media-out" } });
  const wholeBtn = iconButton("close", t("footageUi.wholeFile"), () => setRange(null, null), { cls: "sm flat", data: { act: "media-whole" } });
  wholeBtn.hidden = true;
  const addBtn = h("button", { type: "button", class: "btn primary sm mw-add", "data-act": "media-add", onclick: () => add() }, inlineIcon("plus", 14), t("footageUi.add"));

  let from: number | null = null;
  let to: number | null = null;
  let raf = 0;
  const now = () => (video ? Math.min(duration, video.currentTime) : 0);
  const pct = (s: number) => `${duration > 0 ? Math.max(0, Math.min(100, (s / duration) * 100)) : 0}%`;

  function show(): void {
    const cur = now();
    head.style.left = pct(cur);
    timeEl.textContent = `${clock(cur)} / ${clock(duration)}`;
    scrub.setAttribute("aria-valuenow", String(round3(cur)));
    dlg.dataset.time = String(round3(cur));
  }
  function seekTo(s: number): void {
    if (!video) return;
    video.currentTime = Math.max(0, Math.min(duration, s));
    show();
  }
  function toggle(): void {
    if (!video) return;
    if (video.paused) void video.play().catch(() => {});
    else video.pause();
  }
  function showRange(): void {
    const any = from !== null || to !== null;
    const a = from ?? 0;
    const b = to ?? duration;
    rangeEl.hidden = !any;
    rangeEl.style.left = pct(a);
    rangeEl.style.width = `calc(${pct(b)} - ${pct(a)})`;
    const label = `${clock(a)} – ${clock(b)}`;
    rangeLabel.hidden = !any;
    rangeLabel.textContent = label;
    const tip = t("footageUi.range", { from: clock(a), to: clock(b), length: fmtDuration(b - a) });
    rangeLabel.dataset.tip = tip;
    rangeLabel.setAttribute("aria-label", tip);
    wholeBtn.hidden = !any;
    addBtn.dataset.tip = any ? t("footageUi.addTip", { range: label }) : t("footageUi.addTipWhole");
    dlg.dataset.range = any ? `${round3(a)}-${round3(b)}` : "";
  }
  function setRange(a: number | null, b: number | null): void {
    from = a === null ? null : Math.max(0, Math.min(duration, a));
    to = b === null ? null : Math.max(0, Math.min(duration, b));
    showRange();
  }
  /** The start of the range at the player's time (an end at or before it is dropped). */
  function setIn(): void {
    if (!timed) return;
    const s = now();
    setRange(s, to !== null && to > s + 1e-3 ? to : null);
  }
  function setOut(): void {
    if (!timed) return;
    const s = now();
    setRange(from !== null && from < s - 1e-3 ? from : null, s);
  }
  function add(): void {
    try {
      const r = addRange(store.project, store.media, { assetId, start: env.time(), ...(from !== null ? { from } : {}), ...(to !== null ? { to } : {}) });
      if (store.apply(r.project)) store.select({ kind: "clip", id: r.clipId });
      dlg.close();
    } catch (e) {
      env.message((e as Error).message, "error");
    }
  }

  if (video) {
    const tick = () => {
      show();
      if (!video.paused) raf = requestAnimationFrame(tick);
    };
    video.addEventListener("play", () => (setIcon(playBtn, "pause"), cancelAnimationFrame(raf), tick()));
    video.addEventListener("pause", () => (setIcon(playBtn, "play"), show()));
    for (const ev of ["timeupdate", "seeked", "loadedmetadata"]) video.addEventListener(ev, show);
    video.addEventListener("click", toggle);
    // The bar: a press seeks, a drag scrubs.
    const at = (e: PointerEvent) => {
      const r = scrub.getBoundingClientRect();
      seekTo(((e.clientX - r.left) / Math.max(1, r.width)) * duration);
    };
    scrub.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      scrub.setPointerCapture(e.pointerId);
      at(e);
      const move = (ev: PointerEvent) => at(ev);
      const up = () => scrub.removeEventListener("pointermove", move);
      scrub.addEventListener("pointermove", move);
      scrub.addEventListener("pointerup", up, { once: true });
      scrub.addEventListener("pointercancel", up, { once: true });
    });
  }

  // ---------------------------------------------------------------- the search and the scenes

  const lens = inlineIcon("search", 15);
  lens.classList.add("fq-lens");
  const input = h("input", { type: "text", class: "fq-input", placeholder: t("footageUi.mediaPlaceholder"), "aria-label": t("footageUi.mediaPlaceholder"), spellcheck: false, autocomplete: "off" });
  const hitsEl = h("div", { class: "mw-hits" });
  const scenesEl = h("div", { class: "mw-scenes" });
  const emptyEl = h("p", { class: "hint mw-empty" }, t("footageUi.mediaEmpty"));
  const foot = h("div", { class: "fq-foot-slot" });
  let rows: { hit: FootageSearchHit; el: HTMLElement }[] = [];
  let active = -1;
  let scenes = 0;
  let timer = 0;
  let seq = 0;
  let answered = "";
  /** The query whose weak hits (all it found) were asked for. */
  let weakShown = "";

  const showEmpty = (): void => void (emptyEl.hidden = !!input.value.trim() || scenes > 0 || rows.length > 0);
  function setActive(i: number): void {
    rows[active]?.el.classList.remove("on");
    active = i;
    rows[i]?.el.classList.add("on");
    rows[i]?.el.scrollIntoView({ block: "nearest" });
  }
  /** A hit: the player goes to its best moment and its range is proposed (at least a second long). */
  function go(i: number): void {
    const hit = rows[i]?.hit;
    if (!hit) return;
    setActive(i);
    seekTo(hit.peak);
    if (timed) setRange(hit.start, Math.max(hit.end, Math.min(duration, hit.start + 1)));
  }
  function render(q: string, res: FootageSearchResponse): void {
    answered = q;
    hitsEl.dataset.q = q;
    // Weak hits alone: "Nothing found", and one line that brings them.
    const back = onlyWeak(res.hits) && weakShown !== q;
    rows = (back ? [] : res.hits).map((hit, i) => {
      const el = h(
        "div",
        { class: `fq-hit${hit.weak ? " weak" : ""}`, role: "option", "data-source": hit.source, "data-peak": String(hit.peak), ...(hit.weak ? { "data-tip": t("footageUi.weak"), "data-weak": "1" } : {}), onclick: () => go(i) },
        hitThumb(assetId, hit.peak, info.kind),
        h("span", { class: "fq-what" }, h("span", { class: "fq-line" }, h("b", { class: "fq-time" }, timed ? `${clock(hit.start)} – ${clock(hit.end)}` : name)), hit.text ? h("span", { class: "fq-text" }, hit.text) : null),
        howIcon(hit),
      );
      return { hit, el };
    });
    active = -1;
    hitsEl.replaceChildren(...(rows.length ? rows.map((r) => r.el) : back ? weakMore(res.hits.length, () => ((weakShown = q), render(q, res))) : [h("div", { class: "fq-empty" }, t("footageUi.none"))]));
    ticks.replaceChildren(...(timed && !back ? res.hits.map((hit) => h("i", { class: hit.weak ? "weak" : "", style: { left: pct(hit.peak) } })) : []));
    foot.replaceChildren(...[lookedLine(res)].filter((x): x is HTMLElement => !!x));
    showEmpty();
  }
  function run(): void {
    clearTimeout(timer);
    const q = input.value.trim();
    const n = ++seq;
    if (!q) {
      answered = "";
      rows = [];
      hitsEl.replaceChildren();
      ticks.replaceChildren();
      foot.replaceChildren();
      lens.classList.remove("working");
      lens.innerHTML = icon("search", 15);
      return showEmpty();
    }
    lens.classList.add("working");
    lens.innerHTML = icon("refresh", 15);
    api
      .footageSearch({ q, assets: [assetId], scope: "library", limit: 12 })
      .then(
        (res) => {
          if (n === seq) render(q, res);
        },
        (e: Error) => {
          if (n !== seq) return;
          rows = [];
          answered = q;
          hitsEl.replaceChildren(h("div", { class: "fq-empty error", role: "alert" }, e.message));
          showEmpty();
        },
      )
      .finally(() => {
        if (n !== seq) return;
        lens.classList.remove("working");
        lens.innerHTML = icon("search", 15);
      });
  }
  input.addEventListener("input", () => {
    clearTimeout(timer);
    showEmpty();
    timer = window.setTimeout(run, input.value.trim() ? 250 : 0);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (rows.length) setActive((active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (answered === input.value.trim()) go(Math.max(0, active));
      else run();
    }
  });

  // The scenes of the visual log, when the file has one.
  if (store.snapshot.visualLog?.[assetId]?.state === "ready")
    void fetch(`/api/visual-log/${encodeURIComponent(assetId)}`)
      .then((r) => (r.ok ? (r.json() as Promise<VisualLog>) : null))
      .then((log) => {
        if (!log?.scenes.length || !dlg.isConnected) return;
        scenes = log.scenes.length;
        scenesEl.replaceChildren(
          h("div", { class: "fq-group" }, inlineIcon("eye", 12), t("visualLog.title")),
          ...log.scenes.map((sc) =>
            h(
              "button",
              { type: "button", class: "mw-scene", "data-scene": String(sc.index), onclick: () => seekTo(sc.start) },
              timed ? h("span", { class: "mw-scene-time" }, clock(sc.start)) : null,
              h("span", { class: "mw-scene-text" }, sc.caption),
            ),
          ),
        );
        showEmpty();
      })
      .catch(() => {});

  // ---------------------------------------------------------------- the dialog

  const meta = [info.kind !== "audio" && info.width ? `${info.width}×${info.height}` : "", timed ? fmtDuration(duration) : ""].filter(Boolean).join(" · ");
  const dlg = h(
    "dialog",
    // Focusable: a press on the picture or an empty spot leaves the keys in the window (I, O, Space), not in the editor behind it.
    { class: "mw-dlg", "data-asset": assetId, tabindex: "-1" },
    h(
      "header",
      {},
      h("span", { class: "mw-head-ico" }, inlineIcon(info.kind === "image" ? "image" : info.kind === "audio" ? "audio" : "film", 18)),
      h("h2", {}, name),
      h("span", { class: "mw-sub" }, meta),
      h("span", { class: "spacer" }),
      iconButton("close", t("common.close"), () => dlg.close(), { cls: "flat", key: "Esc", data: { act: "close" } }),
    ),
    h(
      "div",
      { class: "body" },
      h(
        "div",
        { class: "mw-player" },
        stage,
        timed ? scrub : null,
        h("div", { class: "mw-bar" }, timed ? playBtn : null, timed ? timeEl : null, h("span", { class: "spacer" }), timed ? inBtn : null, timed ? rangeLabel : null, timed ? outBtn : null, timed ? wholeBtn : null, addBtn),
      ),
      h("div", { class: "mw-side" }, h("div", { class: "fq-box mw-search", role: "search" }, lens, input), h("div", { class: "mw-results" }, hitsEl, scenesEl, emptyEl), foot),
    ),
  );
  dlg.addEventListener("keydown", (e) => {
    const el = e.target as HTMLElement;
    if (el.closest("input, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
    // A focused button takes Space and Enter as its click.
    if ((e.key === " " || e.key === "Enter") && el.closest("button")) return;
    if (e.code === "KeyI") setIn();
    else if (e.code === "KeyO") setOut();
    else if (e.key === " ") toggle();
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") seekTo(now() + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 1 : 1 / fps));
    else return;
    e.preventDefault();
  });
  dlg.addEventListener("close", () => {
    clearTimeout(timer);
    seq++;
    cancelAnimationFrame(raf);
    if (video) {
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
    dlg.remove();
  });
  document.body.appendChild(dlg);
  dlg.showModal();

  show();
  showRange();
  if (at.range) setRange(at.range[0], Math.max(at.range[1], Math.min(duration, at.range[0] + 1)));
  if (at.time !== undefined) seekTo(at.time);
  if (at.query) {
    input.value = at.query;
    run();
  }
  showEmpty();
  // Opened at a moment: the keys go to the player. Opened to search: to the field.
  if (at.time !== undefined && timed) playBtn.focus();
  else input.focus();

  // The file being searched jumps the queue (nothing happens without the model).
  if (info.kind === "video" || info.kind === "image")
    void api
      .footage()
      .then((s) => {
        const st = s.files[assetId]?.state;
        if (s.model === "ready" && (st === undefined || st === "queued") && dlg.isConnected) return api.footageIndex([assetId]);
      })
      .catch(() => {});
}
