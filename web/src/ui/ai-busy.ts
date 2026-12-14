/**
 * The loading patterns of everything that depends on the AI or takes time
 * (docs/TEXT-JOURNEY.md, section 4): busy button, busy card with stages, skeleton
 * cards, row by row, top chip, and the slow / failed variants. Each says what is
 * being done, for how long (elapsed m:ss, a percentage when known) and has a Cancel.
 *
 * The elapsed time ticks every second (one shared timer for every pattern on screen).
 * Past twice the usual time a pattern turns "slow": "Taking longer than usual", and
 * "Go on without waiting" where the caller gave a way to go on. A failure says the
 * reason in plain words, with Try again and a way forward without the AI.
 * `topJobs` draws its chips in the top bar's `#topJobs` (left of the Assistant button).
 *
 * Controls carry `data-act`: `busy-cancel`, `busy-skip`, `busy-retry`, `busy-undo`,
 * `busy-dismiss`, and on the top chips `job-open`, `job-cancel`, `job-list`.
 */
import { t } from "../../../src/i18n/index.js";
import { h } from "./dom.js";
import { icon, iconButton, inlineIcon } from "./icons.js";
import { fmtClock } from "./script-view.js";

/** A button or link of a loading pattern ("Go on without waiting", "Try again", "Go on and cut by hand"). */
export interface BusyAction {
  label: string;
  icon?: string;
  act?: string;
  onClick(): void;
}

/** Pattern 6, failed: the reason in plain words, Try again and a way forward without the AI. */
export interface BusyFailure {
  reason: string;
  retry?(): void;
  forward?: BusyAction;
}

/** How long a "done" look stays (pattern 1 and 5). */
export const DONE_MS = 6000;

// ---------- shared pieces

/**
 * The elapsed-time timer: calls `fn` each time the elapsed time since `since()` reaches
 * a new whole second (a timeout to the next second of that job, not a shared interval,
 * so "0:09" shows exactly 9 s after the start).
 */
function onTick(fn: () => void, since: () => number): () => void {
  let id: ReturnType<typeof setTimeout> | null = null;
  const next = () => {
    const ms = Math.max(0, Date.now() - since());
    id = setTimeout(() => {
      fn();
      if (id !== null) next();
    }, 1000 - (ms % 1000));
  };
  next();
  return () => {
    if (id !== null) clearTimeout(id);
    id = null;
  };
}

const elapsed = (since: number) => (Date.now() - since) / 1000;
/** Past twice the usual time. */
const isSlow = (since: number, usual?: number) => usual !== undefined && usual > 0 && elapsed(since) > usual * 2;

/** The round spinner (accent arc on a faint ring). */
export function spinner(size = 14): HTMLElement {
  const s = h("span", { class: "ab-spin", role: "img", "aria-label": t("aiBusy.working") });
  s.style.width = s.style.height = `${size}px`;
  return s;
}

/** An outline button with an icon and a word (rule 8). */
function actButton(a: BusyAction): HTMLButtonElement {
  const b = h("button", { type: "button", class: "btn ab-act" });
  if (a.act) b.dataset.act = a.act;
  if (a.icon) b.append(inlineIcon(a.icon, 14));
  b.append(h("span", {}, a.label));
  b.onclick = (e) => {
    e.stopPropagation();
    a.onClick();
  };
  return b;
}

const cancelButton = (onClick: () => void) => actButton({ label: t("aiBusy.cancel"), icon: "close", act: "busy-cancel", onClick });
const skipButton = (onClick: () => void) => actButton({ label: t("aiBusy.skip"), icon: "arrowRight", act: "busy-skip", onClick });
/** The small × of a pattern too narrow for a "Cancel" word (busy button, top chip). */
const crossButton = (tip: string, act: string, onClick: () => void) =>
  iconButton(
    "close",
    tip,
    (e) => {
      e.stopPropagation();
      onClick();
    },
    { cls: "flat ab-x", data: { act } },
  );

function progressBar(progress: number | null | undefined): HTMLElement | null {
  if (progress === undefined) return null;
  const fill = h("span", { class: "ab-bar-fill" });
  const bar = h("div", { class: "ab-bar", role: "progressbar", "aria-label": t("aiBusy.progress"), "aria-valuemin": "0", "aria-valuemax": "100" }, fill);
  if (progress === null) bar.classList.add("indeterminate");
  else {
    const pct = Math.round(Math.min(1, Math.max(0, progress)) * 100);
    fill.style.width = `${pct}%`;
    bar.setAttribute("aria-valuenow", String(pct));
  }
  return bar;
}

