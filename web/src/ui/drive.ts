/**
 * Google Drive in the UI: the Settings section (OAuth client, connect,
 * disconnect), the Drive folder browser, the export destination switch and
 * the "Abrir projeto do Google Drive" dialog. Talks to /api/drive/* (see
 * src/server/google-drive.ts). With the drive.file scope the app only sees
 * what it created (the "ChrisCut" folder) and what the user picks in the
 * Google Picker, which opens in its own window (/drive-picker).
 */
import { iconButton, inlineIcon } from "./icons.js";
import type {
  DriveImportResult,
  DriveInspect,
  DriveItem,
  DriveListing,
  DrivePickedDoc,
  DrivePickerState,
  DriveProject,
  DriveStatus,
  DriveUploadResult,
} from "../../../src/server/drive-types.js";
import type { JobSummary } from "../../../src/server/types.js";
import { desktop } from "../desktop.js";
import { fmtBytes, h } from "./dom.js";
import { PROJECT_TOO_NEW, updateRequiredView } from "./update-required.js";
import { pickFolder } from "./filebrowser.js";
import { fmtDate, t, tn } from "../../../src/i18n/index.js";
import { secretField } from "./secret-field.js";

const CONSOLE_HELP = "https://console.cloud.google.com/apis/credentials";
/** The folder the app creates in My Drive (APP_FOLDER in src/server/google-drive.ts). */
const APP_FOLDER_NAME = "ChrisCut";

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error((data as { error?: string }).error || `HTTP ${r.status}`) as Error & { auth?: boolean };
    e.auth = !!(data as { auth?: boolean }).auth;
    if (e.auth) notifyDrive();
    throw e;
  }
  return data as T;
}

export const driveApi = {
  status: () => call<DriveStatus>("GET", "/api/drive/status"),
  setClient: (o: { clientId?: string | null; clientSecret?: string | null; pickerApiKey?: string | null; appId?: string | null }) => call<DriveStatus>("PUT", "/api/drive/client", o),
  connect: () => call<{ url: string; opened: boolean }>("POST", "/api/drive/connect", {}),
  cancel: () => call<DriveStatus>("POST", "/api/drive/cancel", {}),
  disconnect: () => call<DriveStatus>("POST", "/api/drive/disconnect", {}),
  list: (folder: string, pageToken?: string) =>
    call<DriveListing>("GET", `/api/drive/list?folder=${encodeURIComponent(folder)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`),
  createFolder: (parent: string, name: string) => call<DriveItem>("POST", "/api/drive/folder", { parent, name }),
  projects: () => call<DriveProject[]>("GET", "/api/drive/projects"),
  inspect: (folder: string) => call<DriveInspect>("GET", `/api/drive/inspect?folder=${encodeURIComponent(folder)}`),
  import: (o: { folderId?: string; zip?: string; project?: string; dest?: string }) => call<JobSummary>("POST", "/api/drive/import", o),
  job: (id: string) => call<JobSummary>("GET", `/api/jobs/${encodeURIComponent(id)}`),
  cancelJob: (id: string) => call<unknown>("POST", `/api/jobs/${encodeURIComponent(id)}/cancel`, {}),
  picker: (mode: "folder" | "import") => call<{ session: string; url: string }>("POST", "/api/drive/picker", { mode }),
  pickerState: (session: string) => call<DrivePickerState>("GET", `/api/drive/picker/${encodeURIComponent(session)}`),
};

// ------------------------------------------------------------------ live status

