/**
 * onboarding.html: the first-run setup. It walks through everything that
 * needs configuring (AI assistants, transcription, performance, folders),
 * starting from what is already on this computer (installed CLIs, accounts
 * they signed in to, keys in environment variables). Served by
 * src/server/setup-server.ts; the desktop app shows it until it is finished
 * or skipped (settings.onboarded), and again from Help › First-run
 * inicial. Works in a browser too (`chriscut setup --open`).
 */
import type { AccelerationView, AgentSummary, RemotionStatus, SettingsView } from "../../src/server/types.js";
import { api } from "./api.js";
import { desktop } from "./desktop.js";
import { agentsPanel, type AgentsPanel } from "./ui/agents-panel.js";
import { remotionPanel, type RemotionPanel } from "./ui/remotion-panel.js";
import { h } from "./ui/dom.js";
import { info, inlineIcon } from "./ui/icons.js";
import { fmtNumber, getLocale, LOCALES, t, tn } from "../../src/i18n/index.js";
import { secretField } from "./ui/secret-field.js";
import { installTooltips } from "./ui/tooltip.js";

type StepId = "welcome" | "assistentes" | "transcricao" | "desempenho" | "preferencias" | "animacoes" | "pronto";
const STEPS: StepId[] = ["welcome", "assistentes", "transcricao", "desempenho", "preferencias", "animacoes", "pronto"];

const $ = (id: string) => document.getElementById(id)!;
const body = $("body");
const next = $("next") as HTMLButtonElement;
const back = $("back") as HTMLButtonElement;
const statusEl = $("status");

let step = 0;
let rmPanel: RemotionPanel | null = null;
let remotion: RemotionStatus | null = null;
let settings: SettingsView;
let agents: AgentSummary[] = [];
let panel: AgentsPanel | null = null;
let accel: AccelerationView | null = null;

function status(text: string, kind: "ok" | "error" | "" = ""): void {
  statusEl.textContent = text;
  statusEl.className = `ob-foot-status ${kind}`;
  if (kind === "ok") setTimeout(() => statusEl.textContent === text && status(""), 4000);
}
const message = (text: string, kind?: string) => status(text, kind === "ok" ? "ok" : kind === "error" ? "error" : "");

async function save(patch: Parameters<typeof api.saveSettings>[0], ok?: string): Promise<void> {
  try {
    settings = await api.saveSettings(patch);
    if (ok) status(ok, "ok");
  } catch (e) {
    status((e as Error).message, "error");
  }
}

function renderSteps(): void {
  $("steps").replaceChildren(...STEPS.map((_, i) => h("li", { class: i < step ? "done" : i === step ? "on" : "" })));
  back.hidden = step === 0;
  $("skip").hidden = step === STEPS.length - 1;
}

function go(i: number): void {
  panel?.dispose();
  panel = null;
  step = Math.max(0, Math.min(STEPS.length - 1, i));
  status("");
  renderSteps();
  body.scrollTop = 0;
  const id = STEPS[step];
  body.dataset.step = id;
  if (id !== "animacoes") {
    rmPanel?.dispose();
    rmPanel = null;
  }
  body.replaceChildren(...VIEWS[id]());
  // The summary shows Remotion as it is now (it may have just been installed).
  if (id === "pronto")
    void api.remotion().then(
      (r) => {
        remotion = r;
        if (STEPS[step] === "pronto") body.replaceChildren(...VIEWS.pronto());
      },
      () => {},
    );
}

/** The language, right on the first screen: changing it reloads the page in the new one. */
function languagePicker(): HTMLElement {
  const sel = h(
    "select",
    { class: "ob-lang", "aria-label": t("common.language") },
    h("option", { value: "auto", selected: settings.locale === "auto" }, t("common.languageAuto")),
    ...LOCALES.map((l) => h("option", { value: l.id, selected: settings.locale === l.id }, l.name)),
  );
  sel.onchange = async () => {
    const before = getLocale();
    await save({ locale: sel.value as SettingsView["locale"] });
    if (settings.activeLocale !== before) location.reload();
  };
  return h("label", { class: "ob-lang-row" }, inlineIcon("globe", 15), h("span", {}, t("common.language")), sel);
}