/** "usually under 1 min" (usual in seconds). */
function usualText(usual: number): string {
  return t("aiBusy.usual", { n: String(Math.max(1, Math.ceil(usual / 60))) });
}

/** "Taking longer than usual" (pattern 6, slow). */
function slowLine(): HTMLElement {
  return h("div", { class: "ab-slow", role: "status" }, inlineIcon("warning", 14), h("span", {}, t("aiBusy.slow")));
}

/** The red block of a failure: the reason, Try again, the way forward without the AI. */
function failureBlock(f: BusyFailure, retry: (() => void) | null, extra: Node[] = []): HTMLElement {
  const acts: Node[] = [];
  if (f.retry && retry) acts.push(actButton({ label: t("aiBusy.retry"), icon: "refresh", act: "busy-retry", onClick: retry }));
  if (f.forward) acts.push(actButton(f.forward));
  acts.push(...extra);
  return h(
    "div",
    { class: "ab-failed", role: "alert" },
    h("div", { class: "ab-failed-head" }, inlineIcon("warning", 15), h("span", { class: "ab-failed-reason" }, f.reason)),
    acts.length ? h("div", { class: "ab-actions" }, ...acts) : null,
  );
}

// ---------- 1. busy button

export interface BusyButtonOptions {
  /** "Looking for passages…" */
  label: string;
  /** Usual time (s): past twice this, the slow variant. */
  usual?: number;
  /** When the job started (ms, Date.now()); default now. */
  startedAt?: number;
  onCancel(): void;
}
export interface BusyButton {
  /** Done: check + the result ("3 passages marked") for 6 s, with Undo when given. */
  done(result: string, o?: { onUndo?(): void }): void;
  fail(f: BusyFailure): void;
  /** Back to the plain button at once. */
  reset(): void;
}
/**
 * Pattern 1: the button itself becomes spinner + "Looking for passages… 0:07" + a small
 * × that cancels (the button is hidden and a pill takes its place, so nothing nests a
 * button in a button); done: check + the result + Undo for 6 s, then the plain button.
 */
export function busyButton(button: HTMLButtonElement, o: BusyButtonOptions): BusyButton {
  const pill = h("span", { class: "ab-bbtn", role: "status" });
  let since = o.startedAt ?? Date.now();
  let untick: (() => void) | null = null;
  let doneTimer: ReturnType<typeof setTimeout> | null = null;
  let live = true;
  button.hidden = true;
  button.after(pill);

  const stop = () => {
    untick?.();
    untick = null;
    if (doneTimer !== null) clearTimeout(doneTimer);
    doneTimer = null;
  };
  const busy = () => {
    stop();
    pill.className = "ab-bbtn busy";
    const text = h("span", { class: "ab-bbtn-text" });
    const slowMark = inlineIcon("warning", 13, t("aiBusy.slow"));
    slowMark.classList.add("ab-slow-mark");
    const paint = () => {
      text.textContent = `${o.label} ${fmtClock(elapsed(since))}`;
      const slow = isSlow(since, o.usual);
      pill.classList.toggle("slow", slow);
      slowMark.hidden = !slow;
    };
    pill.replaceChildren(
      spinner(14),
      text,
      slowMark,
      crossButton(t("aiBusy.cancel"), "busy-cancel", () => {
        o.onCancel();
        handle.reset();
      }),
    );
    paint();
    untick = onTick(paint, () => since);
  };
  const handle: BusyButton = {
    done(result, d = {}) {
      if (!live) return;
      stop();
      pill.className = "ab-bbtn done";
      const parts: Node[] = [inlineIcon("check", 14), h("span", { class: "ab-bbtn-text" }, result)];
      if (d.onUndo) {
        const undo = d.onUndo;
        parts.push(
          actButton({
            label: t("aiBusy.undo"),
            icon: "undo",
            act: "busy-undo",
            onClick: () => {
              undo();
              handle.reset();
            },
          }),
        );
      }
      pill.replaceChildren(...parts);
      doneTimer = setTimeout(() => handle.reset(), DONE_MS);
    },
    fail(f) {
      if (!live) return;
      stop();
      pill.className = "ab-bbtn failed";
      const acts: Node[] = [];
      if (f.retry) {
        const retry = f.retry;
        acts.push(
          actButton({
            label: t("aiBusy.retry"),
            icon: "refresh",
            act: "busy-retry",
            onClick: () => {
              since = Date.now();
              busy();
              retry();
            },
          }),
        );
      }
      if (f.forward) acts.push(actButton(f.forward));
      pill.replaceChildren(inlineIcon("warning", 14), h("span", { class: "ab-bbtn-text", role: "alert" }, f.reason), ...acts, crossButton(t("aiBusy.dismiss"), "busy-dismiss", () => handle.reset()));
    },
    reset() {
      if (!live) return;
      live = false;
      stop();
      pill.remove();
      button.hidden = false;
    },
  };
  busy();
  return handle;
}

