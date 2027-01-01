/**
 * EditorStore: the project being edited, the selection, undo/redo and saving.
 *
 * - `apply(next)`      a finished edit: validated, added to history, saved.
 * - `transient(next)`  live feedback while dragging (no history, no save);
 *                      `commit()` turns it into one history step, `cancel()` reverts.
 * - `pushExternal(step)` an edit outside the project file (a sequence's HTML) as
 *                      a step of the same history; undo/redo replay it (async).
 * - Saves are debounced and sent as PUT /api/project, always with the committed
 *   project (never a `transient` one still on show). The server echoes every
 *   save to all open windows; an echo equal to what we have is ignored, a
 *   different project (an agent edited the project file) replaces ours and can
 *   be undone like any other step. Echoes of our own earlier saves can
 *   arrive after newer local edits, so the last saves sent are remembered.
 * - `project.editor` (playhead, marks, selection, zoom…) is saved too, so an
 *   agent reading the project file sees what the person sees, and an agent
 *   writing it moves the editor. It is not part of undo: `setView` changes it
 *   without a history step, and a change that only touches it emits "view".
 */
import { parseProject, ProjectValidationError, type EditorSelection, type EditorState, type Project } from "../../../src/schema/project.js";
import { t, tn } from "../../../src/i18n/index.js";
import { syncLinked } from "../../../src/core/edit.js";
import type { ProjectSnapshot } from "../../../src/server/types.js";
import { api, type SaveConflict } from "../api.js";
import { contentJson as content, contentKey, stableJson } from "../../../src/core/content-key.js";

export { stableJson };

export type Selection = EditorSelection | null;

export type SaveState = "saved" | "pending" | "saving" | "error";

type Reason = "project" | "transient" | "selection" | "save" | "media" | "view" | "history" | "digest";

/**
 * An undo step that is not a project state: e.g. an edit of a sequence's HTML
 * ({file, before, after}). `undo`/`redo` replay it and resolve false when they
 * could not (the file changed meanwhile): the step then leaves the history.
 */
export interface ExternalStep {
  external: true;
  label: string;
  undo(): Promise<boolean>;
  redo(): Promise<boolean>;
}
const isExternal = (e: unknown): e is ExternalStep => (e as ExternalStep)?.external === true;
type Listener = (reason: Reason) => void;

const HISTORY_LIMIT = 200;
/** Where the undo steps wait while the page reloads by itself (a change of language), in this tab only. */
const HISTORY_KEY = "chrisCut.history";
/** At most this many characters of steps are kept over a reload (the tab's storage holds about 5 million). */
const HISTORY_KEEP_CHARS = 3_500_000;

/** What of a snapshot, besides the project, the views draw. */
function mediaKey(s: ProjectSnapshot): string {
  return stableJson([s.media, s.missing, s.mediaErrors, s.error, s.timeline?.warnings, s.voice, s.speech, s.speechPending, s.cutout, s.reversed, s.reframe, s.captionAnimation]);
}

/** True when the server made `a` before `b` (ProjectSnapshot.seq; unknown order counts as newer). */
function isOlder(a: ProjectSnapshot, b: ProjectSnapshot): boolean {
  return typeof a.seq === "number" && typeof b.seq === "number" && a.seq < b.seq;
}

/** Drops undefined keys so equal states compare equal. */
function cleanView(v: EditorState): EditorState | undefined {
  const out = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) as EditorState;
  return Object.keys(out).length ? out : undefined;
}

export class EditorStore {
  snapshot!: ProjectSnapshot & { fonts?: string[] };
  project!: Project;
  selection: Selection = null;
  saveState: SaveState = "saved";
  saveError = "";
  /** Called when a save lost to a newer project file written by someone else. */
  onConflict?: () => void;
  /** An edit (not only the editor state) is waiting to be saved. */
  unsavedEdits = false;

