/**
 * The render dialog's done state, under the result (docs/AI-JOURNEY.md 19.1; AI plan 6.8): what
 * stayed of this video (the digest's summary, from GET /api/digest, fetched again while its wording
 * is being written), "Keep as an example" (POST /api/digest/off) and, when this render saved
 * memories, each with where it goes next time: Always · In this project · No. Only for a final
 * render of the whole timeline (a draft or a range makes no digest).
 */
import { t } from "../../../src/i18n/index.js";
import { api, type DigestStatus } from "../api.js";
import { h } from "./dom.js";
import { inlineIcon } from "./icons.js";
import { stateBadge } from "./inspector.js";

type Where = "global" | "project" | "no";

/** How long the summary is asked for again while the assistant writes it. */
const POLL_MS = 1500;
const POLL_MAX = 40;

export function digestBlock(say: (text: string, kind: "error" | "info") => void): { el: HTMLElement; destroy(): void } {
  const el = h("div", { class: "rd-digest", hidden: true });
  let timer = 0;
  let tries = 0;
  let gone = false;
  /** Where each saved memory is now (the page's own choice wins over a later fetch). */
  const where = new Map<string, Where>();
  const texts = new Map<string, string>();
  /** A memory's id now (a move gives it a new id in the other file). */
  const current = new Map<string, string>();

  const paint = (s: DigestStatus) => {
    if (gone) return;
    const d = s.digest;
    if (!d) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const learn = h("input", { type: "checkbox", class: "rd-learn-sw", "data-act": "digest-learn", checked: !d.off }) as HTMLInputElement;
    const summary = h("p", { class: `rd-digest-text${d.off ? " off" : ""}` }, d.summary);
    learn.onchange = () => {
      summary.classList.toggle("off", !learn.checked);
      void api.digestOff(!learn.checked).catch((e) => {
        learn.checked = !learn.checked;
        summary.classList.toggle("off", !learn.checked);
        say((e as Error).message, "error");
      });
    };
    const head = h(
      "div",
      { class: "rd-digest-head" },
      h("b", {}, t("journey.digest.title")),
      h("span", { class: "info", "data-tip": t("journey.digest.tip") }, inlineIcon("info", 13)),
      s.state === "working" ? stateBadge("rd-digest-state", "working", t("journey.digest.working")) : null,
      h("label", { class: "rd-learn" }, learn, h("span", {}, t("journey.digest.learn"))),
    );
    el.replaceChildren(head, summary);
    const saved = s.saved.slice(0, 2);
    if (!saved.length) return;
    const rows = saved.map((m) => {
      if (!where.has(m.id)) where.set(m.id, m.scope);
      texts.set(m.id, m.text);
      const seg = h("div", { class: "seg rd-mem-seg", role: "radiogroup" });
      const opt = (w: Where, label: string) => {
        const b = h("button", { type: "button", role: "radio", "data-act": w === "no" ? "memory-undo" : "memory-move", "data-where": w, "aria-checked": String(where.get(m.id) === w) }, label);
        b.classList.toggle("on", where.get(m.id) === w);
        b.onclick = () => void choose(m.id, w).then(() => paintSeg());
        return b;
      };
      const paintSeg = () => seg.replaceChildren(opt("global", t("journey.digest.always")), opt("project", t("journey.digest.project")), opt("no", t("journey.digest.no")));
      paintSeg();
      return h("div", { class: "rd-mem", "data-id": m.id }, h("span", { class: "rd-mem-text" }, m.text), seg);
    });
    el.append(h("div", { class: "rd-digest-head" }, h("b", {}, t("journey.digest.remember"))), ...rows);
  };

  /** Moves a saved memory: between the two files, to nothing (a tombstone), or back from nothing. */
  const choose = async (id: string, to: Where): Promise<void> => {
    const from = where.get(id);
    if (!from || from === to) return;
    try {
      const now = current.get(id) ?? id;
      if (to === "no") await api.memoryUndo(now);
      else if (from === "no") {
        // Back from "No": allowed again and written to the chosen memory (its new id read back).
        const text = texts.get(id) ?? "";
        await api.learningAllow("memory", text).catch(() => {});
        const key = to === "global" ? "global" : "project";
        const cur = (await api.memory())[key] ?? "";
        const after = (await api.saveMemory({ [key]: `${cur.replace(/\s*$/, "")}\n- ${text}\n`.replace(/^\n/, "") }))[key];
        const line = after.split("\n").find((l) => l.endsWith(` ${text}`));
        const m = line && /^- \[([gp]\d+)\]/.exec(line);
        if (m) current.set(id, m[1]);
      } else current.set(id, (await api.memoryMove(now)).item.id);
      where.set(id, to);
    } catch (e) {
      say((e as Error).message, "error");
    }
  };

  const load = () => {
    window.clearTimeout(timer);
    void api.digest().then(
      (s) => {
        paint(s);
        if (s.state === "working" && ++tries < POLL_MAX) timer = window.setTimeout(load, POLL_MS);
      },
      () => {},
    );
  };
  load();
  return {
    el,
    destroy() {
      gone = true;
      window.clearTimeout(timer);
    },
  };
}