// ---------- 2. busy card with stages

export interface BusyStage {
  id: string;
  label: string;
  state: "done" | "running" | "waiting" | "failed";
  /** Running: what it does now ("reading take-02.mp4"); done: the count. */
  detail?: string;
  count?: string;
}
export interface BusyCardOptions {
  title: string;
  stages?: BusyStage[];
  /** 0..1, or null when unknown (a moving bar); left out: no bar. */
  progress?: number | null;
  /** Usual time (s), shown as "usually under 1 min"; past twice this, the slow variant. */
  usual?: number;
  /** When the job started (ms, Date.now()); default now. A screen that mounts again passes the job's start. */
  startedAt?: number;
  /** Extra actions next to Cancel ("Go on to the captions without waiting"). */
  actions?: BusyAction[];
  /** Once slow, a "Go on without waiting" button (pattern 6). */
  onSkip?(): void;
  onCancel(): void;
}
export interface BusyCard {
  el: HTMLElement;
  update(o: Partial<BusyCardOptions>): void;
  fail(f: BusyFailure): void;
  /** Busy again after a failure (the job was restarted elsewhere); nothing when it is not failed. */
  resume(): void;
  /** Whether it shows a failure. */
  readonly failed: boolean;
  destroy(): void;
}

function stageRow(s: BusyStage): HTMLElement {
  const mark =
    s.state === "done" ? inlineIcon("check", 16) : s.state === "running" ? spinner(16) : s.state === "failed" ? inlineIcon("warning", 16) : h("span", { class: "ab-circle", "aria-hidden": "true" });
  const right = s.state === "done" ? (s.count ?? s.detail) : s.state === "waiting" ? "" : (s.detail ?? s.count);
  return h(
    "div",
    { class: `ab-stage ${s.state}`, "data-stage": s.id, "data-state": s.state },
    h("span", { class: "ab-stage-mark" }, mark),
    h("span", { class: "ab-stage-label" }, s.label),
    h("span", { class: "ab-stage-detail" }, right ?? ""),
  );
}

/**
 * Pattern 2: a card with a title, an overall progress bar, elapsed and usual time
 * ("0:18 · usually under 1 min"), the stages (done: check + count; running: spinner +
 * detail; waiting: empty circle) and Cancel plus the caller's actions.
 */
export function busyCard(o: BusyCardOptions): BusyCard {
  const opts: BusyCardOptions = { ...o };
  const el = h("div", { class: "ab-card", "aria-busy": "true" });
  let since = opts.startedAt ?? Date.now();
  let failed: BusyFailure | null = null;
  let slow = false;
  let untick: (() => void) | null = null;
  let time: HTMLElement | null = null;

  const timeText = () => `${fmtClock(elapsed(since))}${opts.usual ? ` · ${usualText(opts.usual)}` : ""}`;
  const paint = () => {
    if (failed) {
      el.className = "ab-card failed";
      el.setAttribute("aria-busy", "false");
      const f = failed;
      el.replaceChildren(
        failureBlock(f, () => {
          failed = null;
          since = Date.now();
          start();
          paint();
          f.retry?.();
        }),
      );
      return;
    }
    slow = isSlow(since, opts.usual);
    el.className = `ab-card${slow ? " slow" : ""}`;
    el.setAttribute("aria-busy", "true");
    time = h("span", { class: "ab-time" }, timeText());
    const acts: Node[] = [cancelButton(() => opts.onCancel()), ...(opts.actions ?? []).map(actButton)];
    if (slow && opts.onSkip) {
      const skip = opts.onSkip;
      acts.push(skipButton(() => skip()));
    }
    el.replaceChildren(
      h("div", { class: "ab-card-head" }, spinner(18), h("span", { class: "ab-card-title" }, opts.title), h("span", { class: "ab-fill" }), time),
      progressBar(opts.progress) ?? "",
      slow ? slowLine() : "",
      opts.stages?.length ? h("div", { class: "ab-stages" }, ...opts.stages.map(stageRow)) : "",
      h("div", { class: "ab-actions" }, ...acts),
    );
  };
  const tick = () => {
    if (failed) return;
    if (isSlow(since, opts.usual) !== slow) paint();
    else if (time) time.textContent = timeText();
  };
  const start = () => {
    untick?.();
    untick = onTick(tick, () => since);
  };
  start();
  paint();
  return {
    el,
    update(p) {
      Object.assign(opts, p);
      if (p.startedAt !== undefined) since = p.startedAt;
      if (!failed) paint();
    },
    fail(f) {
      failed = f;
      untick?.();
      untick = null;
      paint();
    },
    resume() {
      if (!failed) return;
      failed = null;
      start();
      paint();
    },
    get failed() {
      return failed !== null;
    },
    destroy() {
      untick?.();
      untick = null;
      el.remove();
    },
  };
}

