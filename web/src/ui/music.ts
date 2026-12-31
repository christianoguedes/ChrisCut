/**
 * Music panel: search public catalogs of background music, listen before
 * downloading (streamed through the local server), then download one track
 * into the resources music folder (Recursos/Músicas), and optionally put it in the edit.
 *
 * The same panel is the Effects face of the Sounds tab (`kind: "effects"`,
 * web/src/ui/sounds.ts): free sound effects from Openverse, saved into the
 * resources' sound effects folder and placed at the playhead. Both faces end
 * with "Create": a sound made to order (sound-maker.ts).
 */
import { iconButton, inlineIcon, setIcon } from "./icons.js";
import type { CatalogProvider, CatalogQuery, CatalogResult, CatalogTrack } from "../../../src/server/types.js";
import { api } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { fmtDuration, h } from "./dom.js";
import { player } from "./player.js";
import { useRecurso } from "./recursos.js";
import { SoundMaker, type SoundsEnv } from "./sound-maker.js";
import { fmtNumber, t } from "../../../src/i18n/index.js";

/** A catalog, or "create": a sound made to order. */
type Source = CatalogProvider | "create";
export type SoundsKind = "music" | "effects";

const PROVIDERS: Record<SoundsKind, { id: Source; label: string; note: string }[]> = {
  music: [
    { id: "incompetech", label: "Kevin MacLeod", note: t("music.incompetechHint") },
    { id: "openverse", label: "Openverse", note: t("music.openverseHint") },
    { id: "create", label: t("sounds.create"), note: t("sounds.createTip") },
  ],
  effects: [
    { id: "openverse", label: "Openverse", note: t("sounds.openverseEffects") },
    { id: "create", label: t("sounds.create"), note: t("sounds.createTip") },
  ],
};

export class MusicPanel {
  private root = h("div", { class: "mus" });
  private provider: Source = "incompetech";
  private q = h("input", { type: "search", placeholder: t("music.searchPlaceholder") });
  private genre = h("select", { title: t("music.genre") });
  private mood = h("select", { title: t("music.mood") });
  private length = h("select", { title: t("music.duration") });
  private sort = h("select", { title: t("music.order") });
  private commercial = h("input", { type: "checkbox" });
  private note = h("p", { class: "hint mus-note" });
  private list = h("div", { class: "mus-list" });
  private status = h("div", { class: "mus-status" });
  private bar = h("div", { class: "mus-player" });
  private result: CatalogResult | null = null;
  private tracks: CatalogTrack[] = [];
  private busy = new Set<string>();
  private loaded = false;
  private seq = 0;
  private filters: HTMLElement;
  private maker: SoundMaker;
  private readonly effects: boolean;

