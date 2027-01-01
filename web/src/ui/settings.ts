/**
 * Settings (⚙): the user's own preferences, kept outside the projects — the
 * AI assistants (download, sign-in, keys, the chat's default; see
 * agents-panel.ts), Claude's default model and effort, the agent's memories (global and of this project), the
 * recursos folder, what happens to files dragged in (desktop app), the preview
 * quality, the graphics card or processor for video encoding, background work
 * on battery (desktop app), the auto reframe model (reframe-model-panel.ts),
 * the project's cache (cache-panel.ts), and
 * transcription: the ElevenLabs keys, the local Whisper
 * model (whisper-panel.ts) and the default engine.
 *
 * Updates (desktop app, app-update.ts): the state, "Check now" and the switches.
 *
 * Layout: a navigation column (General, Performance, AI assistants, Memories,
 * Transcription, Remotion, Google Drive, Updates, About) beside one scrolling page of sections;
 * the item of the section in view is highlighted.
 */
import { learnedPanel } from "./learned-panel.js";
import { iconButton, info, inlineIcon } from "./icons.js";
import type { SettingsView } from "../../../src/server/types.js";
import { agentsPanel } from "./agents-panel.js";
import { api } from "../api.js";
import { desktop } from "../desktop.js";
import { fontInput } from "../system-fonts.js";
import { h } from "./dom.js";
import { driveSettingsSection } from "./drive.js";
import { openAbout } from "./about.js";
import { remotionPanel } from "./remotion-panel.js";
import { whisperPanel } from "./whisper-panel.js";
import { reframeModelPanel } from "./reframe-model-panel.js";
import { footageModelPanel } from "./footage-model-panel.js";
import { meaningModelPanel } from "./meaning-model-panel.js";
import { screenTextModelPanel } from "./screen-text-model-panel.js";
import { externalMcpPanel } from "./external-mcp-panel.js";
import { cachePanel } from "./cache-panel.js";
import { appUpdateState, updatesSection } from "./app-update.js";
import { fmtDate, getLocale, LOCALES, t } from "../../../src/i18n/index.js";
import { secretField } from "./secret-field.js";

const ELEVEN_HELP = "https://elevenlabs.io/app/settings/api-keys";

let memoryListener: (() => void) | null = null;
export function settingsMemoryChanged(): void {
  memoryListener?.();
}

/** What the page does right before it reloads in another language (the editor puts its undo steps away). */
let beforeLanguageReload: (() => Promise<void>) | null = null;
export function onLanguageReload(fn: () => Promise<void>): void {
  beforeLanguageReload = fn;
}

export interface SettingsOptions {
  /** Scrolls to a section when the dialog opens. */
  section?: "transcricao" | "desempenho" | "drive" | "assistentes" | "remotion" | "memorias" | "atualizacoes";
  /** Called when the dialog closes (e.g. to try a transcription again). */
  onClose?: () => void;
}

