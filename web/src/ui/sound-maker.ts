/**
 * "Create": a sound made to order by ElevenLabs from a description, in the
 * Sounds tab (music in the Music face, sound effects in the Effects face).
 * The button says about what it costs before anything is asked; each result
 * is a file of the resources folder, with listen, "Another" (the next take of
 * the same description) and "Use". The same request is never paid twice
 * (src/server/sounds.ts).
 */
import { EFFECT_API, EFFECT_CHIPS, effectCredits, effectSeconds, MUSIC_API, musicCredits, musicSeconds, type MadeSound } from "../../../src/core/sounds.js";
import { fmtNumber, t } from "../../../src/i18n/index.js";
import type { RecursoCategory } from "../../../src/server/types.js";
import { api } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon, setIcon } from "./icons.js";
import { player } from "./player.js";
import { RECURSO_MIME, useRecurso, type RecursosEnv } from "./recursos.js";

export interface SoundsEnv extends RecursosEnv {
  /** Opens Settings on the ElevenLabs keys; `closed` runs when it closes. */
  openKeys(closed: () => void): void;
}

/** What one result was asked with (so "Another" asks for the same). */
interface Ask {
  text: string;
  seconds?: number;
  instrumental?: boolean;
}
interface Row {
  ask: Ask;
  sound: MadeSound;
}

const keyOf = (a: Ask) => JSON.stringify([a.text, a.seconds ?? null, a.instrumental ?? null]);

export class SoundMaker {
  readonly root: HTMLElement;
  private prompt = h("textarea", { class: "smk-prompt", rows: "2" });
  private seconds = h("input", { class: "smk-seconds", type: "number", inputMode: "decimal" });
  private vocals = h("input", { type: "checkbox", checked: true });
  private make = h("button", { class: "btn primary smk-make", type: "button", "data-tip": t("sounds.makeTip") });
  private noKey = h("div", { class: "smk-nokey", hidden: true });
  private status = h("div", { class: "smk-status" });
  private list = h("div", { class: "smk-list" });
  private rows: Row[] = [];
  /** The highest take asked for each description. */
  private takes = new Map<string, number>();
  private busy = false;
  private hasKey = true;
  /** The person typed a duration: the video's length no longer replaces it. */
  private typed = false;
  private readonly category: RecursoCategory;

