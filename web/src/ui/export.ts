/**
 * "Exportar projeto" dialog: pick a destination, what to take along (media
 * groups, rendered videos, transcripts, memory) with a "select all" box, and,
 * under "More options", whole files (default) or only the used parts, and
 * unused media. "Exportar como .zip" (footer) writes a single .zip instead
 * of a folder.
 * The server works out the plan (POST /api/export/plan) on every change and
 * runs the export as a job (POST /api/export).
 */
import { folderName } from "../../../src/core/folder-names.js";
import { iconButton, inlineIcon } from "./icons.js";
import type { ExportOptions, ExportPlanSummary, ExportResult } from "../../../src/core/export-plan.js";
import type { JobSummary } from "../../../src/server/types.js";
import { desktop } from "../desktop.js";
import { api } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { fmtBytes, h } from "./dom.js";
import { pickFolder } from "./filebrowser.js";
import { DriveExportTarget, driveResultView } from "./drive.js";
import type { DriveUploadResult } from "../../../src/server/drive-types.js";
import { fmtDate as fmtLocaleDate, t, tn } from "../../../src/i18n/index.js";

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((data as { error?: string }).error || `HTTP ${r.status}`);
  return data as T;
}

/** Shown as the row's tooltip. */
const GROUP_HINT: Partial<Record<string, string>> = {
  hyperframes: t("export.whatAnim"),
  subtitles: t("export.whatCaptions"),
  fonts: t("export.whatFonts"),
  transcripts: `.chris-cache/${folderName("transcripts")}`,
  memory: folderName("memory"),
};