  private past: (Project | ExternalStep)[] = [];
  private future: (Project | ExternalStep)[] = [];
  private transientBase: Project | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private lastSaved = "";
  private saving: Promise<void> = Promise.resolve();
  /** Counts projects adopted from the server (external edits). */
  private received = 0;
  /** Content key of the version the server has, as far as we know: sent with each save. */
  private base = "";
  /** Recent projects we sent to the server: their echoes may arrive after newer local edits. */
  private sent: string[] = [];
  private listeners = new Set<Listener>();

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(r: Reason): void {
    for (const fn of this.listeners) fn(r);
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  get media(): ProjectSnapshot["media"] {
    return this.snapshot.media;
  }
  /** Editor state saved in the project file (playhead, marks, selection, zoom…). */
  get view(): EditorState {
    return this.project?.editor ?? {};
  }

  /** Changes the editor state: saved, but not an undo step. */
  setView(patch: Partial<EditorState>): void {
    const next = cleanView({ ...this.view, ...patch });
    if (stableJson(next ?? null) === stableJson(this.project.editor ?? null)) return;
    this.project = { ...this.project, editor: next };
    if (this.transientBase) this.transientBase = { ...this.transientBase, editor: next };
    this.scheduleSave(800);
  }

  get dragging(): boolean {
    return this.transientBase !== null;
  }

  /** A snapshot arrived from the server (first load, echo of a save, or external edit). */
  receive(s: ProjectSnapshot & { fonts?: string[] }): void {
    const first = !this.snapshot;
    // An answer that was made before the snapshot we hold (it crossed a newer event on the way): its project
    // counts, the state of the files stays the newer one.
    if (!first && isOlder(s, this.snapshot)) s = { ...this.snapshot, project: s.project, timeline: s.timeline, error: s.error, fonts: s.fonts ?? this.snapshot.fonts };
    const incoming = stableJson(s.project);
    const mediaChanged = !first && mediaKey(s) !== mediaKey(this.snapshot);
    this.snapshot = s;
    if (first) {
      this.project = s.project;
      this.lastSaved = incoming;
      this.base = contentKey(s.project);
      this.takeHistory();
      this.selection = s.project.editor?.selection ?? null;
      this.fixSelection();
      this.emit("project");
      this.emit("view");
      return;
    }
    // The edit digest is the server's: always taken as it arrives, never an undo step.
    const digestChanged = stableJson(s.project.digest ?? null) !== stableJson(this.project.digest ?? null);
    if (digestChanged) {
      this.project = { ...this.project, digest: s.project.digest };
      if (this.transientBase) this.transientBase = { ...this.transientBase, digest: s.project.digest };
    }
    if (incoming === stableJson(this.project) || incoming === this.lastSaved || this.sent.includes(incoming) || this.dragging) {
      // Our own save coming back (or a media/proxy update): keep local state.
      // Re-render only if the media changed: a re-render would cancel a drag.
      if (mediaChanged) this.emit("media");
      if (digestChanged) this.emit("digest");
      return;
    }
    // Editor fields: follow only those the other program changed since the
    // last version we know of. An agent that writes back the playhead it read
    // must not move the playhead the person has moved since.
    const knownProject = JSON.parse(this.lastSaved) as Project;
    const known: EditorState = knownProject.editor ?? {};
    const theirs: EditorState = s.project.editor ?? {};
    const merged: Record<string, unknown> = { ...this.view };
    for (const k of new Set([...Object.keys(known), ...Object.keys(theirs)]) as Set<keyof EditorState>)
      if (stableJson(known[k] ?? null) !== stableJson(theirs[k] ?? null)) merged[k] = theirs[k];
    const editor = cleanView(merged as EditorState);
    this.lastSaved = incoming;
    this.base = contentKey(s.project);
    this.received++;
    const viewChanged = stableJson(editor ?? null) !== stableJson(this.project.editor ?? null);
    // Content: compared with the last version we know the server had, so an
    // echo that only carries editor fields does not drop a pending local edit.
    const contentChanged = content(s.project) !== content(knownProject) && content(s.project) !== content(this.project);
    if (contentChanged) {
      this.past.push(this.project);
      if (this.past.length > HISTORY_LIMIT) this.past.shift();
      this.future = [];
    }
    this.project = { ...(contentChanged ? s.project : this.project), editor, digest: s.project.digest };
    if (viewChanged) this.selection = editor?.selection ?? null;
    // Our view differs from the file's: save it (no-op if they are the same).
    if (stableJson(editor ?? null) !== stableJson(theirs)) this.scheduleSave(800);
    this.fixSelection();
    if (contentChanged) this.emit("project");
    if (viewChanged) this.emit("view");
    if (digestChanged) this.emit("digest");
  }

  /** Commits a finished edit. Returns false (and keeps the old project) if it is invalid. */
  /**
   * Runs on every finished edit, after the linked captions followed their clips: Text
   * mode sets it to split the captions again when the look fits more or fewer words
   * (`reflowCaptions`). Returns `next` itself when it has nothing to do.
   */
  reflow: ((prev: Project, next: Project) => Project) | null = null;

  apply(next: Project): boolean {
    let valid: Project | null;
    try {
      // Captions linked to a clip follow it (move, trim, split, delete).
      const prev = this.transientBase ?? this.project;
      next = syncLinked(prev, next);
      if (this.reflow) next = this.reflow(prev, next);
      valid = this.validate(next);
    } catch (e) {
      // Never fail in silence: the caller tells the person; nothing was changed.
      console.error("edit not applied:", e);
      return false;
    }
    if (!valid) return false;
    this.past.push(this.transientBase ?? this.project);
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
    this.transientBase = null;
    this.project = valid;
    this.fixSelection();
    this.scheduleSave();
    this.emit("project");
    return true;
  }

  /**
   * Changes the project as part of the last edit (no new undo step): what that edit
   * brings once something it needed has arrived (the captions split again once the
   * script is loaded). False (nothing changed) when it is invalid.
   */
  amend(next: Project): boolean {
    if (this.transientBase) return false;
    let valid: Project | null;
    try {
      valid = this.validate(syncLinked(this.project, next));
    } catch (e) {
      console.error("edit not applied:", e);
      return false;
    }
    if (!valid) return false;
    this.project = valid;
    this.fixSelection();
    this.scheduleSave();
    this.emit("project");
    return true;
  }

  /** Live update while dragging. */
  transient(next: Project): void {
    if (!this.transientBase) this.transientBase = this.project;
    this.project = syncLinked(this.transientBase, next);
    this.emit("transient");
  }

  commit(): void {
    if (!this.transientBase) return;
    const base = this.transientBase;
    if (stableJson(base) === stableJson(this.project)) {
      this.transientBase = null;
      this.emit("project");
      return;
    }
    const current = this.project;
    this.project = base;
    this.transientBase = null;
    if (!this.apply(current)) this.emit("project");
  }

  cancel(): void {
    if (!this.transientBase) return;
    this.project = this.transientBase;
    this.transientBase = null;
    this.emit("project");
  }

  /**
   * A finished edit outside the project file (a sequence's HTML): one step in
   * the same undo history as the project edits.
   */
  pushExternal(step: ExternalStep): void {
    this.past.push(step);
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
    this.emit("history");
  }

  /**
   * The page is about to reload by itself (a change of language): the undo steps are put
   * away for the page that opens next in this tab, the newest first, as many as fit. A
   * step that is not a project (an animation's version: it lives in this page) ends the list.
   * Call after `flush()`: the steps are only taken back by the same project content.
   */
  keepHistory(): void {
    try {
      let room = HISTORY_KEEP_CHARS;
      const pack = (list: (Project | ExternalStep)[]): string[] => {
        const out: string[] = [];
        for (let i = list.length - 1; i >= 0; i--) {
          const e = list[i]!;
          if ("undo" in e && typeof e.undo === "function") break;
          const json = JSON.stringify(e);
          if (json.length > room) break;
          room -= json.length;
          out.unshift(json);
        }
        return out;
      };
      const past = pack(this.past);
      const future = pack(this.future);
      if (!past.length && !future.length) return sessionStorage.removeItem(HISTORY_KEY);
      sessionStorage.setItem(HISTORY_KEY, JSON.stringify({ file: this.snapshot.file, key: contentKey(this.project), past, future }));
    } catch {
      /* no room, or no storage: the steps are lost, as before */
      try {
        sessionStorage.removeItem(HISTORY_KEY);
      } catch {
        /* nothing to do */
      }
    }
  }

  /** First load: the steps put away by `keepHistory`, when they are of this very project as it is now. */
  private takeHistory(): void {
    try {
      const raw = sessionStorage.getItem(HISTORY_KEY);
      if (!raw) return;
      sessionStorage.removeItem(HISTORY_KEY);
      const kept = JSON.parse(raw) as { file?: string; key?: string; past?: string[]; future?: string[] };
      if (kept.file !== this.snapshot.file || kept.key !== contentKey(this.project)) return;
      const open = (list: string[] | undefined) => (list ?? []).map((j) => parseProject(JSON.parse(j)));
      this.past = open(kept.past);
      this.future = open(kept.future);
    } catch {
      /* a step that no longer opens: no history, as before */
      this.past = [];
      this.future = [];
    }
  }

  undo(): void {
    this.step("undo");
  }

  redo(): void {
    this.step("redo");
  }

  /** Undo/redo run one after the other: an external step is async (it writes a file). */
  private stepping: Promise<void> | null = null;
  private step(dir: "undo" | "redo"): void {
    if (this.stepping) {
      void this.stepping.then(() => this.step(dir));
      return;
    }
    const from = dir === "undo" ? this.past : this.future;
    const to = dir === "undo" ? this.future : this.past;
    const entry = from.pop();
    if (!entry) return;
    if (isExternal(entry)) {
      this.stepping = entry[dir]().then(
        (ok) => {
          // A step that could not be replayed (the file changed meanwhile) leaves the history.
          if (ok) to.push(entry);
        },
        () => {},
      ).finally(() => {
        this.stepping = null;
        this.emit("history");
      });
      return;
    }
    to.push(this.project);
    this.project = { ...entry, editor: this.project.editor, digest: this.project.digest };
    this.fixSelection();
    this.scheduleSave();
    this.emit("project");
  }

  select(sel: Selection): void {
    this.selection = sel;
    this.setView({ selection: sel ?? undefined });
    this.emit("selection");
  }

  /** Writes now (e.g. before rendering). */
  async flush(): Promise<void> {
    if (this.saveState === "pending") {
      clearTimeout(this.saveTimer);
      await this.save();
    } else await this.saving;
  }

  private validate(p: Project): Project | null {
    try {
      return parseProject(p);
    } catch (e) {
      // Told like a failed save (the top bar's mark, a message), then the saving goes on as it was:
      // left as "error", the save still waiting for the edit before this one was dropped, and the
      // file kept what the person had just changed or undone until some later edit.
      const was = this.saveState;
      this.saveState = "error";
      // In the person's language, with where it is; the schema's own words (English, technical) go to the console.
      console.warn(e);
      const issues = e instanceof ProjectValidationError ? e.issues : [];
      const where = issues[0]?.path || "";
      this.saveError = issues.length ? [where ? t("main.invalidEdit", { where }) : t("main.invalidEditPlain"), issues.length > 1 ? tn("main.invalidEditMore", issues.length - 1) : ""].filter(Boolean).join(" ") : (e as Error).message;
      this.emit("save");
      this.saveState = was;
      this.emit("save");
      return null;
    }
  }

  private fixSelection(): void {
    const s = this.selection;
    if (s?.kind === "clip" && !this.project.clips.some((c) => c.id === s.id)) this.selection = null;
    if (s?.kind === "subtitle" && !this.project.subtitles.items[s.index]) this.selection = null;
    if (s?.kind === "transition") {
      const c = this.project.clips.find((c) => c.id === s.clipId);
      if (!c || !(s.side === "in" ? c.transitionIn : c.transitionOut)) this.selection = null;
    }
    if (!this.selection && this.project.editor?.selection) this.project = { ...this.project, editor: cleanView({ ...this.project.editor, selection: undefined }) };
  }

  private scheduleSave(delay = 400): void {
    if (delay <= 400) this.unsavedEdits = true;
    const wasPending = this.saveState === "pending";
    this.saveState = "pending";
    this.emit("save");
    // A view change must not postpone a pending edit's save.
    if (wasPending && delay > 400) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save(), delay);
  }

