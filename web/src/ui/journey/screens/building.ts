/** S9. Building: the only moment something is made (docs/AI-JOURNEY.md 17). */
import type { AutoEditRun } from "../../../../../src/core/auto-edit.js";
import { contentKey } from "../../../../../src/core/content-key.js";
import { buildProgress } from "../../../../../src/core/journey.js";
import { buildTranslation, cutKeys, draftFinals, prebuild, textPhrases, value, type JourneyDraft } from "../../../../../src/core/journey-draft.js";
import { t } from "../../../../../src/i18n/index.js";
import { api, withEnvelope, type ApiFailure, type JourneyBuild } from "../../../api.js";
import { busyCard, type BusyStage } from "../../ai-busy.js";
import { h } from "../../dom.js";
import { inlineIcon } from "../../icons.js";
import { registerBuilder, registerJourneyScreen } from "../journey-mode.js";
import { narratedLines } from "./narration.js";
import type { JourneyCtx } from "../types.js";

/** The build's body (5.4) from the draft. */
export function buildBody(ctx: JourneyCtx, d: JourneyDraft, base: string, prebuilt: JourneyBuild["prebuilt"]): JourneyBuild {
  const { fields, steps } = draftFinals(d);
  const framing = Object.entries(d.framing.shots)
    .filter(([, s]) => s.target || s.offset || s.center || s.framing || s.smoothness || s.position)
    .map(([beat, s]) => ({ beat, ...(s.target ? { target: s.target } : {}), ...(s.offset ? { offset: s.offset } : {}), ...(s.center ? { center: true } : {}), ...(s.framing ? { framing: s.framing } : {}), ...(s.smoothness ? { smoothness: s.smoothness } : {}), ...(s.position ? { position: s.position } : {}) }));
  const narration = value(d, "narration.on") === "yes" ? narratedLines(d).map((l) => ({ beat: l.beat.id, text: l.text, ...(l.tone ? { tone: l.tone } : {}) })) : [];
  const tr = d.music.track;
  // The translation checked in the Text step (11.4) goes with the captions, for the phrases the edit keeps.
  let translation: ReturnType<typeof buildTranslation>;
  if (value(d, "captions.on") === "yes" && d.text.translation) {
    const doc = ctx.doc();
    translation = buildTranslation(d, textPhrases(doc, new Map(d.text.fixes)), cutKeys(d, doc, ctx.scripts()));
  }
  return {
    plan: d.plan!.id,
    base,
    prebuilt,
    fields,
    steps,
    script: d.script!,
    ...(d.ordered ? { ordered: true } : {}),
    ...(d.text.edited ? { textEdited: true } : {}),
    decisions: {
      framing,
      narration,
      ...(tr && value(d, "music.on") === "yes" ? { music: { from: tr.from, id: tr.id } } : {}),
      captions: { what: d.captions.what, ...(translation ? { translation } : {}) },
    },
  };
}

/** 17.1: what the build button does. */
async function startBuild(ctx: JourneyCtx): Promise<void> {
  const d0 = ctx.draft();
  if (!d0.plan || !d0.script) return;
  if (d0.build?.state === "done") {
    // "Build again" (18.1): undo the last build first.
    if (contentKey(ctx.store.project) !== d0.build.builtKey && !window.confirm(t("journey.undoAll.confirm"))) return;
    try {
      await api.autoEditUndo();
    } catch (e) {
      ctx.message((e as Error).message, "error");
      return;
    }
  }
  await ctx.store.flush().catch(() => {});
  const d = ctx.draft();
  const scripts = ctx.scripts();
  await Promise.all(d.request.material.filter((id) => scripts.has(id)).map((id) => withEnvelope(scripts, id)));
  const base = contentKey(ctx.store.project);
  let prebuilt;
  try {
    prebuilt = prebuild(ctx.store.project, d, { sources: ctx.sources(), scripts });
  } catch (e) {
    ctx.message((e as Error).message, "error");
    return;
  }
  const body = buildBody(ctx, d, base, prebuilt);
  try {
    let run: string | undefined;
    let basic = false;
    if (ctx.start()?.assistant) {
      // The server keeps the conversation the plan was asked in (it holds the request), else opens a new one.
      const text = d.request.text.trim() || t("journey.title");
      run = (await ctx.chat.send(text, { journey: body })).run;
    } else {
      run = (await api.journeyApply(body)).run.id;
      basic = true;
    }
    ctx.update((x) => ({ ...x, build: { run: run ?? "", state: "running", ...(basic ? { basic: true as const } : {}) } }));
    ctx.go("building");
  } catch (e) {
    const err = e as ApiFailure;
    if (err.status === 409 && err.code === "stale") {
      ctx.update((x) => ({ ...x, baseKey: x.baseKey ?? "stale" }));
      ctx.message(err.message, "warn");
    } else if (err.status === 409) ctx.message(t("journey.build.busy"), "warn");
    else ctx.message(err.message, "error");
  }
}
registerBuilder(startBuild);

/**
 * The lines expected before the assistant reports its own steps (17.2, control 2): the steps of
 * `buildProgress`, in the order the block asks the assistant to report them.
 */