const listeners = new Set<() => void>();
/** The connection changed (WebSocket event "drive", or a 401 from a Drive route). */
export function notifyDrive(): void {
  for (const fn of [...listeners]) fn();
}
function onDrive(el: HTMLElement, fn: () => void): void {
  const wrapped = () => {
    if (!el.isConnected) listeners.delete(wrapped);
    else fn();
  };
  listeners.add(wrapped);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Opens a URL of this server in a new window/tab (desktop: an app window). */
function openWindow(url: string, pre?: Window | null): Window | null {
  if (pre && !pre.closed) {
    pre.location.href = url;
    return pre;
  }
  return window.open(url, "_blank", "popup,width=1000,height=720");
}

/**
 * Starts the Google sign-in and waits until it finishes (connected, failed or
 * canceled). In a browser the consent page opens in a new tab.
 */
export async function connectDrive(): Promise<DriveStatus> {
  // Opened during the click, so the browser does not block it.
  const pre = desktop ? null : window.open("about:blank", "_blank");
  let r: { url: string; opened: boolean };
  try {
    r = await driveApi.connect();
  } catch (e) {
    pre?.close();
    throw e;
  }
  if (!r.opened) openWindow(r.url, pre);
  else pre?.close();
  notifyDrive();
  for (;;) {
    await sleep(1000);
    const s = await driveApi.status();
    if (!s.pending) {
      notifyDrive();
      return s;
    }
  }
}

/** Opens the Google Picker in its own window and waits for the choice (null: canceled). */
export async function pickInGoogle(mode: "folder" | "import"): Promise<DrivePickedDoc[] | null> {
  const pre = desktop ? null : window.open("about:blank", "_blank", "popup,width=1000,height=720");
  let s: { session: string; url: string };
  try {
    s = await driveApi.picker(mode);
  } catch (e) {
    pre?.close();
    throw e;
  }
  const w = openWindow(s.url, pre);
  for (let i = 0; i < 15 * 60; i++) {
    await sleep(1000);
    const st = await driveApi.pickerState(s.session).catch(() => ({ state: "canceled" }) as DrivePickerState);
    if (st.state === "picked") return st.docs;
    if (st.state === "canceled") return null;
    if (w && w.closed && i > 2) {
      // Closed without an answer (the page reports it on unload; give it a moment).
      await sleep(800);
      const last = await driveApi.pickerState(s.session).catch(() => ({ state: "canceled" }) as DrivePickerState);
      return last.state === "picked" ? last.docs : null;
    }
  }
  return null;
}

// ------------------------------------------------------------------ Settings

/** The "Google Drive" section of Settings (also shown in the import dialog when not connected). */
export function driveSettingsSection(showStatus: (text: string, kind?: "ok" | "error" | "") => void = () => {}): HTMLElement {
  const box = h("div", { class: "drive-settings" });
  const clientId = h("input", { type: "text", placeholder: "…apps.googleusercontent.com", autocomplete: "off", spellcheck: false, class: "drive-client-id" });
  const secret = h("input", { type: "password", placeholder: t("drive.clientSecret"), autocomplete: "off", spellcheck: false, class: "drive-client-secret" });
  const pickerKey = h("input", { type: "password", placeholder: t("drive.pickerKey"), autocomplete: "off", spellcheck: false, class: "drive-picker-key" });
  const appId = h("input", { type: "text", placeholder: t("drive.projectNumber"), autocomplete: "off", spellcheck: false, class: "drive-app-id" });
  const save = h("button", { class: "btn sm" }, t("common.save"));
  const acct = h("div", { class: "drive-acct" });
  const actions = h("div", { class: "set-field drive-actions" });
  const source = h("p", { class: "hint" });
  // What the app can reach: its own folder plus what the person picks (drive.file scope).
  const folder = h("div", { class: "drive-folder-info", "data-tip": t("drive.folderTip") }, inlineIcon("folder", 14), h("span", {}, `${t("drive.myDrive")} › ${APP_FOLDER_NAME}`));
  const row = (label: string, ...field: HTMLElement[]) => h("label", { class: "drive-srow" }, h("span", {}, label), h("div", { class: "set-field" }, ...field));

  const show = (s: DriveStatus) => {
    // An installer brings its own OAuth client: the client fields are only for running from the code.
    const builtIn = s.source === "build";
    for (const el of config) el.hidden = builtIn;
    folder.hidden = !s.connected;
    if (document.activeElement !== clientId) clientId.value = s.clientId ?? "";
    secret.placeholder = s.clientSecretHint ? t("drive.secretSaved", { hint: s.clientSecretHint }) : t("drive.clientSecret");
    pickerKey.placeholder = s.pickerApiKeyHint ? t("drive.keySaved", { hint: s.pickerApiKeyHint }) : t("drive.pickerKey");
    if (document.activeElement !== appId) appId.value = s.appId ?? "";
    source.textContent =
      s.source === "env"
        ? t("drive.envClient")
        : s.source === "build"
          ? t("drive.builtinClient")
          : "";
    actions.replaceChildren();
    if (s.connected) {
      acct.className = "drive-acct ok";
      acct.textContent = t("drive.connected", { as: s.email ? t("drive.as", { email: s.email }) : "" });
      actions.append(
        h("button", { class: "btn sm drive-disconnect", onclick: async () => {
          if (!confirm(t("drive.disconnectConfirm"))) return;
          try {
            show(await driveApi.disconnect());
            showStatus(t("drive.disconnected"));
          } catch (e) {
            showStatus((e as Error).message, "error");
          }
        } }, t("drive.disconnect")),
      );
    } else if (s.pending) {
      acct.className = "drive-acct";
      acct.textContent = t("drive.finishLogin");
      actions.append(h("button", { class: "btn sm", onclick: async () => show(await driveApi.cancel()) }, t("common.cancel")));
    } else {
      acct.className = "drive-acct none";
      acct.textContent = s.error ?? (s.configured ? t("drive.notConnected") : t("drive.needClient"));
      const b = h("button", { class: "btn primary sm drive-connect", disabled: !s.configured }, t("drive.connect"));
      b.onclick = async () => {
        try {
          const r = await connectDrive();
          show(r);
          if (r.connected) showStatus(t("drive.connectedOk"), "ok");
          else if (r.error) showStatus(r.error, "error");
        } catch (e) {
          showStatus((e as Error).message, "error");
        }
      };
      actions.append(b);
    }
  };
  const refresh = () => void driveApi.status().then(show, (e) => showStatus((e as Error).message, "error"));
  save.onclick = async () => {
    const patch: Parameters<typeof driveApi.setClient>[0] = { clientId: clientId.value.trim(), appId: appId.value.trim() };
    if (secret.value.trim()) patch.clientSecret = secret.value.trim();
    if (pickerKey.value.trim()) patch.pickerApiKey = pickerKey.value.trim();
    try {
      show(await driveApi.setClient(patch));
      secret.value = "";
      pickerKey.value = "";
      showStatus(t("drive.configSaved"), "ok");
    } catch (e) {
      showStatus((e as Error).message, "error");
    }
  };
  const config = [
    h(
      "p",
      { class: "hint" },
      t("drive.lead1"),
      h("a", { href: CONSOLE_HELP, target: "_blank", rel: "noreferrer" }, "console.cloud.google.com"),
      t("drive.lead2"),
    ),
    row(t("drive.clientId"), clientId),
    row(t("drive.clientSecretLabel"), secretField(secret)),
    row(t("drive.pickerKeyLabel"), secretField(pickerKey)),
    row(t("drive.projectNumberLabel"), appId, save),
    source,
  ];
  box.append(...config, acct, folder, actions);
  onDrive(box, refresh);
  refresh();
  return box;
}

// ------------------------------------------------------------------ folder browser

export interface DriveFolder {
  id: string;
  /** "ChrisCut › Clientes". */
  label: string;
}

const crumbLabel = (p: { name: string }[]) => p.map((x) => x.name).join(" › ");

/** Chooses a Drive folder (the app's folder tree, or another one through the Google Picker). */
export async function pickDriveFolder(o: { title?: string; start?: string } = {}): Promise<DriveFolder | null> {
  let done: (v: DriveFolder | null) => void = () => {};
  const result = new Promise<DriveFolder | null>((r) => (done = r));
  const status = await driveApi.status().catch(() => null);
  const dlg = h("dialog", { class: "fsdlg folder drive-browser" });
  const crumbs = h("div", { class: "drive-crumbs" });
  const listing = h("div", { class: "fs-list" });
  const places = h("div", { class: "fs-places" });
  const ok = h("button", { class: "btn primary" }, t("common.chooseFolder"));
  const info = h("span", { class: "fs-count" }, t("filebrowser.folderHint"));
  let current: DriveListing | null = null;
  const close = (v: DriveFolder | null) => {
    dlg.close();
    dlg.remove();
    done(v);
  };
  const go = async (folder: string, pageToken?: string) => {
    if (!pageToken) listing.replaceChildren(h("p", { class: "hint" }, t("common.loading")));
    let l: DriveListing;
    try {
      l = await driveApi.list(folder, pageToken);
    } catch (e) {
      listing.replaceChildren(h("p", { class: "tr-error" }, (e as Error).message));
      return;
    }
    current = l;
    crumbs.replaceChildren(
      ...l.path.flatMap((p, i) => [
        ...(i ? [h("span", { class: "sep" }, "›")] : []),
        h("button", { class: "crumb", disabled: i === l.path.length - 1 || p.id === "root", onclick: () => void go(p.id) }, p.name),
      ]),
    );
    const rows = l.items.map((it) =>
      it.kind === "folder"
        ? h("div", { class: "fs-row dir", "data-id": it.id, onclick: () => void go(it.id) }, inlineIcon("folder", 14), it.name)
        : h("div", { class: "fs-row file drive-file" }, h("span", { class: "n" }, it.name), it.size !== undefined ? h("em", {}, fmtBytes(it.size)) : null),
    );
    const more = l.nextPageToken ? h("button", { class: "btn sm", onclick: () => void go(folder, l.nextPageToken) }, t("drive.loadMore")) : null;
    if (pageToken) {
      listing.querySelector(".drive-more")?.remove();
      listing.append(...rows);
    } else listing.replaceChildren(...rows, ...(!l.items.length ? [h("p", { class: "hint" }, t("drive.emptyFolder"))] : []));
    if (more) listing.append(h("div", { class: "drive-more" }, more));
    ok.disabled = !l.writable;
  };
  const other = h("button", { class: "place drive-other", disabled: !status?.picker, title: status?.picker ? "" : t("drive.pickerFirst") }, t("drive.otherFolder"));
  other.onclick = async () => {
    try {
      const docs = await pickInGoogle("folder");
      const f = docs?.find((d) => d.mimeType === "application/vnd.google-apps.folder") ?? docs?.[0];
      if (f) await go(f.id);
    } catch (e) {
      listing.replaceChildren(h("p", { class: "tr-error" }, (e as Error).message));
    }
  };
  places.append(h("button", { class: "place", onclick: () => void go("app") }, inlineIcon("folder", 14), "ChrisCut"), other);
  ok.onclick = () => current && close({ id: current.folder, label: crumbLabel(current.path) });
  const newFolder = h("button", { class: "btn drive-new" }, t("drive.newFolder"));
  newFolder.onclick = async () => {
    if (!current) return;
    const name = prompt(t("drive.newFolderName"))?.trim();
    if (!name) return;
    try {
      const f = await driveApi.createFolder(current.folder, name);
      await go(f.id);
    } catch (e) {
      listing.replaceChildren(h("p", { class: "tr-error" }, (e as Error).message));
    }
  };
  dlg.append(
    h("div", { class: "fs-head" }, h("b", {}, o.title ?? t("drive.folderTitle")), iconButton("close", t("common.close"), () => close(null), { cls: "sm flat" })),
    h("div", { class: "fs-bar" }, crumbs),
    h("div", { class: "fs-main" }, places, listing),
    h("div", { class: "fs-foot" }, newFolder, info, h("span", { class: "spacer" }), h("button", { class: "btn", onclick: () => close(null) }, t("common.cancel")), ok),
  );
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    close(null);
  });
  document.body.appendChild(dlg);
  dlg.showModal();
  await go(o.start || "app");
  return result;
}