export async function openSettings(
  message: (text: string, kind?: "error" | "warn" | "info") => void,
  onSaved?: (s: SettingsView) => void,
  opts: SettingsOptions = {},
): Promise<void> {
  let s: SettingsView;
  try {
    s = await api.settings();
  } catch (e) {
    message((e as Error).message, "error");
    return;
  }

  const status = h("div", { class: "set-status" });
  const showStatus = (text: string, kind: "ok" | "error" | "" = "") => {
    status.textContent = text;
    status.className = `set-status ${kind}`;
  };

  // ---- AI assistants (shared with the first-run setup)
  const agents = agentsPanel({
    message: (t, k) => showStatus(t, k === "ok" ? "ok" : k === "error" ? "error" : ""),
    // Saving or removing Claude's key in a card changes how Claude Code signs in: keep the field below in step.
    onUpdate: () =>
      void api.settings().then((next) => {
        s = next;
        if (document.activeElement !== authMode) authMode.value = s.agentAuth;
      }, () => {}),
  });
  const authMode = h(
    "select",
    { class: "set-auth" },
    h("option", { value: "subscription", selected: s.agentAuth === "subscription" }, t("settings.authSubscription")),
    h("option", { value: "apiKey", selected: s.agentAuth === "apiKey" }, t("settings.authApiKey")),
  );
  authMode.onchange = async () => {
    await savePref({ agentAuth: authMode.value as SettingsView["agentAuth"] }, t("settings.authWhat"));
    void agents.refresh();
  };

  // ---- Memories
  const memGlobal = h("textarea", { rows: 6, spellcheck: false, placeholder: t("settings.memGlobalEmpty") });
  const memProject = h("textarea", { rows: 6, spellcheck: false, placeholder: t("settings.memProjectEmpty") });
  const memInfo = h("p", { class: "hint" });
  const loadMemory = async () => {
    try {
      const m = await api.memory();
      if (document.activeElement !== memGlobal) memGlobal.value = m.global;
      if (document.activeElement !== memProject) memProject.value = m.project;
      memInfo.textContent = t("settings.memFiles", { globalFile: m.globalFile, projectFile: m.projectFile });
    } catch (e) {
      showStatus((e as Error).message, "error");
    }
  };
  memoryListener = () => void loadMemory();
  const memButtons = (which: "global" | "project", area: HTMLTextAreaElement, label: string) =>
    h(
      "div",
      { class: "set-field" },
      h("button", { class: "btn primary sm", onclick: async () => {
        try {
          await api.saveMemory({ [which]: area.value });
          showStatus(t("settings.memSaved", { label: label }), "ok");
        } catch (e) {
          showStatus((e as Error).message, "error");
        }
      } }, t("common.save")),
      h("button", { class: "btn sm", onclick: async () => {
        if (!confirm(t("settings.memClearConfirm", { label: label.toLowerCase() }))) return;
        area.value = "";
        await api.saveMemory({ [which]: "" });
        showStatus(t("settings.memCleared", { label: label }), "ok");
      } }, t("settings.clear")),
    );
  void loadMemory();

  const model = h("select", { class: "set-model" }, ...s.models.map((m) => h("option", { value: m.id, selected: m.id === s.model, title: m.note }, `${m.label} — ${m.note}`)));
  const effort = h("select", { class: "set-effort" }, ...s.efforts.map((e) => h("option", { value: e.id, selected: e.id === s.effort }, e.label)));
  const savePref = async (patch: Parameters<typeof api.saveSettings>[0], what: string) => {
    try {
      s = await api.saveSettings(patch);
      showStatus(t("settings.saved", { what: what }), "ok");
      onSaved?.(s);
    } catch (e) {
      showStatus((e as Error).message, "error");
    }
  };
  model.onchange = () => void savePref({ model: model.value }, t("settings.defaultModel"));
  effort.onchange = () => void savePref({ effort: effort.value as SettingsView["effort"] }, t("settings.defaultEffort"));

  // ---- "Learn by itself": after a conversation, one more look for preferences worth saving.
  const memoryAuto = h("input", { type: "checkbox", class: "set-memory-auto", checked: s.memoryAuto });
  memoryAuto.onchange = () => void savePref({ memoryAuto: memoryAuto.checked }, t("settings.memoryAuto"));

  // ---- Visual log of the media on the timeline, made in the background by the assistant in use.
  const visualLogAuto = h("input", { type: "checkbox", class: "set-visual-log", checked: s.visualLogAuto });
  visualLogAuto.onchange = () => void savePref({ visualLogAuto: visualLogAuto.checked }, t("visualLog.auto"));

  // ---- Language: the pages reload in the new one (their texts are made once, at start).
  const lang = h(
    "select",
    { class: "set-lang" },
    h("option", { value: "auto", selected: s.locale === "auto" }, t("common.languageAuto")),
    ...LOCALES.map((l) => h("option", { value: l.id, selected: s.locale === l.id }, l.name)),
  );
  const captionFont = fontInput(s.captionFont ?? "Work Sans", (v) => void savePref({ captionFont: v }, t("settings.captionFont")), { cls: "set-font" });
  lang.onchange = async () => {
    const before = getLocale();
    await savePref({ locale: lang.value as SettingsView["locale"] }, t("common.language"));
    if (s.activeLocale !== before) {
      // The page opens again in the new language; what was done can still be undone after it.
      await beforeLanguageReload?.().catch(() => {});
      location.reload();
    }
  };

  // ---- Media
  const dir = h("input", { type: "text", value: s.recursosDir, spellcheck: false });
  const applyDir = async (v: string) => {
    await savePref({ recursosDir: v }, t("settings.recursosDir"));
    dir.value = s.recursosDir;
  };
  dir.addEventListener("change", () => void applyDir(dir.value));
  const pick = desktop
    ? h("button", { class: "btn sm", onclick: async () => {
        const d = await desktop!.pickFolder(dir.value);
        if (d) await applyDir(d);
      } }, t("common.choose"))
    : null;
  const resetDir = h("button", { class: "btn sm", title: t("settings.resetDirTip"), onclick: () => void applyDir("") }, t("agents.default"));
  const proxy = h(
    "select",
    { class: "set-proxy" },
    ...[
      [480, t("settings.proxyLight")],
      [720, t("settings.proxyNormal")],
      [1080, t("settings.proxyHigh")],
    ].map(([v, l]) => h("option", { value: String(v), selected: v === s.proxySize }, String(l))),
  );
  proxy.onchange = () => void savePref({ proxySize: Number(proxy.value) as SettingsView["proxySize"] }, t("settings.proxy"));
  const animPreview = h(
    "select",
    { class: "set-anim-preview", "data-tip": t("settings.animPreviewTip") },
    h("option", { value: "live", selected: s.animationPreview !== "wait" }, t("settings.animLive")),
    h("option", { value: "wait", selected: s.animationPreview === "wait" }, t("settings.animWait")),
  );
  animPreview.onchange = () => void savePref({ animationPreview: animPreview.value as SettingsView["animationPreview"] }, t("settings.animPreview"));
  // Desktop app only: a dropped file has a place on this computer, and the power source is known.
  const dropCopy = h(
    "select",
    { class: "set-import-copy", "data-tip": t("importing.dropTip") },
    h("option", { value: "0", selected: !s.importCopy }, t("importing.dropInPlace")),
    h("option", { value: "1", selected: s.importCopy }, t("importing.dropCopy")),
  );
  dropCopy.onchange = () => void savePref({ importCopy: dropCopy.value === "1" }, t("importing.dropLabel"));
  const onBattery = h(
    "select",
    { class: "set-battery", "data-tip": t("importing.batteryTip") },
    h("option", { value: "0", selected: !s.backgroundOnBattery }, t("importing.batteryWait")),
    h("option", { value: "1", selected: s.backgroundOnBattery }, t("importing.batteryAlso")),
  );
  onBattery.onchange = () => void savePref({ backgroundOnBattery: onBattery.value === "1" }, t("importing.batteryLabel"));

  // ---- ElevenLabs keys (transcription)
  const elList = h("div", { class: "set-eleven" });
  const elKey = h("input", { type: "password", placeholder: t("settings.elKey"), autocomplete: "off", spellcheck: false });
  const elLabel = h("input", { type: "text", placeholder: t("settings.elLabel"), autocomplete: "off", spellcheck: false, class: "set-eleven-label" });
  const elAdd = h("button", { class: "btn primary sm" }, t("recursos.add"));
  const elUpdate = (next: SettingsView) => {
    s = next;
    showEleven();
  };
  const showEleven = () => {
    const keys = s.elevenLabsKeys ?? [];
    if (!keys.length) {
      elList.replaceChildren(h("p", { class: "set-eleven-empty" }, t("settings.elEmpty")));
      return;
    }
    elList.replaceChildren(
      ...keys.map((k, i) => {
        const result = h("span", { class: "set-eleven-result" });
        const move = async (dir: -1 | 1) => {
          const ids = keys.map((x) => x.id);
          const j = i + dir;
          [ids[i], ids[j]] = [ids[j], ids[i]];
          try {
            elUpdate(await api.orderElevenLabsKeys(ids));
          } catch (e) {
            showStatus((e as Error).message, "error");
          }
        };
        return h(
          "div",
          { class: "set-eleven-key", "data-key": k.id },
          h("span", { class: "n" }, `${i + 1}.`),
          h("code", {}, k.hint),
          h("span", { class: "label" }, k.label ?? ""),
          h(
            "span",
            { class: "info" },
            k.lastError ? h("span", { class: "err" }, k.lastError) : null,
            k.lastUsedAt ? h("span", { class: "used" }, `usada ${fmtWhen(k.lastUsedAt)}`) : null,
            result,
          ),
          iconButton("up", t("settings.elUp"), () => void move(-1), { cls: "sm flat", disabled: i === 0 }),
          iconButton("down", t("settings.elDown"), () => void move(1), { cls: "sm flat", disabled: i === keys.length - 1 }),
          h("button", { class: "btn sm", onclick: async () => {
            result.className = "set-eleven-result";
            result.textContent = t("settings.testing");
            try {
              const r = await api.testElevenLabsKey(k.id);
              result.className = "set-eleven-result ok";
              result.textContent = r.detail ? `funciona: ${r.detail}` : "funciona";
            } catch (e) {
              result.className = "set-eleven-result err";
              result.textContent = (e as Error).message;
            }
          } }, t("settings.test")),
          h("button", { class: "btn sm", onclick: async () => {
            if (!confirm(t("settings.elRemoveConfirm", { hint: k.hint, label: k.label ? ` (${k.label})` : "" }))) return;
            try {
              elUpdate(await api.removeElevenLabsKey(k.id));
              showStatus(t("settings.elRemoved"));
            } catch (e) {
              showStatus((e as Error).message, "error");
            }
          } }, t("common.remove")),
        );
      }),
    );
  };
  elAdd.onclick = async () => {
    const k = elKey.value.trim();
    if (!k) return showStatus(t("settings.elPaste"), "error");
    // Free for the next key at once: what is typed while this one is saved is never cleared.
    const label = elLabel.value.trim();
    elKey.value = "";
    elLabel.value = "";
    try {
      elUpdate(await api.addElevenLabsKey(k, label || undefined));
      showStatus(t("settings.elAdded"), "ok");
    } catch (e) {
      // Not saved: back in its place, unless another is being typed.
      if (!elKey.value && !elLabel.value) {
        elKey.value = k;
        elLabel.value = label;
      }
      showStatus((e as Error).message, "error");
    }
  };
  elKey.addEventListener("keydown", (e) => {
    if (e.key === "Enter") elAdd.click();
  });
  showEleven();
  const elHead = h("h3", { id: "set-transcricao" }, t("settings.transcription"));
  // The local engine (Whisper): the model, downloaded on demand, and the default engine.
  const whisper = whisperPanel({
    settings: () => s,
    saveEngine: (engine) => savePref({ transcribeEngine: engine }, t("whisper.defaultEngine")),
    message: (text, kind) => showStatus(text, kind ?? ""),
  });

  // ---- Performance › Local models: the auto reframe model, downloaded on demand.
  const reframeModel = reframeModelPanel({ message: (text, kind) => showStatus(text, kind ?? "") });
  // The footage search model and its automatic index, in the same card.
  const footageModel = footageModelPanel({ settings: () => s, save: savePref, message: (text, kind) => showStatus(text, kind ?? "") });
  // The model that finds what is said by its meaning, right after.
  const meaningModel = meaningModelPanel({ message: (text, kind) => showStatus(text, kind ?? "") });
  const screenTextModel = screenTextModelPanel({ message: (text, kind) => showStatus(text, kind ?? "") });
  reframeModel.el.append(...footageModel.rows, ...meaningModel.rows, ...screenTextModel.rows);
  const externalMcp = externalMcpPanel({ message: (text, kind) => showStatus(text, kind ?? "") });
  // ---- Performance › Project cache: its size by kind, and cleaning.
  const cache = cachePanel({ message: (text, kind) => showStatus(text, kind ?? "") });
  // Updates: only where the app can update itself (the desktop app, packaged).
  const updateView = appUpdateState.get() ?? (await appUpdateState.load());
  const updates = updateView?.supported ? updatesSection({ settings: s, save: (patch, what) => savePref(patch, what), message }) : null;

  // ---- Performance: graphics card or processor
  const accelBox = h("div", { class: "set-choices", role: "radiogroup", "aria-label": t("settings.encodeWith") });
  const accelFound = h("p", { class: "set-detect" }, t("settings.gpuSearching"));
  const accelOption = (value: SettingsView["acceleration"], ico: string, title: string, text: string) => {
    const input = h("input", { type: "radio", name: "set-accel", value, checked: s.acceleration === value });
    input.onchange = async () => {
      if (!input.checked) return;
      await savePref({ acceleration: value }, value === "gpu" ? t("settings.gpuShort") : t("settings.cpuShort"));
      showAccel();
    };
    return h(
      "label",
      { class: "set-choice", "data-accel": value },
      input,
      h("span", { class: "set-choice-ico" }, inlineIcon(ico, 22)),
      h("span", { class: "set-choice-text" }, h("b", {}, title), h("span", {}, text)),
    );
  };
  accelBox.append(
    accelOption("gpu", "gpu", t("settings.gpu"), t("settings.gpuHint")),
    accelOption("cpu", "cpu", t("settings.cpu"), t("settings.cpuHint")),
  );
  let found: { label: string | null } | null = null;
  const showAccel = () => {
    for (const el of accelBox.querySelectorAll<HTMLElement>(".set-choice")) el.classList.toggle("on", el.dataset.accel === s.acceleration);
    if (!found) return;
    accelFound.className = `set-detect ${found.label ? "ok" : "none"}`;
    accelFound.textContent = found.label
      ? t("settings.gpuFound", { label: found.label, unused: s.acceleration === "cpu" ? t("settings.gpuUnused") : "" })
      : t("settings.gpuNone");
  };
  showAccel();
  void api.acceleration().then(
    (a) => {
      found = { label: a.label };
      showAccel();
    },
    () => (accelFound.textContent = t("settings.gpuError")),
  );

  // ---- Remotion animations: install and license
  const remotion = remotionPanel((text, kind) => showStatus(text, kind ?? ""));

  // ---- Layout: a navigation column and the sections, one scrolling page.
  const row = (label: string, ...field: (HTMLElement | null)[]) => h("label", { class: "set-row" }, h("span", {}, label), h("div", { class: "set-field" }, ...field));
  const group = (...children: (HTMLElement | string | null)[]) => h("div", { class: "set-card" }, ...children);
  type SectionId = "geral" | "desempenho" | "assistentes" | "memorias" | "transcricao" | "remotion" | "drive" | "atualizacoes";
  const sections: { id: SectionId; ico: string; label: string; el: HTMLElement }[] = [];
  const section = (id: SectionId, ico: string, label: string, heading: HTMLElement, desc: (string | HTMLElement)[] | null, ...children: (HTMLElement | null)[]) => {
    const el = h(
      "section",
      { class: "set-sec", "data-sec": id },
      h("div", { class: "set-sec-head" }, h("span", { class: "set-sec-ico" }, inlineIcon(ico, 18)), heading),
      desc ? h("p", { class: "set-sec-desc" }, ...desc) : null,
      ...children,
    );
    sections.push({ id, ico, label, el });
    return el;
  };
  const title = (text: string, id?: string) => h("h3", id ? { id } : {}, text);

  const main = h(
    "div",
    { class: "set-main" },
    section(
      "geral",
      "sliders",
      t("settings.general"),
      title(t("settings.general")),
      [t("settings.generalLead")],
      group(row(t("common.language"), lang), h("p", { class: "hint" }, t("settings.languageHint"))),
      group(row(t("settings.captionFont"), captionFont), h("p", { class: "hint" }, t("settings.captionFontHint"))),
      group(row(t("settings.recursosDir"), dir, pick, resetDir), h("p", { class: "hint" }, t("settings.recursosHint"))),
      s.desktop ? group(row(t("importing.dropLabel"), dropCopy)) : null,
    ),
    section(
      "desempenho",
      "gauge",
      t("render.performance"),
      title(t("render.performance")),
      [t("settings.perfLead")],
      group(h("div", { class: "set-label" }, t("settings.encodeWith")), accelBox, accelFound),
      h(
        "p",
        { class: "hint" },
        t("settings.perfHint"),
      ),
      group(row(t("settings.proxy"), proxy), h("p", { class: "hint" }, t("settings.proxyHint"))),
      group(row(t("settings.animPreview"), animPreview)),
      s.desktop ? group(row(t("importing.batteryLabel"), onBattery)) : null,
      reframeModel.el,
      cache.el,
    ),
    section(
      "assistentes",
      "spark",
      t("settings.assistants"),
      title(t("settings.assistants")),
      [
        t("settings.assistantsLead"),
      ],
      agents.el,
      group(
        h("div", { class: "set-label" }, "Claude"),
        row(t("settings.claudeSignIn"), authMode),
        row(t("settings.defaultModel"), model),
        row(t("settings.defaultEffort"), effort),
        h("p", { class: "hint" }, t("settings.assistantsHint")),
      ),
      group(row(t("visualLog.auto"), visualLogAuto, info(t("visualLog.autoTip")))),
      externalMcp.el,
    ),
    section(
      "memorias",
      "bookmark",
      t("settings.memories"),
      title(t("settings.memoriesTitle")),
      [t("settings.memoriesLead")],
      group(row(t("settings.memoryAuto"), memoryAuto, info(t("settings.memoryAutoTip")))),
      group(
        h("label", { class: "set-mem" }, h("span", {}, t("settings.memGlobalTitle")), memGlobal, memButtons("global", memGlobal, t("settings.memGlobal"))),
        h("label", { class: "set-mem" }, h("span", {}, t("settings.memProjectTitle")), memProject, memButtons("project", memProject, t("settings.memProject"))),
        memInfo,
      ),
      learnedPanel((text, kind) => showStatus(text, kind === "error" ? "error" : "ok")),
    ),
    section(
      "transcricao",
      "transcript",
      t("settings.transcription"),
      elHead,
      [
        t("settings.transcriptionLead1"),
        h("a", { href: ELEVEN_HELP, target: "_blank", rel: "noreferrer" }, "elevenlabs.io"),
        t("settings.transcriptionLead2"),
      ],
      group(h("div", { class: "set-label" }, "ElevenLabs"), elList, h("div", { class: "set-field set-eleven-add" }, secretField(elKey), elLabel, elAdd)),
      whisper.el,
    ),
    section("remotion", "motion", t("remotion.section"), title(t("remotion.section"), "set-remotion"), [t("remotion.sectionLead")], remotion.el),
    section("drive", "cloudDown", "Google Drive", title("Google Drive", "set-drive"), null, group(driveSettingsSection(showStatus))),
    updates ? section("atualizacoes", "download", t("appUpdate.section"), title(t("appUpdate.section"), "set-updates"), [t("appUpdate.sectionDesc")], ...updates.els) : null,
  );

  const navButtons = sections.map(({ id, ico, label, el }) => {
    const b = h("button", { type: "button", class: "set-nav-item", "data-sec": id }, inlineIcon(ico, 16), h("span", {}, label));
    b.onclick = () => {
      // The last sections cannot reach the top of the page: mark the one asked for, whatever the scroll says.
      pinned = id;
      markNav(id);
      el.scrollIntoView({ block: "start", behavior: "smooth" });
    };
    return b;
  });
  let pinned: SectionId | null = null;
  const markNav = (id: SectionId) => {
    for (const b of navButtons) b.classList.toggle("on", b.dataset.sec === id);
  };
  main.addEventListener("scroll", () => {
    // Scrolling to a section picked in the menu: that section stays marked.
    if (pinned) return markNav(pinned);
    const top = main.scrollTop + 24;
    let current = sections[0].id;
    for (const sec of sections) if (sec.el.offsetTop <= top) current = sec.id;
    // At the bottom, a short last section can never reach the top: it counts once visible.
    if (main.scrollTop + main.clientHeight >= main.scrollHeight - 2) current = sections[sections.length - 1].id;
    markNav(current);
  });
  // The user scrolls again: the marked item follows the page.
  const unpin = () => (pinned = null);
  for (const ev of ["wheel", "touchstart", "keydown", "mousedown"]) main.addEventListener(ev, unpin, { passive: true });
  markNav("geral");

  const dlg = h(
    "dialog",
    { class: "settings" },
    h("header", {}, h("h2", {}, t("settings.title")), iconButton("close", t("common.close"), () => dlg.close(), { cls: "flat", key: "Esc" })),
    h(
      "div",
      { class: "body" },
      h(
        "nav",
        { class: "set-nav", "aria-label": t("settings.sections") },
        ...navButtons,
        h("span", { class: "spacer" }),
        h("button", { type: "button", class: "set-nav-item set-nav-about", onclick: () => (dlg.close(), void openAbout(message)) }, inlineIcon("info", 16), h("span", {}, t("settings.about"))),
      ),
      main,
    ),
    h(
      "footer",
      {},
      status,
      h(
        "p",
        { class: "set-foot" },
        `ChrisCut ${s.version} · `,
        h("span", { class: "set-file", title: s.settingsFile }, t("settings.fileAt", { settingsFile: s.settingsFile })),
        " · ",
        h("button", { type: "button", class: "linkish", onclick: () => (dlg.close(), void openAbout(message)) }, t("settings.about")),
      ),
    ),
  );
  dlg.addEventListener("close", () => {
    agents.dispose();
    remotion.dispose();
    whisper.dispose();
    reframeModel.dispose();
    footageModel.dispose();
    meaningModel.dispose();
    screenTextModel.dispose();
    externalMcp.dispose();
    cache.dispose();
    updates?.dispose();
    memoryListener = null;
    dlg.remove();
    opts.onClose?.();
  });
  document.body.appendChild(dlg);
  dlg.showModal();
  if (opts.section) {
    const sec = sections.find((x) => x.id === opts.section)!;
    pinned = sec.id;
    markNav(sec.id);
    sec.el.scrollIntoView({ block: "start" });
    if (opts.section === "transcricao") elKey.focus();
  }
}

/** "today at 14:05", "on 03/12/2026" (localized). */
function fmtWhen(ms: number): string {
  const d = new Date(ms);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? t("settings.todayAt", { time: fmtDate(d, { hour: "2-digit", minute: "2-digit" }) })
    : t("settings.onDate", { date: fmtDate(d) });
}