// ---------- 3. skeleton cards

export interface SkeletonCards {
  el: HTMLElement;
  fail(f: BusyFailure): void;
  destroy(): void;
}
/**
 * Pattern 3: grey pulsing cards in the place of the ones that will come, under one
 * line "Looking for highlights… 0:09" and Cancel.
 */
export function skeletonCards(n: number, o: { label: string; usual?: number; startedAt?: number; onSkip?(): void; onCancel(): void }): SkeletonCards {
  const el = h("div", { class: "ab-skel", "aria-busy": "true" });
  let since = o.startedAt ?? Date.now();
  let untick: (() => void) | null = null;
  let slow = false;
  let text: HTMLElement | null = null;
  const label = () => `${o.label} ${fmtClock(elapsed(since))}`;
  const paint = () => {
    slow = isSlow(since, o.usual);
    text = h("span", { class: "ab-line-text" }, label());
    const acts: Node[] = [cancelButton(() => o.onCancel())];
    if (slow && o.onSkip) {
      const skip = o.onSkip;
      acts.unshift(skipButton(() => skip()));
    }
    const card = () =>
      h("div", { class: "ab-skel-card" }, h("span", { class: "ab-bone w70 tall" }), h("span", { class: "ab-bone" }), h("span", { class: "ab-bone w85" }), h("span", { class: "ab-bone w40 block" }));
    el.className = `ab-skel${slow ? " slow" : ""}`;
    el.replaceChildren(
      h("div", { class: "ab-line" }, spinner(14), text, ...acts),
      slow ? slowLine() : "",
      h("div", { class: "ab-skel-cards" }, ...Array.from({ length: Math.max(1, n) }, card)),
    );
  };
  const tick = () => {
    if (isSlow(since, o.usual) !== slow) paint();
    else if (text) text.textContent = label();
  };
  const start = () => {
    untick?.();
    untick = onTick(tick, () => since);
  };
  start();
  paint();
  return {
    el,
    fail(f) {
      untick?.();
      untick = null;
      el.className = "ab-skel failed";
      el.setAttribute("aria-busy", "false");
      el.replaceChildren(
        failureBlock(f, () => {
          since = Date.now();
          el.setAttribute("aria-busy", "true");
          start();
          paint();
          f.retry?.();
        }),
      );
    },
    destroy() {
      untick?.();
      untick = null;
      el.remove();
    },
  };
}

// ---------- 4. row by row

export interface RowBusy {
  done(result?: Node | string): void;
  fail(reason: string): void;
}
/** One row of a list being filled by the AI: a spinner until it is ready, then its result. */
export function rowBusy(row: HTMLElement): RowBusy {
  const spin = spinner(14);
  spin.classList.add("ab-row-spin");
  row.classList.add("ab-row-busy");
  row.classList.remove("ab-row-failed");
  row.prepend(spin);
  return {
    done(result) {
      spin.remove();
      row.classList.remove("ab-row-busy");
      if (result !== undefined) row.replaceChildren(result);
    },
    fail(reason) {
      row.classList.remove("ab-row-busy");
      row.classList.add("ab-row-failed");
      const mark = inlineIcon("warning", 14, reason);
      mark.classList.add("ab-row-spin");
      mark.setAttribute("role", "img");
      mark.setAttribute("aria-label", reason);
      spin.replaceWith(mark);
    },
  };
}
/**
 * The header line of a row-by-row list: "Choosing the words… 12 of 41", a Cancel and
 * the overall bar; at the end a check.
 */