// ------------------------------------------------------------------ export destination

/** "Este computador | Google Drive" in the export dialog. */
export class DriveExportTarget {
  readonly el = h("div", { class: "drive-target" });
  private local = h("button", { class: "on" }, t("drive.thisComputer"));
  private drive = h("button", { class: "drive-tab" }, "Google Drive");
  private row = h("div", { class: "set-row drive-row", hidden: true });
  private folder: DriveFolder = { id: "app", label: "ChrisCut" };
  private status: DriveStatus | null = null;
  private listener: (drive: boolean) => void = () => {};
  isDrive = false;

  constructor(private readonly message: (text: string, kind?: "error" | "warn" | "info") => void) {
    this.local.onclick = () => this.set(false);
    this.drive.onclick = () => this.set(true);
    this.el.append(h("div", { class: "set-row" }, h("span", {}, t("drive.destination")), h("div", { class: "set-field" }, h("div", { class: "seg" }, this.local, this.drive))), this.row);
    onDrive(this.el, () => void this.refresh());
  }

  onChange(fn: (drive: boolean) => void): void {
    this.listener = fn;
  }

  get folderId(): string {
    return this.folder.id;
  }

  /** Ready to export to Drive (connected). */
  get ready(): boolean {
    return !!this.status?.connected;
  }