const feature = (ico: string, title: string, text: string) => h("li", {}, h("span", {}, inlineIcon(ico, 19)), h("span", {}, h("b", {}, title), h("small", {}, text)));

/**
 * Step 3's "Local models": the auto reframe detector, checked by default, and
 * the footage search model, offered unchecked (about 750 MB), and the model
 * that finds what is said by its meaning, unchecked too (about 345 MB). A choice
 * is saved at once (`downloadReframeModel`, `downloadFootageModel`,
 * `downloadMeaningModel`); finishing
 * the setup with it on starts the download (the server does it on
 * `onboarded: true`).
 */
function localModels(): HTMLElement {
  const row = (o: { act: string; checked: boolean; save: (on: boolean) => void; status: () => Promise<{ installed: boolean; size: number }>; name: string; tip: string }) => {
    const box = h("input", { type: "checkbox", checked: o.checked, "data-act": o.act });
    box.onchange = () => o.save(box.checked);
    const side = h("span", { class: "ob-model-size" });
    void o.status().then(
      (m) => {
        const size = `${fmtNumber(m.size / 1e6, { maximumFractionDigits: 0 })} MB`;
        if (m.installed) {
          // Already here (e.g. the setup opened again from Help): nothing to choose.
          box.checked = true;
          box.disabled = true;
          const tip = t("reframe.stateInstalled", { size });
          side.replaceChildren(h("span", { class: "state-badge ready", "data-tip": tip, "aria-label": tip }, inlineIcon("check", 13), h("small", {}, size)));
        } else side.textContent = size;
      },
      () => undefined,
    );
    return h("label", { class: "ob-model" }, box, h("span", { class: "ob-model-name" }, o.name, info(o.tip)), side);
  };
  return h(
    "div",
    { class: "ob-box ob-models" },
    h("h3", {}, t("reframe.localModels")),
    row({
      act: "ob-reframe-model",
      checked: settings.downloadReframeModel !== false,
      save: (on) => void save({ downloadReframeModel: on }),
      status: api.reframeModel,
      name: t("reframe.title"),
      tip: t("onboarding.reframeTip"),
    }),
    row({
      act: "ob-footage-model",
      checked: settings.downloadFootageModel === true,
      save: (on) => void save({ downloadFootageModel: on }),
      status: api.footageModel,
      name: t("footage.title"),
      tip: t("footage.onboardingTip"),
    }),
    row({
      act: "ob-meaning-model",
      checked: settings.downloadMeaningModel === true,
      save: (on) => void save({ downloadMeaningModel: on }),
      status: api.meaningModel,
      name: t("meaning.title"),
      tip: t("meaning.onboardingTip"),
    }),
    row({
      act: "ob-screen-text-model",
      checked: settings.downloadScreenTextModel !== false,
      save: (on) => void save({ downloadScreenTextModel: on }),
      status: api.screenTextModel,
      name: t("screenText.title"),
      tip: t("screenText.onboardingTip"),
    }),
  );
}