export function rowsHeader(o: { total: number; label?: string; onCancel(): void }): { el: HTMLElement; update(done: number): void; destroy(): void } {
  const text = h("span", { class: "ab-line-text" });
  const mark = h("span", { class: "ab-line-mark" }, spinner(14));
  const cancel = cancelButton(() => o.onCancel());
  const bar = progressBar(0)!;
  const el = h("div", { class: "ab-rows", "aria-busy": "true" }, h("div", { class: "ab-line" }, mark, text, cancel), bar);
  const update = (done: number) => {
    const of = t("aiBusy.of", { done: String(done), total: String(o.total) });
    text.textContent = o.label ? `${o.label} ${of}` : of;
    const frac = o.total > 0 ? Math.min(1, done / o.total) : 1;
    const pct = Math.round(frac * 100);
    (bar.firstElementChild as HTMLElement).style.width = `${pct}%`;
    bar.setAttribute("aria-valuenow", String(pct));
    const finished = done >= o.total;
    el.classList.toggle("done", finished);
    el.setAttribute("aria-busy", finished ? "false" : "true");
    cancel.hidden = finished;
    mark.replaceChildren(finished ? inlineIcon("check", 14) : spinner(14));
  };
  update(0);
  return { el, update, destroy: () => el.remove() };
}

// ---------- 5. top chip

export interface TopJob {
  id: string;
  /** "Cuts" */
  label: string;
  /** 0..1, or null when unknown (the elapsed time shows instead). */
  progress?: number | null;
  /** When the job started (ms, Date.now()); default now. */
  startedAt?: number;
  /** A click goes to the screen of that job. */
  onOpen?(): void;
  onCancel(): void;
}
interface JobRow extends TopJob {
  since: number;
  state: "running" | "done" | "failed";
  error?: string;
  timer?: ReturnType<typeof setTimeout>;
}

const jobs = new Map<string, JobRow>();
let listOpen = false;
/** Elapsed-time timers of the running jobs, by id. */
const jobTicks = new Map<string, () => void>();

function jobsHost(): HTMLElement | null {
  return document.getElementById("topJobs");
}

/** "Cuts · 58%", "Cuts · 0:09", "Transcription · ready", "Cuts · failed". */
function jobText(j: JobRow): string {
  const tail =
    j.state === "done" ? t("aiBusy.ready") : j.state === "failed" ? t("aiBusy.failed") : typeof j.progress === "number" ? `${Math.round(Math.min(1, Math.max(0, j.progress)) * 100)}%` : fmtClock(elapsed(j.since));
  return `${j.label} · ${tail}`;
}

function jobMark(j: JobRow): HTMLElement {
  return j.state === "running" ? spinner(14) : j.state === "done" ? inlineIcon("check", 14) : inlineIcon("warning", 14);
}

function removeJob(id: string): void {
  const j = jobs.get(id);
  if (j?.timer !== undefined) clearTimeout(j.timer);
  jobs.delete(id);
}

/** The × of a job: cancels it while it runs, dismisses a failed one. */
function jobCross(j: JobRow): HTMLButtonElement | null {
  if (j.state === "done") return null;
  const running = j.state === "running";
  return crossButton(running ? t("aiBusy.cancelJob", { name: j.label }) : t("aiBusy.dismiss"), running ? "job-cancel" : "busy-dismiss", () => {
    if (running) j.onCancel();
    removeJob(j.id);
    renderJobs();
  });
}

function jobOpen(j: JobRow, cls: string): HTMLButtonElement {
  const b = h("button", { type: "button", class: cls, "data-act": "job-open" }, jobMark(j), h("span", { class: "ab-job-text", "data-job-text": j.id }, jobText(j)));
  b.dataset.tip = j.error ?? t("aiBusy.openTip");
  b.onclick = (e) => {
    e.stopPropagation();
    listOpen = false;
    j.onOpen?.();
    if (j.state === "failed") removeJob(j.id);
    renderJobs();
  };
  return b;
}