const fmtDate = (ms: number) =>
  fmtLocaleDate(ms, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

export class ExportDialog {
  private dlg: HTMLDialogElement | null = null;
  private plan: ExportPlanSummary | null = null;
  private options: ExportOptions | null = null;
  private jobId = "";
  /** An export job is running (the close button cancels it). */
  private running = false;
  private seq = 0;
  private timer = 0;

  private dest = h("input", { type: "text", class: "ex-dest", spellcheck: false });
  private folder = h("input", { type: "text", class: "ex-folder", spellcheck: false });
  private folderLabel = h("span", { class: "ex-folder-label" }, t("export.folderName"));
  private groupsEl = h("div", { class: "ex-groups" });
  private all = h("input", { type: "checkbox", class: "ex-all-box" });
  private more = h("details", { class: "ex-more" });
  private unused = h("input", { type: "checkbox" });
  private modeCopy = h("input", { type: "radio", name: "ex-mode", value: "copy" });
  private modeTrim = h("input", { type: "radio", name: "ex-mode", value: "trim" });
  private margin = h("input", { type: "number", min: "0", max: "10", step: "0.5", class: "ex-margin" });
  private zip = h("input", { type: "checkbox" });
  private total = h("div", { class: "ex-total" });
  private warnings = h("div", { class: "ex-warnings" });
  private progress = h("div", { class: "ex-progress", hidden: true });
  private result = h("div", { class: "ex-result", hidden: true });
  private go = h("button", { class: "btn primary" }, t("export.export"));
  private closeBtn = h("button", { class: "btn" }, t("common.cancel"));
  /** "Este computador | Google Drive". */
  private target: DriveExportTarget;
  private destRow = h("div", { class: "set-row" });

  constructor(
    private readonly store: EditorStore,
    private readonly env: { message(text: string, kind?: "error" | "warn" | "info"): void },
  ) {
    this.all.onchange = () =>
      this.change((o) => {
        for (const g of this.plan?.groups ?? []) if (!g.empty) o.groups[g.key] = this.all.checked;
      });
    this.unused.onchange = () => this.change((o) => (o.includeUnused = this.unused.checked));
    this.modeCopy.onchange = this.modeTrim.onchange = () => this.change((o) => (o.mode = this.modeTrim.checked ? "trim" : "copy"));
    this.margin.oninput = () =>
      this.change((o) => {
        const v = Number(this.margin.value);
        if (Number.isFinite(v)) o.margin = Math.min(10, Math.max(0, v));
      }, 300);
    this.zip.onchange = () => {
      this.folderLabel.textContent = this.zip.checked ? t("export.fileName") : t("export.folderName");
      this.change((o) => (o.zip = this.zip.checked));
    };
    this.go.onclick = () => void this.start();
    this.closeBtn.onclick = () => this.close();
    this.target = new DriveExportTarget(env.message);
    this.target.onChange((drive) => (this.destRow.hidden = drive));
  }

  get isOpen(): boolean {
    return !!this.dlg;
  }

  async open(): Promise<void> {
    if (this.dlg) return;
    await this.store.flush().catch(() => {});
    this.jobId = "";
    this.running = false;
    this.plan = null;
    this.options = null;
    this.progress.hidden = true;
    this.result.hidden = true;
    this.go.disabled = true;
    this.go.hidden = false;
    this.closeBtn.textContent = t("common.cancel");
    this.groupsEl.replaceChildren(h("p", { class: "hint" }, t("export.computing")));
    const choose = h("button", { class: "btn sm", onclick: () => void this.chooseDest() }, t("common.choose"));
    this.destRow.replaceChildren(h("span", {}, t("common.saveIn")), h("div", { class: "set-field" }, this.dest, choose));
    this.target.reset();
    this.more.open = false;
    this.more.replaceChildren(
      h("summary", {}, t("export.moreOptions")),
      h("label", { class: "ex-check" }, this.modeCopy, t("export.copyWhole")),
      h("label", { class: "ex-check" }, this.modeTrim, t("export.trimTo"), this.margin, " s"),
      h("p", { class: "hint ex-sub" }, t("export.trimHint")),
      h("label", { class: "ex-check" }, this.unused, t("export.unused")),
    );
    const dlg = h(
      "dialog",
      { class: "exportar" },
      h("header", {}, h("h2", {}, t("export.title")), iconButton("close", t("common.close"), () => this.close(), { cls: "flat", key: "Esc" })),
      h(
        "div",
        { class: "body" },
        this.target.el,
        this.destRow,
        h("div", { class: "set-row" }, this.folderLabel, h("div", { class: "set-field" }, this.folder)),
        h("div", { class: "ex-head" }, h("label", { class: "ex-all" }, this.all, h("span", {}, t("export.what"))), h("span", { class: "spacer" }), this.total),
        this.groupsEl,
        this.warnings,
        this.more,
        this.progress,
        this.result,
      ),
      h("footer", {}, h("label", { class: "ex-check ex-zip" }, this.zip, t("export.asZip")), h("span", { class: "spacer" }), this.closeBtn, this.go),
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
    document.body.appendChild(dlg);
    dlg.showModal();
    try {
      const plan = await post<ExportPlanSummary>("/api/export/plan", {});
      this.dest.value = plan.defaultDest;
      this.folder.value = plan.defaultFolderName;
      this.show(plan);
    } catch (e) {
      this.groupsEl.replaceChildren(h("p", { class: "tr-error" }, (e as Error).message));
    }
  }

  close(): void {
    if (this.running) {
      // The button cancels the export.
      void fetch(`/api/jobs/${this.jobId}/cancel`, { method: "POST" });
      return;
    }
    this.dlg?.close();
  }

  /** Job events from the server (WebSocket). */
  onJob(job: JobSummary): void {
    if (!this.dlg || job.id !== this.jobId) return;
    const pct = Math.round(job.progress * 100);
    if (job.status === "running" || job.status === "queued") {
      this.progress.hidden = false;
      this.progress.replaceChildren(
        h("div", { class: "ex-stage" }, job.status === "queued" ? t("common.queued") : `${pct}% — ${job.stage === "zip" ? t("export.zipping") : (job.stage ?? "")}`),
        h("div", { class: "bar-bg" }, h("div", { class: "bar-fg", style: { width: `${pct}%` } })),
      );
      return;
    }
    this.progress.hidden = true;
    this.running = false;
    this.closeBtn.textContent = t("common.close");
    this.go.disabled = false;
    this.setBusy(false);
    if (job.status === "done") {
      const r = job.result as ExportResult;
      this.go.hidden = true;
      this.showResult(r);
    } else {
      this.jobId = "";
      this.result.hidden = false;
      this.result.className = "ex-result error";
      this.result.textContent = job.status === "canceled" ? t("export.canceled") : t("common.errorMsg", { error: job.error ?? "falhou" });
    }
  }

  private showResult(r: ExportResult & { drive?: DriveUploadResult }): void {
    this.result.hidden = false;
    this.result.className = "ex-result ok";
    if (r.drive) return void this.result.replaceChildren(driveResultView(r.drive));
    const row = (label: string, p: string) => {
      const input = h("input", { type: "text", readOnly: true, value: p, class: "ex-path" });
      input.onfocus = () => input.select();
      return h(
        "div",
        { class: "set-row" },
        h("span", {}, label),
        h(
          "div",
          { class: "set-field" },
          input,
          desktop
            ? h("button", { class: "btn sm", onclick: () => void desktop!.showInFolder(p) }, t("common.showInFolder"))
            : h("button", { class: "btn sm", onclick: () => void navigator.clipboard?.writeText(p).then(() => this.env.message(t("common.pathCopied"), "info")) }, t("common.copyPath")),
        ),
      );
    };
    this.result.replaceChildren(
      h("b", {}, r.zip ? t("export.doneZip", { files: tn("common.files", r.files) }) : t("export.doneDir", { files: tn("common.files", r.files), size: fmtBytes(r.bytes) })),
      r.zip ? row(".zip", r.zip) : row(t("export.folder"), (desktop ? r.project : r.dir) ?? ""),
    );
  }

  private setBusy(busy: boolean): void {
    for (const el of this.dlg?.querySelectorAll<HTMLInputElement | HTMLButtonElement>(".body input, .body button") ?? []) {
      if (el.classList.contains("ex-path")) continue;
      el.disabled = busy;
    }
  }

  private async chooseDest(): Promise<void> {
    const p = await pickFolder({ title: t("export.whereTitle"), ok: t("common.chooseFolder"), start: this.dest.value || this.plan?.defaultDest });
    if (p) this.dest.value = p;
  }

  /** Changes the options and recomputes the plan (debounced for typing). */
  private change(fn: (o: ExportOptions) => void, delay = 0): void {
    if (!this.options) return;
    fn(this.options);
    // A plan already on its way was made with the old options: ignore it (it would undo this change on screen).
    this.seq++;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.refresh(), delay);
  }

  private async refresh(): Promise<void> {
    if (!this.options) return;
    const seq = ++this.seq;
    try {
      const plan = await post<ExportPlanSummary>("/api/export/plan", { options: this.options });
      if (seq === this.seq && this.dlg) this.show(plan);
    } catch (e) {
      this.env.message((e as Error).message, "error");
    }
  }

  private show(plan: ExportPlanSummary): void {
    this.plan = plan;
    this.options = structuredClone(plan.options);
    const o = this.options;
    this.unused.checked = o.includeUnused;
    this.modeCopy.checked = o.mode === "copy";
    this.modeTrim.checked = o.mode === "trim";
    if (document.activeElement !== this.margin) this.margin.value = String(o.margin);
    this.margin.disabled = o.mode !== "trim";
    this.zip.checked = o.zip;
    this.folderLabel.textContent = o.zip ? t("export.fileName") : t("export.folderName");
    const full = plan.groups.filter((g) => !g.empty);
    const empty = plan.groups.filter((g) => g.empty);
    const on = full.filter((g) => o.groups[g.key] ?? g.selected).length;
    this.all.checked = full.length > 0 && on === full.length;
    this.all.indeterminate = on > 0 && on < full.length;
    this.all.disabled = !full.length;
    const files = (n: number) => tn("common.files", n);
    this.groupsEl.replaceChildren(
      ...full.map((g) => {
        const box = h("input", { type: "checkbox", checked: g.selected });
        box.dataset.group = g.key;
        box.onchange = () => this.change((x) => (x.groups[g.key] = box.checked));
        const many = g.key === "renders" && plan.renders.length > 1;
        const only = g.key === "renders" && plan.renders.length === 1 ? plan.renders[0] : null;
        const row = h(
          "label",
          { class: "ex-group", title: GROUP_HINT[g.key] ?? "" },
          box,
          h("span", { class: "n" }, g.label),
          only ? h("span", { class: "hint" }, only.path) : null,
          h("span", { class: "spacer" }),
          h("span", { class: "sz" }, many ? files(g.count) : `${files(g.count)} · ${g.estimated ? "~" : ""}${fmtBytes(g.bytes)}`),
        );
        if (!many) return row;
        // Several rendered videos (out/): one checkbox each.
        const list = h(
          "div",
          { class: "ex-renders" },
          ...plan.renders.map((r) => {
            const b = h("input", { type: "checkbox", checked: r.selected, disabled: !g.selected });
            b.dataset.render = r.path;
            b.onchange = () =>
              this.change((x) => {
                const set = new Set(x.renders ?? []);
                if (b.checked) set.add(r.path);
                else set.delete(r.path);
                x.renders = plan.renders.map((y) => y.path).filter((p) => set.has(p));
              });
            return h(
              "label",
              { class: "ex-render" },
              b,
              h("span", { class: "n" }, r.path),
              h("span", { class: "spacer" }),
              h("span", { class: "sz" }, `${fmtBytes(r.bytes)} · ${fmtDate(r.mtimeMs)}`),
            );
          }),
        );
        return h("div", {}, row, list);
      }),
      ...(empty.length ? [h("p", { class: "hint ex-empty" }, t("export.nothing", { groups: empty.map((g) => g.label).join(", ") }))] : []),
    );
    this.total.textContent = `${plan.estimated ? "~" : ""}${fmtBytes(plan.totalBytes)} · ${files(plan.files.length + 1)}${o.zip ? t("export.inZip") : ""}`;
    this.total.title = plan.estimated ? t("export.estimated") : "";
    this.warnings.replaceChildren(...plan.warnings.map((w) => h("p", { class: "tr-warn" }, inlineIcon("warning", 13), w)));
    this.go.disabled = this.running;
  }

  private async start(): Promise<void> {
    if (!this.options) return;
    const drive = this.target.isDrive;
    if (drive && !this.target.ready) {
      this.env.message(t("export.googleFirst"), "warn");
      return;
    }
    const dest = drive ? "" : this.dest.value.trim();
    if (!dest && !drive) {
      this.env.message(t("export.chooseFolder"), "warn");
      return;
    }
    this.result.hidden = true;
    this.go.disabled = true;
    try {
      await this.store.flush().catch(() => {});
      const options = drive ? { ...this.options, drive: { folderId: this.target.folderId } } : this.options;
      const job = await post<JobSummary>("/api/export", { dest, folderName: this.folder.value.trim() || undefined, options });
      this.jobId = job.id;
      this.running = true;
      this.setBusy(true);
      this.closeBtn.textContent = t("export.cancelExport");
      this.onJob(job);
      // A small export can end before its id was known here: its events went by unread. Its state now, once.
      const now = await api.job(job.id).catch(() => null);
      if (now && this.running && this.jobId === job.id) this.onJob(now);
    } catch (e) {
      this.go.disabled = false;
      this.result.hidden = false;
      this.result.className = "ex-result error";
      this.result.textContent = (e as Error).message;
    }
  }
}