export function expectedLines(d: JourneyDraft): BusyStage[] {
  const { fields, steps } = draftFinals(d);
  const out: BusyStage[] = [{ id: "cut", label: t("journey.building.cut"), state: "done" }];
  const anims = (d.script?.beats ?? []).filter((b) => b.type === "animation" || b.type === "scene" || b.type === "moment" || b.type === "overlay");
  const lang = value(d, "captions.language");
  for (const id of d.script ? buildProgress(steps, d.script, fields) : ["check"]) {
    if (id === "cuts") continue;
    if (id === "animations") {
      for (const b of anims.slice(0, 4)) out.push({ id: `a-${b.id}`, label: t("journey.building.animation", { title: b.title }), state: "waiting" });
      if (anims.length > 4) out.push({ id: "a-more", label: `+${anims.length - 4}`, state: "waiting" });
      continue;
    }
    const label = id === "broll" ? t("journey.building.broll") : id === "check" ? t("journey.building.check") : t(`journey.step.${id}` as "journey.step.music");
    out.push({ id, label, state: "waiting" });
    if (id === "captions" && lang && lang !== "spoken") out.push({ id: "translate", label: t("journey.building.translate"), state: "waiting" });
  }
  return out;
}

const STATE: Record<AutoEditRun["steps"][number]["state"], BusyStage["state"]> = { pending: "waiting", running: "running", done: "done", error: "failed" };

function mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void {
  const { main } = host;
  const d = ctx.draft();
  let run: AutoEditRun | null = null;
  let ended = false;
  let gone = false;
  const piece = d.plan?.scope === "piece" || d.plan?.kind === "animated";
  const stages = (): BusyStage[] => (run?.steps.length ? run.steps.map((s) => ({ id: s.id, label: s.label, state: STATE[s.state], ...(s.note ? { detail: s.note } : {}) })) : expectedLines(ctx.draft()));
  const stop = () => void ctx.chat.stop();
  const card = busyCard({ title: piece ? t("journey.building.title.piece") : t("journey.building.title"), stages: stages(), progress: null, usual: 180, onCancel: stop });
  const stopBtn = h("button", { type: "button", class: "btn", "data-act": "build-stop" }, inlineIcon("stop", 13), t("journey.stop"));
  stopBtn.onclick = stop;
  const acts = h("div", { class: "jm-build-acts" }, stopBtn);
  main.append(h("div", { class: "jm-waiting jm-building" }, h("h1", { class: "jm-h1" }, piece ? t("journey.building.title.piece") : t("journey.building.title")), h("p", { class: "jm-muted" }, t("journey.building.sub")), card.el, acts));
  ctx.setFooter(null);

  const finished = (state: "done" | "stopped" | "failed") => {
    if (ended) return;
    ended = true;
    if (state === "done") {
      // Wait for the project the build made, then review it.
      let waited = false;
      const go = () => {
        if (waited || gone) return;
        waited = true;
        offP();
        ctx.update((x) => (x.build ? { ...x, build: { ...x.build, state: "done", builtKey: contentKey(ctx.store.project) } } : x));
        ctx.go("review");
      };
      const offP = ctx.store.on((r) => {
        if (r === "project") go();
      });
      window.setTimeout(go, 500);
      return;
    }
    ctx.update((x) => (x.build ? { ...x, build: { ...x.build, state } } : x));
    card.update({ stages: stages() });
    const undo = h("button", { type: "button", class: "btn", "data-act": "build-undo" }, inlineIcon("undo", 13), t("journey.undoAll"));
    undo.onclick = async () => {
      try {
        await api.autoEditUndo();
        ctx.update((x) => {
          const { build: _b, ...rest } = x;
          return rest as JourneyDraft;
        });
        ctx.message(t("journey.undone"), "info");
        ctx.go("summary");
      } catch (e) {
        ctx.message((e as Error).message, "error");
      }
    };
    const see = h("button", { type: "button", class: "btn", "data-act": "build-see" }, t("journey.building.see"));
    see.onclick = () => ctx.go("review");
    const retry = h("button", { type: "button", class: "btn build", "data-act": "build-retry" }, t("journey.retry"));
    retry.onclick = async () => {
      try {
        await ctx.chat.send(t("journey.building.continue"), { refine: "continue" });
        ended = false;
        ctx.update((x) => (x.build ? { ...x, build: { ...x.build, state: "running" } } : x));
        acts.replaceChildren(stopBtn);
      } catch (e) {
        ctx.message((e as Error).message, "error");
      }
    };
    acts.replaceChildren(undo, see, ...(ctx.draft().build?.basic ? [] : [retry]));
  };

  const take = (r: AutoEditRun | null) => {
    const b = ctx.draft().build;
    if (!r || !b) return;
    if (b.run && r.id !== b.run) return;
    if (!b.run && r.journey !== ctx.draft().plan?.id) return;
    if (!b.run) ctx.update((x) => (x.build ? { ...x, build: { ...x.build, run: r.id } } : x));
    run = r;
    card.update({ stages: stages() });
    if (r.state === "done") finished(r.steps.some((s) => s.state === "error") ? "failed" : "done");
    else if (r.state === "stopped") finished("stopped");
  };

  const off = ctx.onEvent((ev) => {
    if (ev.type === "auto-edit") take(ev.run);
    if (ev.type === "chat") {
      const e = ev.event as { type?: string };
      if (e?.type === "error" && !ended) finished("failed");
    }
  });
  // A reload, or a run that ended before the screen opened.
  void api.autoEdit().then((r) => take(r.run), () => {});
  return () => {
    gone = true;
    off();
    card.destroy();
  };
}

registerJourneyScreen({ id: "building", mount });