  constructor(
    host: HTMLElement,
    private readonly store: EditorStore,
    private readonly env: SoundsEnv,
    private readonly kind: SoundsKind = "music",
  ) {
    this.effects = kind === "effects";
    if (this.effects) {
      this.root.classList.add("sfx");
      this.q.placeholder = t("sounds.searchEffects");
    }
    this.maker = new SoundMaker(this.effects ? "effect" : "music", store, env);
    const providers = h(
      "div",
      { class: "seg mus-prov" },
      ...PROVIDERS[kind].map((p) => h("button", { "data-prov": p.id, title: p.note, onclick: () => this.setProvider(p.id) }, p.label)),
    );
    this.length.append(
      ...[
        ["", t("music.anyLength")],
        ["short", t("music.short")],
        ["medium", t("music.medium")],
        ["long", t("music.long")],
      ].map(([v, l]) => h("option", { value: v }, l)),
    );
    this.sort.append(
      ...[
        ["", t("music.relevant")],
        ["newest", t("music.newest")],
        ["title", t("music.title")],
        ["duration", t("music.shortest")],
      ].map(([v, l]) => h("option", { value: v }, l)),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    this.q.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(() => void this.search(), 350);
    });
    this.q.addEventListener("keydown", (e) => e.key === "Enter" && (clearTimeout(timer), void this.search()));
    for (const s of [this.genre, this.mood, this.length, this.sort, this.commercial]) s.addEventListener("change", () => void this.search());
    const filters = (this.filters = h(
      "div",
      { class: "mus-filters" },
      this.genre,
      this.mood,
      this.length,
      this.sort,
      h("label", { class: "toggle mus-comm", title: t("music.commercialTip") }, this.commercial, t("music.commercial")),
    ));
    this.root.append(providers, this.q, filters, this.note, this.status, this.list, this.maker.root, this.bar);
    host.appendChild(this.root);
    player.on(() => this.updatePlayer());
    this.setProvider(this.effects ? "openverse" : "incompetech", false);
  }

  /** The face is on show: the first time, run the first search. */
  show(): void {
    if (this.provider === "create") return void this.maker.show();
    if (this.loaded) return;
    this.loaded = true;
    void this.search();
  }

  private setProvider(p: Source, run = true): void {
    this.provider = p;
    for (const b of this.root.querySelectorAll<HTMLButtonElement>(".mus-prov button")) b.classList.toggle("on", b.dataset.prov === p);
    // "Create" takes the catalog's place: its form and what it made.
    const create = p === "create";
    for (const el of [this.q, this.filters, this.note, this.status, this.list]) el.hidden = create;
    if (create) return void this.maker.show();
    this.maker.hide();
    this.note.textContent = PROVIDERS[this.kind].find((x) => x.id === p)!.note;
    this.root.querySelector<HTMLElement>(".mus-comm")!.hidden = p !== "openverse";
    this.sort.hidden = p === "openverse";
    // Sound effects have no genre, mood or length to choose.
    for (const el of [this.genre, this.mood, this.length]) el.hidden = this.effects;
    this.genre.replaceChildren(h("option", { value: "" }, t("music.allGenres")));
    this.mood.replaceChildren(h("option", { value: "" }, t("music.anyMood")));
    this.result = null;
    if (!run) return;
    this.loaded = true;
    void this.search();
  }

  private query(page: number): CatalogQuery {
    return {
      provider: this.provider === "create" ? "openverse" : this.provider,
      kind: this.effects ? "effects" : undefined,
      q: this.q.value.trim() || undefined,
      genre: this.genre.value || undefined,
      mood: this.mood.value || undefined,
      length: (this.length.value || undefined) as CatalogQuery["length"],
      sort: (this.sort.value || undefined) as CatalogQuery["sort"],
      commercial: this.provider === "openverse" && this.commercial.checked,
      page,
    };
  }

  private async search(page = 1): Promise<void> {
    const seq = ++this.seq;
    this.status.textContent = t("music.searching");
    this.status.className = "mus-status";
    try {
      const r = await api.catalogSearch(this.query(page));
      if (seq !== this.seq) return;
      this.result = r;
      this.fillFilters(r);
      this.tracks = page === 1 ? r.tracks : [...this.tracks, ...r.tracks];
      this.status.textContent = r.total ? t(this.effects ? "sounds.count" : "music.count", { count: fmtNumber(r.total) }) : t(this.effects ? "sounds.none" : "music.none");
      this.renderList();
    } catch (e) {
      if (seq !== this.seq) return;
      this.status.textContent = (e as Error).message;
      this.status.className = "mus-status error";
    }
  }

  private fillFilters(r: CatalogResult): void {
    const fill = (sel: HTMLSelectElement, first: string, opts: CatalogResult["genres"]) => {
      const cur = sel.value;
      if (sel.options.length > 1 && sel.dataset.prov === r.provider) return;
      sel.dataset.prov = r.provider;
      sel.replaceChildren(h("option", { value: "" }, first), ...opts.map((o) => h("option", { value: o.id, selected: o.id === cur }, o.count ? `${o.label} (${o.count})` : o.label)));
    };
    fill(this.genre, t("music.allGenres"), r.genres);
    fill(this.mood, t("music.anyMood"), r.moods);
  }

  private renderList(): void {
    const rows = this.tracks.map((tt) => this.row(tt));
    const more =
      this.result && this.result.page < this.result.pages
        ? h("button", { class: "btn sm mus-more", onclick: () => void this.search(this.result!.page + 1) }, t("music.more"))
        : null;
    this.list.replaceChildren(...rows, ...(more ? [more] : []));
  }

  private row(tt: CatalogTrack): HTMLElement {
    const key = `cat:${tt.id}`;
    const tags = [...tt.genres, ...tt.moods].slice(0, 5);
    const busy = this.busy.has(tt.id);
    const info = h(
      "details",
      { class: "mus-info" },
      h("summary", {}, t("music.details")),
      tt.description ? h("p", {}, tt.description) : null,
      tt.instruments ? h("p", {}, h("b", {}, t("music.instruments")), tt.instruments) : null,
      h("pre", {}, tt.credit),
      tt.source ? h("a", { href: tt.source, target: "_blank", rel: "noreferrer" }, t("music.page")) : null,
    );
    return h(
      "div",
      { class: `mus-row${player.key === key ? " current" : ""}`, "data-id": tt.id },
      iconButton(player.playing(key) ? "pause" : "play", t(this.effects ? "sounds.previewEffect" : "music.preview"), () => player.toggle(key, api.catalogPreviewUrl(tt.id), `${tt.title} — ${tt.artist}`), { cls: "mus-play", data: { key } }),
      h(
        "div",
        { class: "txt" },
        h("div", { class: "name", title: tt.title }, tt.title),
        h("div", { class: "meta" }, [tt.artist, this.effects && tt.duration < 60 ? `${fmtNumber(Math.round(tt.duration * 10) / 10)} s` : fmtDuration(tt.duration), tt.bpm ? `${tt.bpm} bpm` : ""].filter(Boolean).join(" · ")),
        h("div", { class: "tags" }, ...tags.map((x) => h("span", { class: "tag" }, x)), h("span", { class: `lic${tt.commercial ? "" : " nc"}`, title: tt.license }, tt.license)),
        info,
      ),
      h(
        "div",
        { class: "acts" },
        tt.downloaded
          ? h("button", { class: "btn sm primary", disabled: busy, title: t(this.effects ? "sounds.useEffectTip" : "music.alreadyTip"), onclick: () => void this.use(tt) }, busy ? "…" : t("music.use"))
          : h("button", { class: "btn sm", disabled: busy, title: t(this.effects ? "sounds.downloadUseTip" : "music.downloadTip"), onclick: () => void this.download(tt, true) }, busy ? t("music.downloading") : t("music.downloadUse")),
        tt.downloaded
          ? h("span", { class: "ok", "data-tip": tt.downloaded }, inlineIcon("check", 13), t("sounds.downloaded"))
          : iconButton("download", t(this.effects ? "sounds.downloadOnly" : "music.downloadOnly"), () => void this.download(tt, false), { cls: "sm flat", disabled: busy }),
      ),
    );
  }

  private async download(tt: CatalogTrack, andUse: boolean): Promise<void> {
    this.busy.add(tt.id);
    this.renderList();
    try {
      const r = await api.catalogDownload(tt.id, false, this.effects ? "efeitos" : undefined);
      tt.downloaded = r.path;
      if (andUse) await useRecurso(this.store, this.env, r.path, this.effects ? "efeitos" : "musicas");
    } catch (e) {
      this.env.message(`${tt.title}: ${(e as Error).message}`, "error");
    } finally {
      this.busy.delete(tt.id);
      this.renderList();
    }
  }

  private async use(tt: CatalogTrack): Promise<void> {
    this.busy.add(tt.id);
    this.renderList();
    await useRecurso(this.store, this.env, tt.downloaded!, this.effects ? "efeitos" : "musicas");
    this.busy.delete(tt.id);
    this.renderList();
  }

  private updatePlayer(): void {
    for (const b of this.list.querySelectorAll<HTMLButtonElement>("button.mus-play")) {
      setIcon(b, player.playing(b.dataset.key!) ? "pause" : "play");
      b.closest(".mus-row")?.classList.toggle("current", player.key === b.dataset.key);
    }
    const a = player.audio;
    if (!player.key) {
      this.bar.replaceChildren();
      this.bar.hidden = true;
      return;
    }
    this.bar.hidden = false;
    const dur = Number.isFinite(a.duration) ? a.duration : 0;
    let seek = this.bar.querySelector<HTMLInputElement>("input[type=range]");
    if (!seek) {
      seek = h("input", { type: "range", min: "0", max: "1000", step: "1", value: "0" });
      seek.addEventListener("input", () => {
        if (Number.isFinite(a.duration)) a.currentTime = (Number(seek!.value) / 1000) * a.duration;
      });
      this.bar.replaceChildren(
        iconButton("play", t("music.playPause"), () => (a.paused ? void a.play().catch(() => {}) : a.pause()), { cls: "mus-play big" }),
        h("div", { class: "pl" }, h("div", { class: "t" }), seek, h("div", { class: "time" })),
        iconButton("stop", t("chat.stop"), () => player.stop(), { cls: "sm flat mus-stop" }),
      );
    }
    setIcon(this.bar.querySelector<HTMLElement>(".mus-play.big")!, a.paused ? "play" : "pause");
    this.bar.querySelector(".t")!.textContent = player.title + (!a.paused && a.readyState < 3 ? t("music.loading") : "");
    this.bar.querySelector(".time")!.textContent = `${fmtDuration(a.currentTime)} / ${dur ? fmtDuration(dur) : "--:--"}`;
    if (document.activeElement !== seek && dur) seek.value = String(Math.round((a.currentTime / dur) * 1000));
  }
}