  /** Saves run one after the other, each with the base the previous one left. */
  private save(): Promise<void> {
    this.saving = this.saving.then(() => this.doSave());
    return this.saving;
  }

  /** The project as committed: while a `transient` preview shows, the state it started from (what saves and undo know). */
  private get committed(): Project {
    return this.transientBase ?? this.project;
  }

  private async doSave(): Promise<void> {
    if (this.saveState !== "pending") return;
    clearTimeout(this.saveTimer);
    const gen = this.received;
    // Never the transient preview (a drag, a hovered style): only what was committed.
    const body = this.committed;
    const json = stableJson(body);
    const edits = this.unsavedEdits;
    this.unsavedEdits = false;
    this.sent.push(json);
    if (this.sent.length > 20) this.sent.shift();
    this.saveState = "saving";
    this.emit("save");
    try {
      const snap = await api.saveProject(body, this.base);
      if (gen !== this.received) {
        // A newer project arrived over the WebSocket meanwhile: it already counts.
      } else if (content(snap.project) !== content(body)) {
        // The server kept a newer project file (an agent) and took only our editor state.
        this.receive({ ...snap, fonts: this.snapshot.fonts });
      } else {
        this.lastSaved = json;
        this.base = contentKey(snap.project);
        // An event newer than this answer may have arrived first: then what it said of the files stays.
        if (!isOlder(snap, this.snapshot)) {
          const mediaChanged = mediaKey(snap) !== mediaKey(this.snapshot);
          this.snapshot = { ...snap, fonts: this.snapshot.fonts };
          if (mediaChanged) this.emit("media");
        }
      }
      // Another edit may have happened while saving.
      this.saveState = stableJson(this.committed) === json ? "saved" : "pending";
      if (this.saveState === "pending") this.scheduleSave();
    } catch (e) {
      const conflict = (e as SaveConflict).conflict;
      if (conflict) {
        // The project file changed on disk (an agent) while we were editing: theirs
        // wins, ours stays one Ctrl+Z away.
        this.saveState = "saved";
        this.receive(conflict);
        this.onConflict?.();
        this.emit("save");
        return;
      }
      this.saveState = "error";
      this.saveError = (e as Error).message;
      this.unsavedEdits ||= edits;
    }
    this.emit("save");
  }
}
