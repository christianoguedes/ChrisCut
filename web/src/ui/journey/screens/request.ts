/** S1. Request (docs/AI-JOURNEY.md 9): what the person wants, in their words, and what goes in. */
import { changeFormat, lengthOf } from "../../../../../src/core/edit.js";
import { MAX_REQUEST, newDraft, stations } from "../../../../../src/core/journey-draft.js";
import { STEP_ORDER, type EditKind } from "../../../../../src/core/journey.js";
import { t, tn } from "../../../../../src/i18n/index.js";
import { frameSize, type Aspect } from "../../../../../src/schema/project.js";
import { api } from "../../../api.js";
import { spinner } from "../../ai-busy.js";
import { h } from "../../dom.js";
import { pickFiles } from "../../filebrowser.js";
import { iconButton, info, inlineIcon } from "../../icons.js";
import { planDrop, readDrop } from "../../import-drop.js";
import { fmtClock } from "../../script-view.js";
import { seg } from "../controls.js";
import { registerJourneyScreen } from "../journey-mode.js";
import { forgotToast } from "../source-mark.js";
import type { JourneyCtx } from "../types.js";

const ASPECTS: Aspect[] = ["9:16", "16:9", "1:1", "4:5"];
const SUGGEST_AFTER = 800;
const SUGGEST_MIN = 12;

function fmtDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  } catch {
    return "";
  }
}

function ago(ms: number): string {
  const m = Math.max(1, Math.round((Date.now() - ms) / 60_000));
  return m < 60 ? tn("journey.ago.minutes", m) : tn("journey.ago.hours", Math.round(m / 60));
}

/** The kind the marked material points to (S1 control 17). */
function materialKind(ctx: JourneyCtx): EditKind {
  const s = ctx.start();
  const marked = new Set(ctx.draft().request.material);
  const files = (s?.material ?? []).filter((m) => marked.has(m.id));
  if (!files.length) return "animated";
  return files.some((m) => m.speech === "yes" || m.transcript) ? "talk" : "footage";
}

/** Starts the plan (S2) from the request. */
export function propose(ctx: JourneyCtx, o: { routine?: boolean } = {}): void {
  ctx.update((d) => ({ ...d, request: { ...d.request, answered: undefined, routine: o.routine ? true : undefined } }));
  ctx.go("waiting");
}

function mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void {
  const { main, side } = host;
  const store = ctx.store;
  const drops: (() => void)[] = [];
  let suggested: string[] = [];
  let suggestTimer = 0;
  let suggestAbort: AbortController | null = null;
  let importing = 0;

  const box = h("textarea", { class: "jm-request", "data-act": "request-text", rows: 3, maxlength: String(MAX_REQUEST), placeholder: t("journey.request.placeholder"), "aria-label": t("journey.request.title") }) as HTMLTextAreaElement;
  box.value = ctx.draft().request.text;
  const grow = () => {
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 8 * 22 + 16)}px`;
  };
  box.oninput = () => {
    const text = box.value.slice(0, MAX_REQUEST);
    ctx.update((d) => ({ ...d, request: { ...d.request, text } }), "request-text");
    grow();
    paintFooter();
    scheduleSuggest();
  };

  const cont = h("div", { class: "jm-continue" });
  const cannot = h("div", { class: "jm-cannot" });
  const edits = h("section", { class: "jm-block jm-edits" });
  const where = h("section", { class: "jm-block jm-where" });
  const material = h("section", { class: "jm-block jm-material" });
  const remember = h("section", { class: "jm-remember" });
  const noAssist = h("div", { class: "jm-noassist", hidden: true });
  main.append(cont, h("h1", { class: "jm-h1" }, t("journey.request.title")), box, cannot, edits, where, material, noAssist);
  side.append(remember);
  window.setTimeout(() => {
    grow();
    box.focus();
  }, 0);

  // ---------------------------------------------------------- the continue bar (16)
  const paintContinue = () => {
    const d = ctx.draft();
    cont.replaceChildren();
    const at = d.screen === "request" ? (stations(d).find((s) => s !== "request" && d.visited[s as never]) ?? null) : d.screen;
    const last = [...stations(d)].reverse().find((s) => s !== "review" && s !== "request" && (d.visited[s as never] || s === "script")) ?? null;
    const step = at ?? last;
    if (!d.plan || !step) return;
    const go = h("button", { type: "button", class: "btn sm jm-green", "data-act": "draft-continue" }, t("journey.draft.continue"));
    go.onclick = () => ctx.go(step);
    const restart = h("button", { type: "button", class: "btn sm flat", "data-act": "draft-restart" }, t("journey.draft.restart"));
    restart.onclick = () => {
      const old = ctx.draft();
      if (old.plan) void api.journeyLeft(old.plan.id).catch(() => {});
      ctx.update((x) => ({ ...newDraft(x.file, { newVideo: x.newVideo, at: x.request.at, scope: x.request.scope, material: x.request.material, range: x.request.range }), request: { ...x.request, answered: undefined } }));
      paintAll();
    };
    cont.append(inlineIcon("history", 14), h("span", {}, t("journey.draft.left", { step: t(`journey.step.${step}` as "journey.step.text"), time: ago(d.at) })), go, restart);
  };

  // ---------------------------------------------------------- what cannot be done (19)
  const paintCannot = () => {
    const d = ctx.draft();
    cannot.replaceChildren(...(d.plan?.cannot ?? []).map((c) => h("div", { class: "jm-cannot-line" }, inlineIcon("warning", 13), h("span", {}, t("journey.cannot.line", { step: t(`journey.step.${c.step}` as "journey.step.text"), because: c.because })))));
  };

  // ---------------------------------------------------------- latest edits (2, 3)
  const paintEdits = () => {
    const s = ctx.start();
    const list = (s?.edits ?? []).slice(0, 4);
    edits.hidden = !list.length;
    if (!list.length) return edits.replaceChildren();
    const pick = ctx.draft().request.example;
    edits.replaceChildren(
      h("h2", { class: "jm-h2" }, t("journey.request.edits"), info(t("journey.request.editsTip"))),
      h(
        "div",
        { class: "jm-edit-cards" },
        ...list.map((e) => {
          const b = h(
            "button",
            { type: "button", class: `jm-edit${pick === e.id ? " on" : ""}`, "data-act": "example", "data-edit": e.id, "aria-pressed": String(pick === e.id), "data-tip": e.summary },
            h("b", { class: "jm-edit-title" }, e.title),
            h("span", { class: "jm-edit-meta" }, `${fmtDate(e.at)} · ${t(`journey.kind.${e.kind}` as "journey.kind.talk")}`),
            h("span", { class: "jm-edit-sum" }, e.summary),
          );
          b.onclick = () => {
            ctx.update((d) => ({ ...d, request: { ...d.request, example: d.request.example === e.id ? undefined : e.id } }));
            paintEdits();
            paintFooter();
          };
          return b;
        }),
      ),
    );
  };

  // ---------------------------------------------------------- where (4, 5, 6) or format (12)
  const paintWhere = () => {
    const d = ctx.draft();
    const p = store.project;
    if (d.newVideo || !p.clips.length) {
      if (!d.newVideo) return where.replaceChildren();
      const fs = frameSize(p);
      const cur = (p.format.aspect as string) ?? (fs.width > fs.height ? "16:9" : "9:16");
      where.replaceChildren(
        h("h2", { class: "jm-h2" }, t("journey.request.format")),
        seg(
          ASPECTS.map((a) => ({ value: a, label: a })),
          cur,
          (a) => {
            store.apply(changeFormat(store.project, a as Aspect));
            ctx.update((x) => ({ ...x, request: { ...x.request, chosen: { ...x.request.chosen, "format.aspect": a } } }));
            paintWhere();
          },
          { act: "format", label: t("journey.request.format") },
        ),
      );
      for (const b of where.querySelectorAll<HTMLElement>("[data-value]")) b.dataset.aspect = b.dataset.value!;
      return;
    }
    const sel = ctx.selection().map((id) => p.clips.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c);
    const len = (c: (typeof sel)[number]) => lengthOf(c, ctx.sources(), p.assets);
    const range = sel.length ? { start: Math.min(...sel.map((c) => c.start)), end: Math.max(...sel.map((c) => c.start + len(c))) } : null;
    const tlEnd = Math.max(0, ...p.clips.map((c) => c.start + len(c)));
    const scope = d.request.scope === "stretch" ? (d.request.range ? "selection" : "stretch") : "video";
    const opt = (id: "video" | "stretch" | "selection", title: string, sub: string, disabled = false) => {
      const b = h("button", { type: "button", class: `jm-where-opt${scope === id ? " on" : ""}`, "data-act": "where", "data-scope": id, role: "radio", "aria-checked": String(scope === id), disabled }, h("b", {}, title), h("span", {}, sub));
      b.onclick = () => {
        const onTl = [...new Set(p.clips.map((c) => c.asset))];
        ctx.update((x) => {
          if (id === "video") return { ...x, request: { ...x.request, scope: "video", range: undefined, material: onTl.filter((a) => (ctx.start()?.material ?? []).some((m) => m.id === a) || true) } };
          if (id === "stretch") return { ...x, request: { ...x.request, scope: "stretch", range: undefined, material: [] } };
          return { ...x, request: { ...x.request, scope: "stretch", range: range!, material: [...new Set(sel.map((c) => c.asset))] } };
        });
        paintWhere();
        paintMaterial();
        paintFooter();
      };
      return b;
    };
    where.replaceChildren(
      h("h2", { class: "jm-h2" }, t("journey.request.where")),
      h(
        "div",
        { class: "jm-where-opts", role: "radiogroup" },
        opt("video", t("journey.where.video"), fmtClock(tlEnd)),
        opt("stretch", t("journey.where.stretch"), t("journey.where.stretchSub")),
        opt("selection", t("journey.where.selection"), range ? fmtClock(range.end - range.start) : t("journey.where.noSelection"), !range),
      ),
    );
  };

  // ---------------------------------------------------------- material (7–11)
  const toggle = (id: string) => {
    ctx.update((d) => {
      const m = d.request.material;
      return { ...d, request: { ...d.request, material: m.includes(id) ? m.filter((x) => x !== id) : [...m, id] } };
    });
    paintMaterial();
    paintFooter();
  };
  const importFiles = async (paths: string[], files: File[]) => {
    importing += paths.length + files.length;
    paintMaterial();
    const ids: string[] = [];
    try {
      if (paths.length) ids.push(...(await api.importPaths(paths)).ids);
      for (const f of files) ids.push(...(await api.upload(f)).ids);
    } catch (e) {
      ctx.message((e as Error).message, "error");
    }
    importing = 0;
    await ctx.refreshStart();
    if (ids.length) ctx.update((d) => ({ ...d, request: { ...d.request, material: [...d.request.material, ...ids.filter((i) => !d.request.material.includes(i))] } }));
    paintMaterial();
    paintFooter();
  };
  const addFiles = async () => {
    const paths = await pickFiles({ title: t("journey.request.add"), ok: t("journey.request.addOk") });
    if (paths.length) await importFiles(paths, []);
  };
  const paintMaterial = () => {
    const d = ctx.draft();
    const s = ctx.start();
    const files = (s?.material ?? []).filter((m) => m.type !== "animation");
    const marked = new Set(d.request.material);
    const sug = suggested.filter((id) => !marked.has(id));
    const note = d.request.scope === "video" && !d.newVideo && files.filter((f) => f.onTimeline).every((f) => marked.has(f.id)) && marked.size === files.filter((f) => f.onTimeline).length ? t("journey.request.materialOnTl") : tn("journey.request.materialMarked", marked.size);
    const head = h("h2", { class: "jm-h2" }, t("journey.request.material"), h("span", { class: "jm-muted" }, `${note}${sug.length ? ` · ${tn("journey.request.suggestedCount", sug.length)}` : ""}`));
    if (!files.length && !importing) {
      const choose = h("button", { type: "button", class: "btn", "data-act": "material-add" }, inlineIcon("folder", 14), t("journey.request.choose"));
      choose.onclick = () => void addFiles();
      material.replaceChildren(head, h("div", { class: "jm-drop", "data-act": "material-drop" }, h("p", {}, t("journey.request.drop")), choose));
      return;
    }
    const tiles = files.map((m) => {
      const on = marked.has(m.id);
      const isSug = !on && sug.includes(m.id);
      const thumb = m.type === "audio" ? h("span", { class: "jm-file-icon" }, inlineIcon("audio", 22)) : h("img", { src: m.thumb, alt: "", loading: "lazy", draggable: false });
      const b = h(
        "button",
        { type: "button", class: `jm-file${on ? " on" : ""}${isSug ? " suggested" : ""}`, "data-act": "material-toggle", "data-asset": m.id, "aria-pressed": String(on), ...(isSug ? { "data-tip": t("journey.request.suggested") } : {}) },
        h("span", { class: "jm-file-thumb" }, thumb, on ? h("span", { class: "jm-file-check" }, inlineIcon("check", 12)) : null, isSug ? h("span", { class: "jm-file-sug" }, inlineIcon("sparkle", 11)) : null),
        h("span", { class: "jm-file-name" }, m.name),
        m.onTimeline ? h("span", { class: "jm-file-badge" }, t("journey.request.onTimeline")) : null,
      );
      b.onclick = () => toggle(m.id);
      return b;
    });
    const add = h("button", { type: "button", class: "jm-file add", "data-act": "material-add", "data-tip": t("journey.request.add"), "aria-label": t("journey.request.add") }, importing ? spinner(18) : inlineIcon("plus", 20));
    add.onclick = () => void addFiles();
    material.replaceChildren(head, h("div", { class: "jm-files" }, ...tiles, add));
  };
  material.addEventListener("dragover", (e) => e.preventDefault());
  material.addEventListener("drop", (e) => {
    e.preventDefault();
    const dropped = readDrop(e.dataTransfer);
    void planDrop(dropped).then((plan) => importFiles(plan.paths, plan.upload));
  });

  // Suggested files: the footage search with the request text, 800 ms after typing stops.
  const scheduleSuggest = () => {
    clearTimeout(suggestTimer);
    suggestTimer = window.setTimeout(() => void suggest(), SUGGEST_AFTER);
  };
  const suggest = async () => {
    const text = ctx.draft().request.text.trim();
    const marked = new Set(ctx.draft().request.material);
    const unmarked = (ctx.start()?.material ?? []).filter((m) => !marked.has(m.id));
    suggestAbort?.abort();
    if (text.length < SUGGEST_MIN || !unmarked.length) {
      if (suggested.length) ((suggested = []), paintMaterial());
      return;
    }
    const ctl = new AbortController();
    suggestAbort = ctl;
    try {
      const r = await api.footageSearch({ q: text, assets: unmarked.map((m) => m.id), limit: 12 });
      if (ctl.signal.aborted) return;
      const ids: string[] = [];
      for (const hit of r.hits) {
        if ((hit as { weak?: boolean }).weak || ids.includes(hit.asset) || marked.has(hit.asset)) continue;
        ids.push(hit.asset);
        if (ids.length >= 3) break;
      }
      suggested = ids;
      paintMaterial();
    } catch {
      /* no model, no index, an error: no suggestions */
    }
  };

  // ---------------------------------------------------------- what I remember (13, 14)
  const paintRemember = () => {
    const s = ctx.start();
    const mems = [...(s?.memories ?? [])].sort((a, b) => (a.scope === b.scope ? 0 : a.scope === "project" ? -1 : 1));
    const habits = (s?.habits ?? []).slice(0, 4);
    remember.replaceChildren(h("h2", { class: "jm-h2" }, inlineIcon("bookmark", 14), t("journey.request.remember")));
    if (!mems.length && !habits.length) {
      remember.append(h("p", { class: "jm-muted" }, t("journey.request.nothingRemembered")));
      return;
    }
    for (const m of mems.slice(0, 8)) {
      const x = iconButton("close", t("journey.source.forget"), () => {
        line.classList.add("gone");
        void api.memoryUndo(m.id).then(
          () => {
            forgotToast(ctx);
            void ctx.refreshStart();
          },
          (e) => ctx.message((e as Error).message, "error"),
        );
      }, { cls: "sm flat jm-x", data: { act: "memory-forget", id: m.id } });
      const line = h("div", { class: "jm-mem" }, h("span", { class: "jm-tag" }, t(m.scope === "project" ? "journey.scope.project" : "journey.scope.global")), h("span", { class: "jm-mem-text" }, m.text), x);
      remember.append(line);
    }
    if (mems.length > 8) {
      const all = h("button", { type: "button", class: "jm-link" }, t("journey.request.allMemories"));
      all.onclick = () => ctx.openSettings("memorias");
      remember.append(all);
    }
    for (const hb of habits) {
      const x = iconButton("close", t("journey.source.forget"), () => {
        line.classList.add("gone");
        void api.styleForget(hb.kind, hb.field, hb.value).then(
          (r) => {
            forgotToast(ctx, async () => {
              await api.learningUndo(r.undo);
              await ctx.refreshStart();
            });
            void ctx.refreshStart();
          },
          (e) => ctx.message((e as Error).message, "error"),
        );
      }, { cls: "sm flat jm-x", data: { act: "habit-forget", kind: hb.kind, field: hb.field } });
      const line = h("div", { class: "jm-mem habit", "data-tip": t("journey.request.habitTip", { support: hb.support, of: hb.of, kind: t(`journey.kindName.${hb.kind}` as "journey.kindName.talk") }) }, inlineIcon("history", 13), h("span", { class: "jm-mem-text" }, hb.text), x);
      remember.append(line);
    }
  };

  // ---------------------------------------------------------- no assistant, the footer (15, 17, 18)
  const paintNoAssist = () => {
    const s = ctx.start();
    noAssist.hidden = !s || s.assistant;
    if (noAssist.hidden) return;
    const b = h("button", { type: "button", class: "btn sm", "data-act": "connect" }, t("journey.connect"));
    b.onclick = () => ctx.openSettings("assistentes");
    noAssist.replaceChildren(inlineIcon("warning", 14), h("span", {}, t("journey.request.noAssistant")), b);
  };
  const paintFooter = () => {
    const d = ctx.draft();
    const empty = !d.request.text.trim() && !d.request.example && !d.request.material.length;
    const noteKey = !d.request.text.trim() && !d.request.example ? "journey.request.note.empty" : d.newVideo && !d.request.material.length ? "journey.request.note.noFiles" : "journey.request.note.approve";
    const extra = h("div", { class: "jm-req-extra" }, h("span", { class: "jm-muted" }, t(noteKey)));
    const kind = materialKind(ctx);
    const routine = ctx.start()?.routine?.[kind];
    if (routine) {
      const names = routine.steps.filter((x) => STEP_ORDER.includes(x)).map((x) => t(`journey.step.${x}` as "journey.step.text")).join(" · ");
      const b = h("button", { type: "button", class: "btn jm-usual", "data-act": "usual", "data-tip": names, disabled: empty }, inlineIcon("history", 14), t("journey.request.usual"));
      b.onclick = () => propose(ctx, { routine: true });
      extra.append(b);
    }
    ctx.setFooter({
      back: null,
      extra,
      next: { label: t("journey.request.propose"), onClick: () => propose(ctx), disabled: empty, act: "propose", icon: "sparkle" },
    });
  };

  const paintAll = () => {
    box.value = ctx.draft().request.text;
    paintContinue();
    paintCannot();
    paintEdits();
    paintWhere();
    paintMaterial();
    paintRemember();
    paintNoAssist();
    paintFooter();
  };
  paintAll();
  drops.push(
    ctx.onEvent((ev) => {
      const tp = (ev as { type: string }).type;
      if (tp === "journey-start") {
        paintEdits();
        paintMaterial();
        paintRemember();
        paintNoAssist();
        paintFooter();
      }
    }),
  );
  return () => {
    clearTimeout(suggestTimer);
    suggestAbort?.abort();
    for (const d of drops) d();
  };
}

registerJourneyScreen({ id: "request", mount });