const VIEWS: Record<StepId, () => HTMLElement[]> = {
  welcome: () => {
    next.textContent = t("onboarding.start");
    return [
      h("p", { class: "ob-kicker" }, t("onboarding.welcome")),
      h("h1", {}, t("onboarding.h1a"), h("em", {}, t("onboarding.h1b")), t("onboarding.h1c")),
      h(
        "p",
        { class: "ob-lead" },
        t("onboarding.lead"),
      ),
      h(
        "ul",
        { class: "ob-features" },
        feature("spark", t("onboarding.f1"), t("onboarding.f1text")),
        feature("transcript", t("onboarding.f2"), t("onboarding.f2text")),
        feature("gauge", t("onboarding.f3"), t("onboarding.f3text")),
      ),
      h("p", { class: "ob-note" }, inlineIcon("info", 14), t("onboarding.note")),
      languagePicker(),
    ];
  },

  assistentes: () => {
    next.textContent = t("onboarding.continue");
    const found = h("div", { class: "ob-found" });
    panel = agentsPanel({
      message,
      onUpdate: (list) => {
        agents = list;
        const items: string[] = [];
        for (const a of list) {
          if (a.install?.source === "system") items.push(t("onboarding.installedName", { name: a.name }));
          if (a.auth.ok && (a.auth.method === "account" || a.auth.method === "env")) items.push(`${a.name}: ${a.auth.via}`);
          if (a.auth.envFound) items.push(t("onboarding.foundEnvKey", { name: a.auth.envFound }));
        }
        found.replaceChildren(
          ...(items.length
            ? [...new Set(items)].map((tt) => h("span", {}, inlineIcon("check", 12), tt))
            : [h("span", { class: "none" }, t("onboarding.nothingFound"))]),
        );
        next.textContent = list.some((a) => a.ready) ? t("onboarding.continue") : t("onboarding.skip");
      },
    });
    return [
      h("p", { class: "ob-kicker" }, t("onboarding.step1")),
      h("h1", {}, t("onboarding.step1Title")),
      h(
        "p",
        { class: "ob-lead" },
        t("onboarding.step1Lead"),
      ),
      found,
      panel.el,
    ];
  },

  transcricao: () => {
    next.textContent = t("onboarding.continue");
    const box = h("div", { class: "ob-box" });
    const draw = () => {
      const keys = settings.elevenLabsKeys;
      const input = h("input", { type: "password", placeholder: t("onboarding.elPlaceholder"), autocomplete: "off", spellcheck: false });
      const add = async () => {
        const k = input.value.trim();
        if (!k) return status(t("agents.pasteKey"), "error");
        try {
          settings = await api.addElevenLabsKey(k);
          status(t("onboarding.elKept"), "ok");
          draw();
        } catch (e) {
          status((e as Error).message, "error");
        }
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") void add();
      });
      const fromEnv = settings.elevenLabsEnv && !keys.some((k) => k.label === "ELEVENLABS_API_KEY" || k.label === "variável ELEVENLABS_API_KEY");
      box.replaceChildren(
        h("h3", {}, t("onboarding.elTitle")),
        keys.length
          ? h("p", { class: "ob-ok" }, inlineIcon("check", 14), keys.length === 1 ? t("onboarding.elOne", { hint: keys[0].hint }) : t("onboarding.elMany", { count: keys.length }))
          : h("p", { class: "ob-hint" }, t("onboarding.elNone")),
        fromEnv
          ? h(
              "div",
              { class: "ag-found" },
              inlineIcon("spark", 14),
              h("span", {}, t("agents.foundKey1"), h("code", {}, "ELEVENLABS_API_KEY"), "."),
              h(
                "button",
                {
                  class: "btn sm primary",
                  onclick: async () => {
                    try {
                      settings = await api.addElevenLabsEnvKey();
                      status(t("agents.keyKept"), "ok");
                      draw();
                    } catch (e) {
                      status((e as Error).message, "error");
                    }
                  },
                },
                t("agents.useThisKey"),
              ),
            )
          : h("span", {}),
        h("div", { class: "ob-field" }, secretField(input), h("button", { class: "btn primary", onclick: () => void add() }, keys.length ? t("onboarding.addAnother") : t("onboarding.keep"))),
        h(
          "p",
          { class: "ob-hint" },
          t("onboarding.elCreate"),
          h("a", { href: "https://elevenlabs.io/app/settings/api-keys", target: "_blank", rel: "noreferrer" }, "elevenlabs.io"),
          t("onboarding.elCreate2"),
        ),
      );
    };
    draw();
    return [
      h("p", { class: "ob-kicker" }, t("onboarding.step2")),
      h("h1", {}, t("onboarding.step2Title")),
      h(
        "p",
        { class: "ob-lead" },
        t("onboarding.step2Lead"),
      ),
      box,
    ];
  },

  desempenho: () => {
    next.textContent = t("onboarding.continue");
    const found = h("p", { class: "set-detect" }, t("settings.gpuSearching"));
    const choices = h("div", { class: "set-choices", role: "radiogroup", "aria-label": t("settings.encodeWith") });
    const draw = () => {
      for (const el of choices.querySelectorAll<HTMLElement>(".set-choice")) el.classList.toggle("on", el.dataset.accel === settings.acceleration);
      if (!accel) return;
      found.className = `set-detect ${accel.label ? "ok" : "none"}`;
      found.textContent = accel.label ? t("onboarding.gpuFound", { label: accel.label }) : t("onboarding.gpuNone");
    };
    const option = (value: SettingsView["acceleration"], ico: string, title: string, text: string) => {
      const input = h("input", { type: "radio", name: "ob-accel", value, checked: settings.acceleration === value });
      input.onchange = async () => {
        await save({ acceleration: value }, value === "gpu" ? t("onboarding.gpuChosen") : t("onboarding.cpuChosen"));
        draw();
      };
      return h(
        "label",
        { class: "set-choice", "data-accel": value },
        input,
        h("span", { class: "set-choice-ico" }, inlineIcon(ico, 22)),
        h("span", { class: "set-choice-text" }, h("b", {}, title), h("span", {}, text)),
      );
    };
    choices.append(
      option("gpu", "gpu", t("settings.gpu"), t("onboarding.gpuHint")),
      option("cpu", "cpu", t("settings.cpu"), t("onboarding.cpuHint")),
    );
    const quality = h(
      "div",
      { class: "ob-seg" },
      ...(
        [
          [480, t("onboarding.light"), "computadores mais fracos"],
          [720, t("onboarding.normal"), t("onboarding.balance")],
          [1080, t("onboarding.high"), t("onboarding.sharper")],
        ] as const
      ).map(([v, tt, d]) => {
        const input = h("input", { type: "radio", name: "ob-proxy", value: String(v), checked: settings.proxySize === v });
        input.onchange = () => void save({ proxySize: v }, t("onboarding.proxySaved", { name: tt }));
        return h("label", {}, input, h("b", {}, `${tt} (${v}p)`), d);
      }),
    );
    draw();
    void (accel ? Promise.resolve(accel) : api.acceleration()).then(
      (a) => {
        accel = a;
        draw();
      },
      () => (found.textContent = t("settings.gpuError")),
    );
    return [
      h("p", { class: "ob-kicker" }, t("onboarding.step3")),
      h("h1", {}, t("onboarding.step3Title")),
      h("p", { class: "ob-lead" }, t("onboarding.step3Lead")),
      choices,
      found,
      h("div", { class: "ob-box" }, h("h3", {}, t("settings.proxy")), quality, h("p", { class: "ob-hint" }, t("onboarding.proxyHint"))),
      localModels(),
    ];
  },

  preferencias: () => {
    next.textContent = t("onboarding.continue");
    const dir = h("input", { type: "text", value: settings.recursosDir, spellcheck: false });
    const apply = async (v: string) => {
      await save({ recursosDir: v }, t("onboarding.dirKept"));
      dir.value = settings.recursosDir;
    };
    dir.addEventListener("change", () => void apply(dir.value));
    return [
      h("p", { class: "ob-kicker" }, t("onboarding.step4")),
      h("h1", {}, t("onboarding.step4Title")),
      h("p", { class: "ob-lead" }, t("onboarding.step4Lead")),
      h(
        "div",
        { class: "ob-box" },
        h("h3", {}, t("settings.recursosDir")),
        h(
          "div",
          { class: "ob-field" },
          dir,
          desktop
            ? h(
                "button",
                {
                  class: "btn",
                  onclick: async () => {
                    const d = await desktop!.pickFolder(dir.value);
                    if (d) await apply(d);
                  },
                },
                t("common.choose"),
              )
            : null,
          h("button", { class: "btn", onclick: () => void apply("") }, t("agents.default")),
        ),
        h("p", { class: "ob-hint" }, settings.recursosDirIsDefault ? t("onboarding.dirDefault") : t("onboarding.dirChosen")),
      ),
    ];
  },

  animacoes: () => {
    next.textContent = t("onboarding.continue");
    rmPanel?.dispose();
    rmPanel = remotionPanel((text, kind) => status(text, kind === "error" ? "error" : "ok"));
    rmPanel.el.classList.add("ob-rm");
    return [
      h("p", { class: "ob-kicker" }, t("onboarding.step5")),
      h("h1", {}, t("onboarding.step5Title")),
      h("p", { class: "ob-lead" }, t("remotion.sectionLead"), " ", t("onboarding.step5Optional")),
      rmPanel.el,
    ];
  },

  pronto: () => {
    next.textContent = t("onboarding.startEditing");
    const ready = agents.filter((a) => a.ready);
    const def = agents.find((a) => a.id === settings.agent);
    const line = (ok: boolean, title: string, text: string, stepId: StepId) =>
      h(
        "li",
        { class: ok ? "ok" : "todo" },
        h("span", {}, inlineIcon(ok ? "check" : "warning", 14)),
        h("span", {}, h("b", {}, title), h("small", {}, text)),
        h("button", { type: "button", onclick: () => go(STEPS.indexOf(stepId)) }, ok ? t("onboarding.change") : t("onboarding.configure")),
      );
    return [
      h("div", { class: "ob-done-mark" }, inlineIcon("check", 30)),
      h("p", { class: "ob-kicker" }, t("onboarding.allSet")),
      h("h1", {}, t("onboarding.letsGo")),
      h("p", { class: "ob-lead" }, t("onboarding.summaryLead")),
      h(
        "ul",
        { class: "ob-summary" },
        line(
          !!ready.length,
          t("onboarding.sumAssistant"),
          ready.length ? t("onboarding.sumInChat", { name: def?.ready ? def.name : ready[0].name }) + (ready.length > 1 ? " " + tn("onboarding.sumMoreReady", ready.length - 1) : "") : t("onboarding.sumNoAssistant"),
          "assistentes",
        ),
        line(!!settings.elevenLabsKeys.length, t("settings.transcription"), settings.elevenLabsKeys.length ? t("onboarding.sumEl") : t("onboarding.sumNoEl"), "transcricao"),
        line(true, t("render.performance"), t("onboarding.sumPerf", { how: settings.acceleration === "gpu" ? t("settings.gpuShort") : t("settings.cpuShort"), size: settings.proxySize }), "desempenho"),
        line(true, t("onboarding.sumRecursos"), settings.recursosDir, "preferencias"),
        line(!!remotion?.installed, t("remotion.section"), remotion?.installed ? t("onboarding.sumRemotion", { license: remotion.license === "company" ? t("remotion.licCompany") : t("remotion.licFree") }) : t("onboarding.sumNoRemotion"), "animacoes"),
      ),
    ];
  },
};