  reset(): void {
    this.set(false);
  }

  private set(drive: boolean): void {
    this.isDrive = drive;
    this.local.className = drive ? "" : "on";
    this.drive.className = drive ? "drive-tab on" : "drive-tab";
    this.row.hidden = !drive;
    this.listener(drive);
    if (drive) void this.refresh();
  }

  private async refresh(): Promise<void> {
    if (!this.isDrive) return;
    try {
      this.status = await driveApi.status();
    } catch (e) {
      this.message((e as Error).message, "error");
      return;
    }
    const s = this.status;
    const field = h("div", { class: "set-field" });
    if (s.connected) {
      const label = h("input", { type: "text", readOnly: true, value: this.folder.label, class: "drive-folder-label" });
      field.append(
        label,
        h("button", { class: "btn sm drive-choose", onclick: async () => {
          try {
            const f = await pickDriveFolder({ title: t("drive.whereTitle"), start: this.folder.id });
            if (f) {
              this.folder = f;
              label.value = f.label;
            }
          } catch (e) {
            this.message((e as Error).message, "error");
          }
        } }, t("common.choose")),
      );
    } else if (s.pending) {
      field.append(h("span", { class: "hint" }, t("drive.finishLoginShort")));
    } else if (s.configured) {
      field.append(
        h("span", { class: "hint" }, s.error ?? t("drive.notConnected")),
        h("button", { class: "btn primary sm drive-connect", onclick: async () => {
          try {
            const r = await connectDrive();
            if (r.error && !r.connected) this.message(r.error, "error");
          } catch (e) {
            this.message((e as Error).message, "error");
          }
          void this.refresh();
        } }, t("drive.connect")),
      );
    } else {
      field.append(h("span", { class: "hint" }, t("drive.setupFirst")));
    }
    this.row.replaceChildren(h("span", {}, t("drive.driveFolder")), field);
  }
}

