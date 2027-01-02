/**
 * "Renderizar" dialog: quality (HQ from the originals, or a quick draft from
 * the preview copies), what to render (the whole timeline or the part between
 * the in/out marks), where to save it, and how much of the computer to use
 * (Maximum, the default, or Balanced). The render runs as a server job
 * (POST /api/render): its progress shows here and in the jobs list; when it
 * is done the video can be opened (and, in the desktop app, shown in its folder).
 * "Advanced" (closed, its current choices in one line) holds the output
 * format, resolution, frame rate and bitrates; left alone, the project's
 * settings apply. The last choices are remembered in this browser.
 */
import type { JobSummary, RenderDefaults, RenderPerformance } from "../../../src/server/types.js";
import { marksRange } from "../../../src/core/marks.js";
import { api } from "../api.js";
import { desktop } from "../desktop.js";
import { h, leftText } from "./dom.js";
import { digestBlock } from "./digest-block.js";
import { pickFolder } from "./filebrowser.js";
import { iconButton, inlineIcon } from "./icons.js";
import { fmtNumber, t } from "../../../src/i18n/index.js";
import { gainLabel, LOUDNESS_TARGET } from "../../../src/core/loudness.js";
import {
  cleanAdvanced,
  FORMAT_EXT,
  RENDER_AUDIO_KBPS,
  RENDER_FORMATS,
  RENDER_FPS,
  RENDER_SHORT_SIDES,
  withFormatExt,
  type RenderAdvanced,
  type RenderFormat,
} from "../../../src/core/render-format.js";

export type RenderQuality = "hq" | "draft";
export interface RenderChoices {
  quality: RenderQuality;
  /** "marks": only between the in/out marks (when set). */
  part: "all" | "marks";
  performance: RenderPerformance;
  /** Format, size, frame rate, bitrates ({}: the project's settings). */
  advanced: RenderAdvanced;
  /** "Standard volume": the finished mix at -14 LUFS (final renders only). */
  loudness: boolean;
}

const STORE_KEY = "chrisCut.render";
/** Short side of draft renders (src/render/render.ts). */
const DRAFT_SHORT_SIDE = 480;
const DEFAULTS: RenderChoices = { quality: "hq", part: "all", performance: "max", advanced: {}, loudness: true };
/** Video bitrates offered (Mbit/s); empty: constant quality. */
const VIDEO_MBPS = [2, 4, 8, 12, 16, 25, 50] as const;

/** The choices of the last render (this browser). */
export function lastRenderChoices(): RenderChoices {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Partial<RenderChoices>;
    return {
      quality: v.quality === "draft" ? "draft" : "hq",
      part: v.part === "marks" ? "marks" : "all",
      performance: v.performance === "balanced" ? "balanced" : "max",
      advanced: (() => {
        const a = cleanAdvanced(v.advanced);
        return "error" in a ? {} : a;
      })(),
      loudness: v.loudness !== false,
    };
  } catch {
    return { ...DEFAULTS };
  }
}
function saveChoices(c: RenderChoices): void {
  localStorage.setItem(STORE_KEY, JSON.stringify(c));
}