async function finish(): Promise<void> {
  next.disabled = true;
  try {
    // An assistant was set up but the default is not ready: the first ready one becomes the default.
    const def = agents.find((a) => a.id === settings.agent);
    const ready = agents.find((a) => a.ready);
    if (ready && !def?.ready) await api.saveSettings({ agent: ready.id });
    settings = await api.saveSettings({ onboarded: true });
    panel?.dispose();
    rmPanel?.dispose();
    if (desktop?.finishOnboarding) await desktop.finishOnboarding();
    else {
      body.replaceChildren(
        h("div", { class: "ob-done-mark" }, inlineIcon("check", 30)),
        h("h1", {}, t("onboarding.savedTitle")),
        h("p", { class: "ob-lead" }, t("onboarding.closeTab"), h("code", {}, t("onboarding.serveCmd")), "."),
      );
      next.hidden = true;
      back.hidden = true;
    }
  } catch (e) {
    status((e as Error).message, "error");
  } finally {
    next.disabled = false;
  }
}

next.onclick = () => (step === STEPS.length - 1 ? void finish() : go(step + 1));
back.onclick = () => go(step - 1);
$("skip").onclick = () => {
  if (confirm(t("onboarding.skipConfirm"))) void finish();
};

async function start(): Promise<void> {
  // The ⓘ and icon buttons explain themselves in tooltips (data-tip), as in the editor.
  installTooltips();
  try {
    settings = await api.settings();
    // Look for assistants now, so the summary knows them even if the step is skipped.
    void api.agents().then((r) => (agents = r.agents), () => {});
    void api.remotion().then((r) => (remotion = r), () => {});
  } catch (e) {
    status(t("onboarding.readError", { message: (e as Error).message }), "error");
    return;
  }
  const want = new URLSearchParams(location.search).get("passo") as StepId | null;
  go(want && STEPS.includes(want) ? STEPS.indexOf(want) : 0);
}
void start();