/** The result of an export that went to Drive. */
export function driveResultView(r: DriveUploadResult): HTMLElement {
  return h(
    "div",
    { class: "drive-result" },
    h("b", {}, t("drive.uploaded", { name: r.name, files: tn("common.files", r.files), size: fmtBytes(r.bytes) })),
    " ",
    h("a", { href: r.url, target: "_blank", rel: "noreferrer" }, t("drive.openInDrive")),
  );
}

// ------------------------------------------------------------------ import

export interface DriveImportEnv {
  message(text: string, kind?: "error" | "warn" | "info"): void;
  /** Opens the downloaded project (desktop: like Abrir projeto; browser: /api/project/open). */
  open(file: string): Promise<void>;
  /** Closing without importing (desktop start screen: back to it). */
  onCancel?(): void;
}

type Choice = { folderId?: string; zip?: string; name: string; projects?: string[] };

const isZip = (d: { name: string; mimeType: string }) => /\.zip$/i.test(d.name) || /zip/.test(d.mimeType);

/** "Abrir projeto do Google Drive": choose a project, where to save it, download and open. */
export async function openDriveImport(env: DriveImportEnv): Promise<void> {
  const dlg = h("dialog", { class: "exportar drive-import" });
  const body = h("div", { class: "body" });
  const foot = h("footer", {});
  let jobId = "";
  let finished = false;
  const close = () => {
    if (jobId) {
      void driveApi.cancelJob(jobId);
      return;
    }
    dlg.close();
  };
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  dlg.addEventListener("close", () => {
    dlg.remove();
    if (!finished) env.onCancel?.();
  });
  dlg.append(h("header", {}, h("h2", {}, t("drive.openTitle")), iconButton("close", t("common.close"), close, { cls: "flat", key: "Esc" })), body, foot);
  document.body.appendChild(dlg);
  dlg.showModal();

  const error = (text: string) => h("p", { class: "tr-error" }, text);
  const cancelBtn = () => h("button", { class: "btn", onclick: close }, t("common.cancel"));

  const start = async () => {
    let s: DriveStatus;
    try {
      s = await driveApi.status();
    } catch (e) {
      body.replaceChildren(error((e as Error).message));
      return;
    }
    if (!s.connected) {
      // Connect right here.
      const section = driveSettingsSection((t, k) => k === "error" && env.message(t, "error"));
      body.replaceChildren(h("p", {}, t("drive.connectFirst")), section);
      foot.replaceChildren(h("span", { class: "spacer" }), cancelBtn());
      onDrive(section, () =>
        void driveApi.status().then((x) => {
          if (x.connected && section.isConnected) void start();
        }),
      );
      return;
    }
    void chooseProject(s);
  };

  const chooseProject = async (s: DriveStatus) => {
    const list = h("div", { class: "drive-projects fs-list" }, h("p", { class: "hint" }, t("drive.searching")));
    const pickBtn = h("button", { class: "btn drive-pick", disabled: !s.picker, title: s.picker ? "" : t("drive.pickerFirst") }, t("drive.pickInDrive"));
    pickBtn.onclick = async () => {
      try {
        const docs = await pickInGoogle("import");
        const d = docs?.[0];
        if (!d) return;
        if (isZip(d)) return void confirmImport({ zip: d.id, name: d.name.replace(/\.zip$/i, "") });
        if (d.mimeType === "application/vnd.google-apps.folder") return void inspectFolder(d.id, d.name);
        if (d.parentId) return void inspectFolder(d.parentId, d.name);
        list.replaceChildren(error(t("drive.noParent")));
      } catch (e) {
        list.replaceChildren(error((e as Error).message));
      }
    };
    body.replaceChildren(
      h("p", { class: "hint" }, t("drive.listLead")),
      list,
      h(
        "p",
        { class: "hint" },
        t("drive.listHint"),
      ),
    );
    foot.replaceChildren(pickBtn, h("span", { class: "spacer" }), cancelBtn());
    try {
      const projects = await driveApi.projects();
      if (!projects.length) {
        list.replaceChildren(h("p", { class: "hint" }, t("drive.noProjects")));
        return;
      }
      list.replaceChildren(
        ...projects.map((p) =>
          h(
            "div",
            {
              class: "fs-row drive-project",
              "data-id": p.fileId,
              onclick: () => (p.kind === "zip" ? void confirmImport({ zip: p.fileId, name: p.name }) : void inspectFolder(p.folderId!, p.name)),
            },
            h("span", { class: "n" }, inlineIcon(p.kind === "zip" ? "archive" : "folder", 14), p.name),
            h("em", {}, `${p.kind === "zip" ? ".zip" : t("drive.folderLower")}${p.size ? ` · ${fmtBytes(p.size)}` : ""}${p.modifiedTime ? ` · ${fmtDate(new Date(p.modifiedTime))}` : ""}`),
          ),
        ),
      );
    } catch (e) {
      list.replaceChildren(error((e as Error).message));
    }
  };

  const inspectFolder = async (folderId: string, name: string) => {
    body.replaceChildren(h("p", { class: "hint" }, t("drive.reading", { name: name })));
    foot.replaceChildren(h("span", { class: "spacer" }), cancelBtn());
    try {
      const ins = await driveApi.inspect(folderId);
      if (!ins.projects.length && ins.zips.length === 1) return void confirmImport({ zip: ins.zips[0].id, name: ins.zips[0].rel.replace(/\.zip$/i, "") }, ins);
      void confirmImport({ folderId, name: ins.name, projects: ins.projects.map((p) => p.rel) }, ins);
    } catch (e) {
      body.replaceChildren(error((e as Error).message));
      foot.replaceChildren(h("button", { class: "btn", onclick: () => void start() }, t("common.back")), h("span", { class: "spacer" }), cancelBtn());
    }
  };

  const confirmImport = (c: Choice, ins?: DriveInspect) => {
    const dest = h("input", { type: "text", class: "drive-dest", spellcheck: false, value: ins?.defaultDest ?? "", placeholder: t("drive.destDefault", { name: c.name }) });
    const choose = h("button", { class: "btn sm", onclick: async () => {
      const p = await pickFolder({ title: t("drive.downloadWhere"), ok: t("drive.saveHere") });
      if (p) dest.value = `${p}${p.endsWith("/") || p.endsWith("\\") ? "" : p.includes("\\") ? "\\" : "/"}${c.name}`;
    } }, t("common.choose"));
    const which = h("select", { class: "drive-which" }, ...(c.projects ?? []).map((p) => h("option", { value: p }, p)));
    const progress = h("div", { class: "ex-progress", hidden: true });
    const go = h("button", { class: "btn primary drive-go" }, t("drive.downloadOpen"));
    body.replaceChildren(
      h("div", { class: "set-row" }, h("span", {}, t("drive.project")), h("div", { class: "set-field" }, h("b", {}, c.name), c.zip ? h("span", { class: "hint" }, t("drive.zipHint")) : null)),
      ...((c.projects?.length ?? 0) > 1 ? [h("div", { class: "set-row" }, h("span", {}, t("drive.projectFile")), h("div", { class: "set-field" }, which))] : []),
      ...(ins ? [h("p", { class: "hint" }, t("drive.inspect", { files: tn("common.files", ins.files), size: fmtBytes(ins.bytes), skipped: ins.skipped.length ? t("drive.skipped", { count: ins.skipped.length }) : "" }))] : []),
      h("div", { class: "set-row" }, h("span", {}, t("common.saveIn")), h("div", { class: "set-field" }, dest, choose)),
      progress,
    );
    foot.replaceChildren(h("button", { class: "btn", onclick: () => void start() }, t("common.back")), h("span", { class: "spacer" }), cancelBtn(), go);
    go.onclick = async () => {
      go.disabled = true;
      try {
        let job = await driveApi.import({ folderId: c.folderId, zip: c.zip, project: c.projects?.length ? which.value : undefined, dest: dest.value.trim() || undefined });
        jobId = job.id;
        progress.hidden = false;
        for (;;) {
          const pct = Math.round(job.progress * 100);
          progress.replaceChildren(
            h("div", { class: "ex-stage" }, job.status === "queued" ? t("common.queued") : `${pct}% — ${job.stage ?? ""}`),
            h("div", { class: "bar-bg" }, h("div", { class: "bar-fg", style: { width: `${pct}%` } })),
          );
          if (job.status !== "running" && job.status !== "queued") break;
          await sleep(500);
          job = await driveApi.job(job.id);
        }
        jobId = "";
        if (job.status !== "done") throw Object.assign(new Error(job.status === "canceled" ? t("drive.downloadCanceled") : (job.error ?? t("drive.failed"))), { code: job.errorCode });
        const r = job.result as DriveImportResult;
        for (const w of r.warnings) env.message(w, "warn");
        finished = true;
        dlg.close();
        await env.open(r.project);
      } catch (e) {
        jobId = "";
        go.disabled = false;
        progress.hidden = false;
        // A project from a newer ChrisCut: the message and the button to update.
        progress.replaceChildren((e as { code?: string }).code === PROJECT_TOO_NEW ? updateRequiredView((e as Error).message, "tr-error update-required") : error((e as Error).message));
      }
    };
  };

  await start();
}