export interface RenderEnv {
  message(text: string, kind?: "error" | "warn" | "info"): void;
  /** Saves pending edits before rendering. */
  flush(): Promise<void>;
  /** In/out marks of the timeline. */
  marks(): { in?: number; out?: number };
  /** The edit as the preview has it (null while loading). */
  timeline(): { width: number; height: number; fps: number; duration: number } | null;
  /** A job started here (shown in the jobs list too). */
  started(job: JobSummary): void;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
function fmtDur(t: number): string {
  const s = Math.max(0, Math.round(t));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${hh ? `${hh}:` : ""}${String(mm).padStart(hh ? 2 : 1, "0")}:${String(ss).padStart(2, "0")}`;
}
/** "−14.0 LUFS" (a real minus sign, the app's decimal mark). */
const fmtLufs = (v: number) => `${v < 0 ? "−" : ""}${fmtNumber(Math.abs(v), { minimumFractionDigits: Number.isInteger(v) ? 0 : 1, maximumFractionDigits: 1 })} LUFS`;
const fmtFps = (f: number) => (Number.isInteger(f) ? String(f) : f.toFixed(2).replace(/0+$/, ""));

export class RenderDialog {
  private dlg: HTMLDialogElement | null = null;
  private choices: RenderChoices = lastRenderChoices();
  private defaults: RenderDefaults | null = null;
  private jobId = "";
  private running = false;
  /** This render is a final one of the whole timeline: its done state shows the digest (19.1). */
  private whole = false;
  private digest: { el: HTMLElement; destroy(): void } | null = null;
  /** The file name was typed by the user: changing the quality keeps it. */
  private nameEdited = false;

  private folder = h("input", { type: "text", class: "rd-folder", spellcheck: false });
  private name = h("input", { type: "text", class: "rd-name", spellcheck: false });
  private summary = h("div", { class: "rd-summary" });
  private progress = h("div", { class: "rd-progress", hidden: true });
  private result = h("div", { class: "rd-result", hidden: true });
  private go = h("button", { class: "btn primary rd-start" }, inlineIcon("render", 16), h("span", {}, t("render.render")));
  private cancelBtn = h("button", { class: "btn rd-cancel" }, t("common.cancel"));
  private qualityBox = h("div", { class: "rd-choices", role: "radiogroup", "aria-label": t("render.quality") });
  private perfBox = h("div", { class: "rd-choices", role: "radiogroup", "aria-label": t("render.performance") });
  private partBox = h("div", { class: "rd-part" });
  private loudBox = h("div", { class: "rd-part rd-loud" });
  private adv = h("details", { class: "rd-adv" });
  /** Name extension the project's default output has (".mp4" or ".mov"). */
  private projectExt = ".mp4";

  constructor(private readonly env: RenderEnv) {
    this.go.onclick = () => void this.start();
    this.cancelBtn.onclick = () => {
      if (this.running) void api.cancel(this.jobId);
      else this.close();
    };
    this.name.oninput = () => (this.nameEdited = true);
  }

  get isOpen(): boolean {
    return !!this.dlg;
  }

  /** `part: "marks"`: opens with the marked range chosen (when there is one). */
  async open(o: { part?: "marks" } = {}): Promise<void> {
    if (this.dlg) return;
    await this.env.flush().catch(() => {});
    this.choices = lastRenderChoices();
    if (o.part === "marks" && marksRange(this.env.marks(), this.env.timeline()?.duration ?? 0)) this.choices.part = "marks";
    this.jobId = "";
    this.running = false;
    this.nameEdited = false;
    this.progress.hidden = true;
    this.result.hidden = true;
    this.go.hidden = false;
    this.go.disabled = false;
    this.cancelBtn.textContent = t("common.cancel");

    const choose = h("button", { class: "btn sm", onclick: () => void this.chooseFolder() }, inlineIcon("folder", 14), t("render.chooseSpace"));
    const dlg = h(
      "dialog",
      { class: "renderizar" },
      h(
        "header",
        {},
        h("span", { class: "rd-head-ico" }, inlineIcon("render", 18)),
        h("h2", {}, t("render.render")),
        iconButton("close", t("render.closeTip"), () => this.close(), { cls: "flat", key: "Esc", label: t("common.close") }),
      ),
      h(
        "div",
        { class: "body" },
        h("div", { class: "rd-label" }, t("render.quality")),
        this.qualityBox,
        h("div", { class: "rd-label" }, t("render.what")),
        this.partBox,
        h("div", { class: "rd-label" }, t("render.file")),
        h("div", { class: "set-row" }, h("span", {}, t("common.saveIn")), h("div", { class: "set-field" }, this.folder, choose)),
        h("div", { class: "set-row" }, h("span", {}, t("export.fileName")), h("div", { class: "set-field" }, this.name)),
        h("div", { class: "rd-label" }, t("render.performance")),
        this.perfBox,
        h("div", { class: "rd-label" }, t("render.sound")),
        this.loudBox,
        this.adv,
        this.summary,
        this.progress,
        this.result,
      ),
      h("footer", {}, h("span", { class: "spacer" }), this.cancelBtn, this.go),
    );
    dlg.addEventListener("cancel", (e) => {
      e.preventDefault();
      this.close();
    });
    dlg.addEventListener("close", () => {
      dlg.remove();
      if (this.dlg === dlg) this.dlg = null;
    });
    this.dlg = dlg;
    this.renderChoices();
    document.body.appendChild(dlg);
    dlg.showModal();
    try {
      this.defaults = await api.renderDefaults();
      this.setDefaultOutput();
    } catch (e) {
      this.env.message((e as Error).message, "error");
    }
    this.go.focus();
  }

  close(): void {
    this.dlg?.close();
  }

  /** Ctrl+Shift+M: a draft render at once, with the last performance choice. */
  async quickDraft(): Promise<void> {
    try {
      await this.env.flush();
      const tl = this.env.timeline();
      const range = marksRange(this.env.marks(), tl?.duration ?? 0);
      this.env.started(await api.render({ draft: true, range, performance: lastRenderChoices().performance }));
    } catch (e) {
      this.env.message((e as Error).message, "error");
    }
  }

  /** Job events from the server (WebSocket). */
  onJob(job: JobSummary): void {
    if (!this.dlg || job.id !== this.jobId) return;
    const pct = Math.round(job.progress * 100);
    if (job.status === "running" || job.status === "queued") {
      const stage =
        job.status === "queued" ? t("common.queued") : job.stage === "proxies" ? t("render.stageProxies") : job.stage === "legendas" ? t("render.stageCaptions") : t("render.stageRender");
      this.progress.hidden = false;
      this.progress.replaceChildren(
        h("div", { class: "rd-stage" }, h("span", {}, stage), h("b", {}, [`${pct}%`, job.status === "running" ? leftText(job.left) : ""].filter(Boolean).join(" · "))),
        h("div", { class: "bar-bg" }, h("div", { class: "bar-fg", style: { width: `${pct}%` } })),
      );
      return;
    }
    this.progress.hidden = true;
    this.running = false;
    this.setBusy(false);
    this.cancelBtn.textContent = t("common.close");
    this.result.hidden = false;
    if (job.status === "done") {
      this.go.disabled = false;
      const r = job.result as { output: string; warnings?: string[]; encoder?: string; width?: number; height?: number; duration?: number; loudness?: { target?: number; measured: number | null; gain: number; final: number | null; capped?: boolean } };
      // "Standard volume": what the finished sound measures; where it came from is the tooltip.
      const lv = r.loudness;
      const loud =
        lv && lv.final !== null
          ? h(
              "span",
              {
                class: `rd-loud-badge${lv.capped ? " warn" : ""}`,
                "data-tip":
                  lv.capped && lv.measured !== null
                    ? t("render.loudnessCapped", { from: fmtLufs(lv.measured), gain: gainLabel(lv.gain), lufs: fmtLufs(lv.target ?? LOUDNESS_TARGET) })
                    : lv.gain && lv.measured !== null
                      ? t("render.loudnessWas", { from: fmtLufs(lv.measured), gain: gainLabel(lv.gain) })
                      : t("render.loudnessKept"),
              },
              inlineIcon(lv.capped ? "warning" : "volume", 12),
              fmtLufs(lv.final),
            )
          : null;
      const open = h("a", { class: "btn sm primary rd-open", href: api.outputUrl(job.id), target: "_blank", rel: "noreferrer" }, inlineIcon("play", 14), t("render.openVideo"));
      const where = desktop
        ? h("button", { class: "btn sm rd-show", onclick: () => void desktop!.showInFolder(r.output) }, inlineIcon("folder", 14), t("render.showInFolder"))
        : h("button", { class: "btn sm rd-copy", onclick: () => void navigator.clipboard?.writeText(r.output).then(() => this.env.message(t("common.pathCopied"), "info")) }, t("common.copyPath"));
      const how = r.encoder && r.encoder !== "libx264" ? t("render.viaGpu") : r.encoder ? t("render.viaCpu") : "";
      this.result.className = "rd-result ok";
      this.result.replaceChildren(
        h("div", { class: "rd-done" }, inlineIcon("check", 16), h("b", {}, t("render.done")), h("span", { class: "hint" }, `${r.width ?? ""}×${r.height ?? ""} · ${fmtDur(r.duration ?? 0)}${how}`), loud),
        // The end of a long path is what matters: cut at the start (LRM keeps the extension in place).
        h("div", { class: "rd-path", title: r.output }, `\u200E${r.output}\u200E`),
        h("div", { class: "set-field" }, open, where),
        ...(r.warnings ?? []).map((w) => h("p", { class: "tr-warn" }, inlineIcon("warning", 13), w)),
      );
      this.digest?.destroy();
      this.digest = null;
      if (this.whole) {
        this.digest = digestBlock((text, kind) => this.env.message(text, kind));
        this.result.append(this.digest.el);
      }
    } else {
      this.jobId = "";
      this.go.disabled = false;
      this.result.className = "rd-result error";
      this.result.textContent = job.status === "canceled" ? t("render.canceled") : t("common.errorMsg", { error: job.error ?? "falhou" });
    }
  }

  // ---------------------------------------------------------------- internals

  private setChoice(patch: Partial<RenderChoices>): void {
    const q = this.choices.quality;
    const fmt = this.format();
    this.choices = { ...this.choices, ...patch };
    saveChoices(this.choices);
    if (patch.quality && patch.quality !== q && !this.nameEdited) this.setDefaultOutput();
    else if (this.format() !== fmt && this.name.value.trim()) this.name.value = withFormatExt(this.name.value.trim(), this.format());
    this.renderChoices();
  }

  private setAdvanced(patch: Partial<RenderAdvanced>): void {
    const a = { ...this.choices.advanced, ...patch };
    for (const k of Object.keys(a) as (keyof RenderAdvanced)[]) if (a[k] === undefined) delete a[k];
    this.setChoice({ advanced: a });
  }

  /** The format this render writes (drafts: always MP4). */
  private format(): RenderFormat {
    if (this.choices.quality === "draft") return "mp4";
    return this.choices.advanced.format ?? (this.projectExt === ".mov" ? "prores" : "mp4");
  }

  private setDefaultOutput(): void {
    const d = this.defaults;
    if (!d) return;
    this.projectExt = d.final.toLowerCase().endsWith(".mov") ? ".mov" : ".mp4";
    const full = this.choices.quality === "draft" ? d.draft : d.final;
    const i = full.lastIndexOf(d.sep);
    this.folder.value = full.slice(0, i);
    const name = full.slice(i + 1);
    this.name.value = this.choices.quality === "draft" ? name : withFormatExt(name, this.format());
    this.renderChoices();
  }

  private card(group: string, value: string, on: boolean, ico: string, title: string, text: string, pick: () => void): HTMLElement {
    const input = h("input", { type: "radio", name: group, value, checked: on });
    input.onchange = () => input.checked && pick();
    // The explanation is the tooltip: the card is its icon and its name.
    return h(
      "label",
      { class: `rd-choice${on ? " on" : ""}`, "data-value": value, "data-tip": text },
      input,
      h("span", { class: "rd-choice-ico" }, inlineIcon(ico, 18)),
      h("span", { class: "rd-choice-text" }, h("b", {}, title)),
    );
  }

  private renderChoices(): void {
    const c = this.choices;
    this.qualityBox.replaceChildren(
      this.card("rd-quality", "hq", c.quality === "hq", "render", t("render.hq"), t("render.hqHint"), () => this.setChoice({ quality: "hq" })),
      this.card("rd-quality", "draft", c.quality === "draft", "draft", t("render.draft"), t("render.draftHint", { size: DRAFT_SHORT_SIDE }), () =>
        this.setChoice({ quality: "draft" }),
      ),
    );
    this.perfBox.replaceChildren(
      this.card("rd-perf", "max", c.performance === "max", "gauge", t("render.max"), t("render.maxHint"), () => this.setChoice({ performance: "max" })),
      this.card("rd-perf", "balanced", c.performance === "balanced", "balance", t("render.balanced"), t("render.balancedHint"), () =>
        this.setChoice({ performance: "balanced" }),
      ),
    );
    const tl = this.env.timeline();
    const dur = tl?.duration ?? 0;
    const marks = marksRange(this.env.marks(), dur);
    const part = marks && c.part === "marks" ? "marks" : "all";
    const radio = (value: "all" | "marks", label: string, detail: string, disabled = false) => {
      const input = h("input", { type: "radio", name: "rd-part", value, checked: part === value, disabled });
      input.onchange = () => input.checked && this.setChoice({ part: value });
      return h(
        "label",
        { class: `rd-part-opt${disabled ? " disabled" : ""}`, "data-value": value, "data-tip": disabled ? detail : null },
        input,
        h("span", {}, label),
        disabled ? null : h("span", { class: "rd-part-detail" }, detail),
      );
    };
    this.partBox.replaceChildren(
      radio("all", t("render.all"), fmtDur(dur)),
      radio("marks", t("render.range"), marks ? `${fmtDur(marks.start)} → ${fmtDur(marks.end)} (${fmtDur(marks.end - marks.start)})` : t("render.rangeHint"), !marks),
    );
    // "Standard volume": a switch; what it does is its tooltip. Drafts never use it.
    const draft = c.quality === "draft";
    const sw = h("input", { type: "checkbox", checked: c.loudness && !draft, disabled: draft, "data-act": "rd-loudness", "aria-label": t("render.loudness") });
    sw.onchange = () => this.setChoice({ loudness: sw.checked });
    this.loudBox.replaceChildren(
      h(
        "label",
        { class: `rd-part-opt${draft ? " disabled" : ""}`, "data-tip": draft ? t("render.loudnessDraft") : t("render.loudnessTip", { lufs: fmtLufs(LOUDNESS_TARGET) }) },
        inlineIcon("volume", 15),
        h("span", {}, t("render.loudness")),
        h("span", { class: "rd-part-detail" }, fmtLufs(LOUDNESS_TARGET)),
        h("span", { class: "sw" }, sw, h("i", {})),
      ),
    );
    this.renderAdvanced();
    // Summary: what will come out.
    if (!tl) {
      this.summary.textContent = "";
      return;
    }
    const a = c.quality === "draft" ? {} : c.advanced;
    const fmt = this.format();
    const short = Math.min(tl.width, tl.height);
    const k = c.quality === "draft" ? DRAFT_SHORT_SIDE / short : a.shortSide ? a.shortSide / short : 1;
    const w = even(tl.width * k);
    const hgt = even(tl.height * k);
    const len = part === "marks" && marks ? marks.end - marks.start : dur;
    const sep = () => h("span", { class: "sep" }, "·");
    this.summary.replaceChildren(
      inlineIcon(fmt === "audio" ? "audio" : "video", 14),
      ...(fmt === "audio" ? [] : [h("span", {}, `${w}×${hgt}`), sep(), h("span", {}, `${fmtFps(a.fps ?? tl.fps)} fps`), sep()]),
      h("span", {}, fmtDur(len)),
      sep(),
      h("span", {}, FORMAT_EXT[fmt].slice(1).toUpperCase()),
      sep(),
      h("span", {}, c.quality === "draft" ? t("render.draftLower") : t("render.originals")),
      sep(),
      h("span", {}, c.performance === "balanced" ? t("render.balancedLower") : t("render.maxLower")),
    );
  }

  /** "Advanced": closed by default; its line says what differs from the project. */
  private renderAdvanced(): void {
    const draft = this.choices.quality === "draft";
    const a = this.choices.advanced;
    const tl = this.env.timeline();
    const fmt = this.format();
    const audio = fmt === "audio";
    const select = <T extends string | number>(cls: string, value: T | undefined, options: [T | "", string][], pick: (v: T | undefined) => void, disabled = false) => {
      const el = h("select", { class: cls, disabled }, ...options.map(([v, label]) => h("option", { value: String(v), selected: String(v) === String(value ?? "") }, label)));
      el.onchange = () => {
        const raw = el.value;
        const found = options.find(([v]) => String(v) === raw)?.[0];
        pick(found === "" || found === undefined ? undefined : (found as T));
      };
      return el;
    };
    const field = (label: string, tip: string, ctl: HTMLElement) => h("label", { class: "rd-adv-f", "data-tip": tip }, h("span", {}, label), ctl);
    const proj = (v: string) => t("render.fromProject", { value: v });
    const short = tl ? Math.min(tl.width, tl.height) : 0;
    const resLabel = (s: number) => (s === 2160 ? "4K (2160p)" : `${s}p`);
    const formatSel = select<RenderFormat>("rd-format", a.format, [["", proj(this.projectExt === ".mov" ? t("render.fmt_prores") : t("render.fmt_mp4"))], ...RENDER_FORMATS.map((f) => [f, t(`render.fmt_${f}`)] as [RenderFormat, string])], (v) => this.setAdvanced({ format: v }));
    const resSel = select<number>("rd-res", a.shortSide, [["", proj(tl ? `${tl.width}×${tl.height}` : "")], ...RENDER_SHORT_SIDES.filter((s) => s !== short).map((s) => [s, resLabel(s)] as [number, string])], (v) => this.setAdvanced({ shortSide: v }), audio);
    const fpsSel = select<number>("rd-fps", a.fps, [["", proj(tl ? `${fmtFps(tl.fps)} fps` : "")], ...RENDER_FPS.filter((f) => f !== tl?.fps).map((f) => [f, `${fmtFps(f)} fps`] as [number, string])], (v) => this.setAdvanced({ fps: v }), audio);
    const vSel = select<number>("rd-vbr", a.videoKbps, [["", t("render.auto")], ...VIDEO_MBPS.map((m) => [m * 1000, `${m} Mbps`] as [number, string])], (v) => this.setAdvanced({ videoKbps: v }), audio || fmt === "prores");
    const aSel = select<number>("rd-abr", a.audioKbps, [["", t("render.auto")], ...RENDER_AUDIO_KBPS.map((k) => [k, `${k} kbps`] as [number, string])], (v) => this.setAdvanced({ audioKbps: v }), fmt === "prores");
    const changed = Object.keys(a).length > 0;
    // The summary line: only what differs from the project, else "as the project".
    const bits = [
      a.format ? t(`render.fmt_${a.format}`) : "",
      a.shortSide && !audio ? resLabel(a.shortSide) : "",
      a.fps && !audio ? `${fmtFps(a.fps)} fps` : "",
      a.videoKbps && !audio && fmt !== "prores" ? `${a.videoKbps / 1000} Mbps` : "",
      a.audioKbps && fmt !== "prores" ? `${a.audioKbps} kbps` : "",
    ].filter(Boolean);
    const open = this.adv.open;
    // Rebuilt on every change: the focused control gets the focus back (else Esc and Tab stop working).
    const had = this.adv.contains(document.activeElement) ? (document.activeElement as HTMLElement).className.split(" ")[0] : "";
    this.adv.replaceChildren(
      h(
        "summary",
        { "data-tip": draft ? t("render.advDraft") : null },
        h("span", {}, t("render.advanced")),
        h("span", { class: "rd-adv-line" }, draft ? t("render.draft") : bits.length ? bits.join(" · ") : t("render.asProject")),
        changed && !draft ? iconButton("undo", t("render.advReset"), (e) => (e.preventDefault(), this.setChoice({ advanced: {} })), { cls: "sm flat", data: { act: "adv-reset" } }) : null,
      ),
      h(
        "div",
        { class: "rd-adv-grid" },
        field(t("render.format"), t("render.formatTip"), formatSel),
        field(t("render.resolution"), t("render.resolutionTip"), resSel),
        field(t("render.fps"), t("render.fpsTip"), fpsSel),
        field(t("render.videoBitrate"), t("render.videoBitrateTip"), vSel),
        field(t("render.audioBitrate"), t("render.audioBitrateTip"), aSel),
      ),
    );
    this.adv.open = open && !draft;
    if (had) ((had.startsWith("rd-") && this.adv.querySelector<HTMLElement>(`.${had}`)) || (this.adv.firstElementChild as HTMLElement)).focus();
    (this.adv.firstElementChild as HTMLElement).onclick = (e) => {
      if (draft) e.preventDefault();
    };
    this.adv.classList.toggle("off", draft);
    if (draft) this.adv.querySelectorAll("select").forEach((el) => (el.disabled = true));
  }

  private setBusy(busy: boolean): void {
    for (const el of this.dlg?.querySelectorAll<HTMLInputElement | HTMLButtonElement>(".body input, .body button") ?? []) el.disabled = busy;
    this.go.disabled = busy;
    if (!busy) this.renderChoices();
  }

  private async chooseFolder(): Promise<void> {
    const p = await pickFolder({ title: t("render.whereTitle"), ok: t("common.chooseFolder"), start: this.folder.value });
    if (p) this.folder.value = p;
  }

  private async start(): Promise<void> {
    const folder = this.folder.value.trim();
    let name = this.name.value.trim();
    if (!folder || !name) return this.env.message(t("render.chooseFile"), "error");
    if (!/\.[a-z0-9]{2,4}$/i.test(name)) name += FORMAT_EXT[this.format()];
    const sep = this.defaults?.sep ?? (folder.includes("\\") ? "\\" : "/");
    const output = folder.endsWith(sep) ? folder + name : folder + sep + name;
    const tl = this.env.timeline();
    const marks = marksRange(this.env.marks(), tl?.duration ?? 0);
    const range = this.choices.part === "marks" ? marks : undefined;
    try {
      await this.env.flush();
      const draft = this.choices.quality === "draft";
      const advanced = draft || !Object.keys(this.choices.advanced).length ? undefined : this.choices.advanced;
      const job = await api.render({ draft, output, range, performance: this.choices.performance, advanced, ...(draft ? {} : { loudness: this.choices.loudness }) });
      this.whole = !draft && !range;
      this.jobId = job.id;
      this.running = true;
      this.result.hidden = true;
      this.setBusy(true);
      this.cancelBtn.textContent = t("render.cancelRender");
      this.cancelBtn.disabled = false;
      this.env.started(job);
      this.onJob(job);
      // A short render can end before its id was known here: its events went by unread. Its state now, once.
      const now = await api.job(job.id).catch(() => null);
      if (now && this.running && this.jobId === job.id) this.onJob(now);
    } catch (e) {
      this.env.message((e as Error).message, "error");
    }
  }
}