function closeListOnOutside(e: MouseEvent): void {
  const host = jobsHost();
  if (host && e.target instanceof Node && host.contains(e.target)) return;
  listOpen = false;
  renderJobs();
}

function renderJobs(): void {
  const host = jobsHost();
  const list = [...jobs.values()];
  const running = list.filter((j) => j.state === "running").length;
  for (const [id, stop] of jobTicks) {
    if (jobs.get(id)?.state === "running") continue;
    stop();
    jobTicks.delete(id);
  }
  for (const j of list) if (j.state === "running" && !jobTicks.has(j.id)) jobTicks.set(j.id, onTick(() => tickJob(j.id), () => jobs.get(j.id)?.since ?? Date.now()));
  if (list.length < 2) listOpen = false;
  document.removeEventListener("mousedown", closeListOnOutside, true);
  if (listOpen) document.addEventListener("mousedown", closeListOnOutside, true);
  if (!host) return;
  if (!list.length) return host.replaceChildren();
  if (list.length === 1) {
    const j = list[0];
    host.replaceChildren(h("span", { class: `ab-chip ${j.state}`, "data-job": j.id }, jobOpen(j, "ab-chip-main"), jobCross(j) ?? ""));
    return;
  }
  const state = running ? "running" : list.some((j) => j.state === "failed") ? "failed" : "done";
  const sum = h(
    "button",
    { type: "button", class: "ab-chip-main", "data-act": "job-list", "aria-expanded": String(listOpen), "data-tip": t("aiBusy.jobsTip") },
    state === "running" ? spinner(14) : inlineIcon(state === "done" ? "check" : "warning", 14),
    h("span", { class: "ab-job-text" }, t("aiBusy.jobs", { n: String(running || list.length) })),
  );
  sum.insertAdjacentHTML("beforeend", icon("chevronDown", 14));
  sum.onclick = (e) => {
    e.stopPropagation();
    listOpen = !listOpen;
    renderJobs();
  };
  const parts: Node[] = [h("span", { class: `ab-chip many ${state}` }, sum)];
  if (listOpen) {
    parts.push(
      h(
        "div",
        { class: "ab-jobs-list", role: "list" },
        ...list.map((j) => h("div", { class: `ab-job ${j.state}`, role: "listitem", "data-job": j.id }, jobOpen(j, "ab-job-main"), jobCross(j) ?? "")),
      ),
    );
  }
  host.replaceChildren(h("span", { class: "ab-jobs" }, ...parts));
}

function tickJob(id: string): void {
  const j = jobs.get(id);
  const el = jobsHost()?.querySelector<HTMLElement>(`[data-job-text="${CSS.escape(id)}"]`);
  if (j && el) el.textContent = jobText(j);
}

/**
 * Pattern 5: work that continues after the person left its screen. One job: a chip
 * "Cuts · 58%" + ×, a click opens its screen. Several: one chip "AI working · 2" that
 * opens the list of jobs. Done: a check for 6 s; failed: stays (red) until clicked or closed.
 */
export const topJobs = {
  add(job: TopJob): void {
    const old = jobs.get(job.id);
    if (old?.timer !== undefined) clearTimeout(old.timer);
    jobs.set(job.id, { ...job, since: job.startedAt ?? old?.since ?? Date.now(), state: "running" });
    renderJobs();
  },
  update(id: string, patch: Partial<Omit<TopJob, "id">>): void {
    const j = jobs.get(id);
    if (!j) return;
    Object.assign(j, patch);
    if (patch.startedAt !== undefined) j.since = patch.startedAt;
    renderJobs();
  },
  /** Done: a check for 6 s; with `error`, the failed look (the reason in its tooltip). */
  done(id: string, o?: { error?: string }): void {
    const j = jobs.get(id);
    if (!j) return;
    if (j.timer !== undefined) clearTimeout(j.timer);
    j.timer = undefined;
    if (o?.error) {
      j.state = "failed";
      j.error = o.error;
    } else {
      j.state = "done";
      j.timer = setTimeout(() => {
        removeJob(id);
        renderJobs();
      }, DONE_MS);
    }
    renderJobs();
  },
  /** Takes a job away at once (its screen took over, or it was cancelled elsewhere). */
  remove(id: string): void {
    if (!jobs.has(id)) return;
    removeJob(id);
    renderJobs();
  },
  has(id: string): boolean {
    return jobs.has(id);
  },
};
