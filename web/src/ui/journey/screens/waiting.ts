/** S2. Waiting for the plan (docs/AI-JOURNEY.md 10): the stages, the single question. */
import { timelineKey, value, withPlan } from "../../../../../src/core/journey-draft.js";
import type { JourneyPlan } from "../../../../../src/core/journey.js";
import { t } from "../../../../../src/i18n/index.js";
import { api } from "../../../api.js";
import { busyCard, type BusyStage } from "../../ai-busy.js";
import { h } from "../../dom.js";
import { inlineIcon } from "../../icons.js";
import { registerJourneyScreen } from "../journey-mode.js";
import type { JourneyCtx } from "../types.js";
import { chipsPlan } from "../chips.js";
import { syncDraft } from "./text.js";

type Stage = "listen" | "look" | "recall" | "write" | "steps";
const ORDER: Stage[] = ["listen", "look", "recall", "write", "steps"];

/** The stages that apply to this request (10, "Listed when"). */
function stagesFor(ctx: JourneyCtx): Stage[] {
  const d = ctx.draft();
  const s = ctx.start();
  const marked = new Set(d.request.material);
  const files = (s?.material ?? []).filter((m) => marked.has(m.id));
  return ORDER.filter((st) => (st === "listen" ? files.some((m) => m.type === "video" || m.type === "audio") : st === "look" ? files.length > 0 : st === "write" ? !!s?.assistant : true));
}

function mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void {
  const { main } = host;
  const job = `jp-${Math.random().toString(36).slice(2, 10)}`;
  const list = stagesFor(ctx);
  let at: Stage | null = null;
  let done = false;
  let gone = false;
  const stages = (): BusyStage[] =>
    list.map((id) => {
      const i = list.indexOf(id);
      const cur = at ? list.indexOf(at) : -1;
      return { id, label: t(`journey.waiting.${id}` as "journey.waiting.listen"), state: done || i < cur ? "done" : i === cur ? "running" : "waiting" };
    });
  const stop = () => {
    gone = true;
    void api.journeyPlanCancel(job).catch(() => {});
    ctx.go("request");
  };
  const card = busyCard({ title: t("journey.waiting.title"), stages: stages(), progress: null, usual: 20, onCancel: stop });
  const stopBtn = h("button", { type: "button", class: "btn", "data-act": "waiting-stop" }, inlineIcon("stop", 13), t("journey.stop"));
  stopBtn.onclick = stop;
  const body = h("div", { class: "jm-waiting" }, h("h1", { class: "jm-h1" }, t("journey.waiting.title")), h("p", { class: "jm-muted" }, t("journey.waiting.sub")), card.el, stopBtn);
  main.append(body);
  ctx.setFooter(null);

  const off = ctx.onEvent((ev) => {
    if (ev.type !== "text-ai" || ev.job !== job || !ev.stage) return;
    at = ev.stage;
    card.update({ stages: stages() });
  });

  const question = (plan: JourneyPlan) => {
    const ask = plan.ask!;
    const answer = (text: string) => {
      ctx.update((d) => ({ ...d, request: { ...d.request, answered: text } }));
      body.replaceChildren(h("h1", { class: "jm-h1" }, t("journey.waiting.title")), card.el, stopBtn);
      done = false;
      at = null;
      card.update({ stages: stages() });
      void run(true);
    };
    const other = h("input", { type: "text", class: "jm-ask-other", "data-act": "ask-other", placeholder: t("journey.ask.other"), maxlength: "300" }) as HTMLInputElement;
    other.onkeydown = (e) => {
      if (e.key === "Enter" && other.value.trim()) answer(other.value.trim());
    };
    const skip = h("button", { type: "button", class: "jm-link", "data-act": "ask-skip" }, t("journey.ask.skip"));
    skip.onclick = () => {
      ctx.update((d) => ({ ...d, request: { ...d.request, answered: "" } }));
      ctx.go(ctx.draft().screen);
    };
    body.replaceChildren(
      h(
        "div",
        { class: "jm-question" },
        h("p", { class: "jm-q" }, inlineIcon("sparkle", 15), h("span", {}, ask.question)),
        h(
          "div",
          { class: "jm-q-opts" },
          ...ask.options.map((o, i) => {
            const b = h("button", { type: "button", class: "btn", "data-act": "ask-option", "data-i": String(i) }, o);
            b.onclick = () => answer(o);
            return b;
          }),
        ),
        other,
        skip,
      ),
    );
    other.focus();
  };

  const run = async (second = false) => {
    await ctx.store.flush().catch(() => {});
    const d = ctx.draft();
    const text = d.request.answered ? `${d.request.text}\n${d.request.answered}` : d.request.text;
    try {
      const plan = await api.journeyPlan({
        request: text,
        scope: d.request.scope,
        ...(d.request.range ? { range: d.request.range } : {}),
        at: d.request.at,
        material: d.request.material,
        ...chipsPlan(ctx),
        ...(d.request.example ? { example: d.request.example } : {}),
        newVideo: d.newVideo,
        ...(second ? { noAsk: true } : {}),
        ...(d.request.routine ? { usual: true } : {}),
        job,
      });
      if (gone) return;
      done = true;
      card.update({ stages: stages() });
      const { job: _j, ...clean } = plan;
      const base = timelineKey(ctx.store.project);
      // Waiting stays the screen until the question is answered; withPlan picks the first station.
      // Without the Text step nothing is cut: the script keeps all the speech, whatever it was written with.
      if (clean.fields["text.on"]?.value !== "yes" && clean.script.beats.some((b) => b.words)) await ctx.loadScripts().catch(() => {});
      if (gone) return;
      ctx.update((x) => withPlan({ ...x, baseKey: base }, clean as JourneyPlan, base));
      if (value(ctx.draft(), "text.on") !== "yes" && clean.script.beats.some((b) => b.words)) ctx.update((x) => syncDraft(x, ctx.doc(), new Set()), "plan");
      if (clean.ask && ctx.draft().request.answered === undefined && !second) {
        // withPlan moved the draft's screen; keep showing the question here.
        question(clean as JourneyPlan);
        return;
      }
      if (ctx.draft().request.routine && clean.routine && !clean.ask && !clean.cannot.length) {
        await ctx.build();
        return;
      }
      ctx.go(ctx.draft().screen);
    } catch (e) {
      if (gone) return;
      const code = (e as { code?: string }).code;
      if (code === "canceled") return;
      ctx.message((e as Error).message, "error");
      ctx.go("request");
    }
  };
  void run(ctx.draft().request.answered !== undefined && ctx.draft().request.answered !== "");

  return () => {
    off();
    card.destroy();
  };
}

registerJourneyScreen({ id: "waiting", mount });