  constructor(
    private readonly kind: "music" | "effect",
    private readonly store: EditorStore,
    private readonly env: SoundsEnv,
  ) {
    const music = kind === "music";
    this.category = music ? "musicas" : "efeitos";
    this.root = h("div", { class: "smk", "data-kind": kind, hidden: true });
    this.prompt.placeholder = t(music ? "sounds.promptMusic" : "sounds.promptEffect");
    this.prompt.maxLength = music ? MUSIC_API.maxChars : EFFECT_API.maxChars;
    const api0 = music ? MUSIC_API : EFFECT_API;
    Object.assign(this.seconds, { min: String(api0.minSeconds), max: String(api0.maxSeconds), step: music ? "1" : "0.5" });
    if (!music) this.seconds.placeholder = t("sounds.auto");
    this.seconds.addEventListener("input", () => {
      this.typed = true;
      this.refresh();
    });
    this.prompt.addEventListener("input", () => this.refresh());
    this.prompt.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void this.create();
    });
    this.make.onclick = () => void this.create();
    const chips = music
      ? null
      : h(
          "div",
          { class: "smk-chips" },
          ...EFFECT_CHIPS.map((c) =>
            h(
              "button",
              {
                class: "smk-chip",
                type: "button",
                "data-chip": c.id,
                title: c.prompt,
                onclick: () => {
                  this.prompt.value = c.prompt;
                  this.refresh();
                  this.prompt.focus();
                },
              },
              t(`sounds.chip.${c.id}`),
            ),
          ),
        );
    const opts = h(
      "div",
      { class: "smk-opts" },
      h(
        "label",
        { class: "smk-dur", "data-tip": t(music ? "sounds.durationMusicTip" : "sounds.durationEffectTip", { min: String(api0.minSeconds), max: String(api0.maxSeconds) }) },
        t("sounds.duration"),
        this.seconds,
        h("span", { class: "smk-unit" }, "s"),
      ),
      music ? h("label", { class: "toggle smk-vocals", "data-tip": t("sounds.instrumentalTip") }, this.vocals, t("sounds.instrumental")) : null,
    );
    this.noKey.append(
      inlineIcon("warning", 13),
      h("span", {}, t("sounds.noKey")),
      h("button", { class: "btn sm", type: "button", onclick: () => this.env.openKeys(() => void this.checkKey()) }, t("sounds.openSettings")),
    );
    this.root.append(...(chips ? [chips] : []), this.prompt, opts, this.noKey, this.make, this.status, this.list);
    player.on(() => this.updatePlay());
    this.refresh();
  }

  /** The face came on screen: the key may have changed, and so may the video's length. */
  show(): void {
    this.root.hidden = false;
    if (this.kind === "music" && !this.typed) this.seconds.value = String(musicSeconds(this.env.duration()));
    this.refresh();
    void this.checkKey();
  }
  hide(): void {
    this.root.hidden = true;
  }

  private async checkKey(): Promise<void> {
    try {
      this.hasKey = (await api.sounds()).hasKey;
    } catch {
      this.hasKey = true; // the request itself will say what is wrong
    }
    this.refresh();
  }

  private ask(): Ask {
    const text = this.prompt.value.replace(/\s+/g, " ").trim();
    const n = this.seconds.value.trim() === "" ? undefined : Number(this.seconds.value);
    if (this.kind === "music") return { text, seconds: musicSeconds(n), instrumental: this.vocals.checked };
    return { text, seconds: effectSeconds(n) };
  }

  private credits(a: Ask): number {
    return this.kind === "music" ? musicCredits(a.seconds) : effectCredits(a.seconds);
  }

  private refresh(): void {
    const a = this.ask();
    this.noKey.hidden = this.hasKey;
    this.make.disabled = this.busy || !a.text || !this.hasKey;
    this.make.textContent = this.busy ? t("sounds.making") : t("sounds.make", { credits: fmtNumber(this.credits(a)) });
    this.make.classList.toggle("busy", this.busy);
  }

  /** Asks for a sound: the form's, or (from "Another") the next take of a row's. */
  private async create(again?: Ask): Promise<void> {
    const a = again ?? this.ask();
    if (!a.text || this.busy) return;
    const take = again ? (this.takes.get(keyOf(a)) ?? 1) + 1 : 1;
    this.busy = true;
    this.status.textContent = "";
    this.status.className = "smk-status";
    this.refresh();
    this.renderList();
    try {
      const sound = this.kind === "music" ? await api.soundMusic({ prompt: a.text, seconds: a.seconds, instrumental: a.instrumental, take }) : await api.soundEffect({ text: a.text, seconds: a.seconds, take });
      this.takes.set(keyOf(a), Math.max(take, this.takes.get(keyOf(a)) ?? 1));
      this.rows = [{ ask: a, sound }, ...this.rows.filter((r) => r.sound.id !== sound.id)];
    } catch (e) {
      // Where the result would be: no key, no credits, a plan without it.
      this.status.textContent = (e as Error).message;
      this.status.className = "smk-status error";
      if ((e as { code?: string }).code === "no-key") this.hasKey = false;
    } finally {
      this.busy = false;
      this.refresh();
      this.renderList();
    }
  }

  private renderList(): void {
    this.list.replaceChildren(...this.rows.map((r) => this.row(r)));
  }

  private row(r: Row): HTMLElement {
    const s = r.sound;
    const key = `rec:${s.path}`;
    const name = s.path.split("/").pop()!.replace(/\.[^.]+$/, "");
    const meta = [s.take > 1 ? t("sounds.take", { take: String(s.take) }) : "", s.seconds !== undefined ? `${fmtNumber(s.seconds)} s` : ""].filter(Boolean).join(" · ");
    const row = h(
      "div",
      { class: "smk-row", draggable: "true", "data-id": s.id, "data-path": s.path },
      iconButton(player.playing(key) ? "pause" : "play", t("sounds.listen"), () => player.toggle(key, api.recursoUrl(s.path), name), { cls: "mus-play smk-play", data: { key } }),
      h(
        "div",
        { class: "txt" },
        h("div", { class: "name", title: s.text }, name),
        h("div", { class: "meta" }, meta, meta ? " " : "", s.cached ? inlineIcon("check", 12, t("sounds.reused")) : h("span", { class: "smk-cost", "data-tip": t("sounds.makeTip") }, `${meta ? "· " : ""}${t("sounds.spent", { credits: fmtNumber(s.credits) })}`)),
      ),
      h(
        "div",
        { class: "acts" },
        h("button", { class: "btn sm primary", type: "button", "data-act": "use", "data-tip": t(this.kind === "music" ? "music.alreadyTip" : "sounds.useEffectTip"), onclick: () => void useRecurso(this.store, this.env, s.path, this.category) }, t("music.use")),
        h(
          "button",
          { class: "btn sm", type: "button", "data-act": "another", disabled: this.busy, "data-tip": t("sounds.anotherTip", { credits: fmtNumber(this.credits(r.ask)) }), onclick: () => void this.create(r.ask) },
          t("sounds.another"),
        ),
      ),
    );
    row.addEventListener("dragstart", (e) => {
      e.dataTransfer!.setData(RECURSO_MIME, JSON.stringify({ path: s.path, category: this.category }));
      e.dataTransfer!.effectAllowed = "copy";
    });
    return row;
  }

  private updatePlay(): void {
    for (const b of this.list.querySelectorAll<HTMLButtonElement>("button.smk-play")) setIcon(b, player.playing(b.dataset.key!) ? "pause" : "play");
  }
}
