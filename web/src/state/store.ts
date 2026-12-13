/**
 * EditorStore: the project being edited, the selection, undo/redo and saving.
 *
 * - `apply(next)`      a finished edit: validated, added to history, saved.
 * - `transient(next)`  live feedback while dragging (no history, no save);
 *                      `commit()` turns it into one history step, `cancel()` reverts.
 * - `pushExternal(step)` an edit outside the project file (a sequence's HTML) as
 *                      a step of the same history; undo/redo replay it (async).
 * - `project.editor` (playhead, marks, selection, zoom…) is saved too, so an
 *   agent reading the project file sees what the person sees, and an agent
 *   writing it moves the editor. It is not part of undo: `setView` changes it
 *   without a history step, and a change that only touches it emits "view".
 *
 * CONTRACT, unchanged parts keep their identity. Projects are never changed
 * in place, and every project that enters the store (an edit, a step of a
 * drag, undo/redo, a project from the server) goes through `share`
 * (core/share.ts) against the one it replaces. So after any change, for every
 * listener: `project.clips[i]`, `project.subtitles` (and its `items[i]` and
 * `style`), `project.assets`, `project.tracks`, `project.format` are `===`
 * the objects the previous project had exactly when their content did not
 * change (elements with an `id` are followed by id, so a clip keeps its
 * object when clips before it come or go). Views may compare with `===` to
 * redraw only what changed; a new `project` object alone means nothing (a
 * view change makes one). The undo history shares memory the same way.
 *
 * Saving (debounced; nothing here serializes the project to compare it):
 * - Content is compared by identity, which the contract makes exact, and by
 *   the content key the server works out and sends with every project.
 * - A change of the editor state alone is sent as that state alone
 *   (PUT /api/editor) once the view has been still for a moment: the project
 *   is not serialized, sent or validated. Anything else is one PUT
 *   /api/project. A pending edit is never postponed by a view change, and a
 *   save sends only committed work (never a drag in progress).
 * - The server answers a save in the request and does not echo it to this
 *   window. Projects that do arrive (another window, an agent or the chat
 *   edited the project file) are compared with ours: equal, or an earlier
 *   save of ours, they are ignored; different, they replace ours and can be
 *   undone like any other step.
 */
import type { EditorSelection, EditorState, Project } from "../../../src/schema/project.js";
import { syncLinked } from "../../../src/core/edit.js";
import type { MediaState, ProjectSnapshot } from "../../../src/server/types.js";
import { api, type SaveConflict } from "../api.js";
import { contentKeyOf, rememberContentKey, stableJson, withEditor } from "../../../src/core/content-key.js";
import { parseEdit, sameExcept, share } from "../../../src/core/share.js";
import { perfCount } from "../perf.js";

export { stableJson };

export type Selection = EditorSelection | null;

export type SaveState = "saved" | "pending" | "saving" | "error";

type Reason = "project" | "transient" | "selection" | "save" | "media" | "view" | "history";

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

/** Delay of a save after an edit, and after a change of the view alone (ms). */
const EDIT_DELAY = 400;
const VIEW_DELAY = 800;

/** What of a snapshot, besides the project, the views draw. */
function mediaKey(s: MediaState): string {
  return stableJson([s.media, s.missing, s.mediaErrors, s.error, s.timeline?.warnings, s.voice, s.speech, s.speechPending, s.cutout, s.captionAnimation]);
}

/** An editor state as text: equal states give equal text. */
const editorKey = (e: EditorState | null | undefined): string => stableJson(e ?? null);

/**
 * Same content (everything but the editor state), by identity of the parts.
 * Exact for two projects of the store when one was shared with the other
 * (see the contract above); otherwise a false "different" is possible and
 * only costs a whole save where the view alone would have done.
 */
const sameContent = (a: Project, b: Project): boolean => sameExcept(a, b, "editor");

/** The content key of a project: known from the server, or computed once per object (and counted). */
const keyOf = (p: Project): string => contentKeyOf(p, () => perfCount("store.stringify"));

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
  /** The last version the server has, as far as we know (content and editor state). */
  private known!: Project;
  /** Content key of `known`: sent with each save as the version it started from. */
  private base = "";
  private saving: Promise<void> = Promise.resolve();
  /** Counts projects adopted from the server (external edits). */
  private received = 0;
  /** Keys of the recent whole saves the server took: one may come back in a later snapshot, after newer local edits. */
  private sent: string[] = [];
  /** The project being saved right now. */
  private inFlight: Project | null = null;
  /** mediaKey of `snapshot`. */
  private mediaNow = "";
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
    if (editorKey(next) === editorKey(this.project.editor)) return;
    this.project = withEditor(this.project, next);
    if (this.transientBase) this.transientBase = withEditor(this.transientBase, next);
    this.scheduleSave(VIEW_DELAY);
  }

  get dragging(): boolean {
    return this.transientBase !== null;
  }

  /** The project without the drag in progress, if any: what a save writes. */
  private get committed(): Project {
    return this.transientBase ?? this.project;
  }

  /** A project with its editor state as one key (content key + editor state). */
  private fullKey(p: Project): string {
    return `${keyOf(p)}\n${editorKey(p.editor)}`;
  }

  /** Keeps what the server knows besides the project. True when what the views draw of it changed. */
  private setState(s: MediaState, project: Project): boolean {
    const key = mediaKey(s);
    const changed = !!this.snapshot && key !== this.mediaNow;
    this.mediaNow = key;
    this.snapshot = { ...s, project, fonts: s.fonts ?? this.snapshot?.fonts };
    return changed;
  }

  /** The files or the work on them changed on the server (a preview copy finished, voice, cutout, speech…): nothing about the project. */
  receiveMedia(s: MediaState): void {
    if (!this.snapshot) return;
    if (this.setState(s, this.snapshot.project)) this.emit("media");
  }

  /**
   * Another window saved its editor state (playhead, selection, zoom…) for the
   * project with content key `key`: handled as the whole project with that
   * state would be. If it is about a version we do not have, we read it.
   */
  receiveEditor(editor: EditorState | null, key: string): void {
    if (!this.snapshot) return;
    if (key === this.base) this.receive({ ...this.snapshot, project: withEditor(this.known, editor ?? undefined), key });
    else void api.project().then((s) => this.receive(s), () => {});
  }

  /** A snapshot arrived from the server (first load, another window's save, or an external edit). */
  receive(s: ProjectSnapshot & { fonts?: string[] }): void {
    const first = !this.snapshot;
    if (s.key) rememberContentKey(s.project, s.key);
    const key = keyOf(s.project);
    if (first) {
      this.setState(s, s.project);
      this.project = s.project;
      this.known = s.project;
      this.base = key;
      this.selection = s.project.editor?.selection ?? null;
      this.fixSelection();
      this.emit("project");
      this.emit("view");
      return;
    }
    // Ours again where nothing changed: the comparison is the sharing itself, and `incoming` is the project we have when they are equal.
    const incoming = share(this.project, s.project);
    rememberContentKey(incoming, key);
    const mediaChanged = this.setState(s, incoming);
    const full = this.fullKey(incoming);
    if (incoming === this.project || full === this.fullKey(this.known) || this.sent.includes(full) || (this.inFlight && full === this.fullKey(this.inFlight)) || this.dragging) {
      // What we have, a save of ours coming back, or a drag in progress: keep local state.
      // Re-render only if the media changed: a re-render would cancel a drag.
      if (mediaChanged) this.emit("media");
      return;
    }
    // Editor fields: follow only those the other program changed since the
    // last version we know of. An agent that writes back the playhead it read
    // must not move the playhead the person has moved since.
    const known: EditorState = this.known.editor ?? {};
    const theirs: EditorState = incoming.editor ?? {};
    const merged: Record<string, unknown> = { ...this.view };
    for (const k of new Set([...Object.keys(known), ...Object.keys(theirs)]) as Set<keyof EditorState>)
      if (stableJson(known[k] ?? null) !== stableJson(theirs[k] ?? null)) merged[k] = theirs[k];
    const editor = cleanView(merged as EditorState);
    // Content: compared with the last version we know the server had, so a
    // project that only carries editor fields does not drop a pending local edit.
    const contentChanged = key !== this.base && !sameContent(incoming, this.project);
    this.known = incoming;
    this.base = key;
    this.received++;
    const viewChanged = editorKey(editor) !== editorKey(this.project.editor);
    if (contentChanged) {
      this.past.push(this.project);
      if (this.past.length > HISTORY_LIMIT) this.past.shift();
      this.future = [];
    }
    this.project = withEditor(contentChanged ? incoming : this.project, editor);
    if (viewChanged) this.selection = editor?.selection ?? null;
    // Our view differs from the file's: save it (no-op if they are the same).
    if (editorKey(editor) !== stableJson(theirs)) this.scheduleSave(VIEW_DELAY);
    this.fixSelection();
    if (contentChanged) this.emit("project");
    else if (mediaChanged) this.emit("media");
    if (viewChanged) this.emit("view");
  }

  /** Commits a finished edit. Returns false (and keeps the old project) if it is invalid. */
  apply(next: Project): boolean {
    return this.applyFrom(this.transientBase ?? this.project, next, this.project);
  }

  /**
   * `base`: the version the edit started from (it becomes the undo step).
   * `seen`: the project the listeners have (the last step of a drag).
   */
  private applyFrom(base: Project, next: Project, seen: Project): boolean {
    // Captions linked to a clip follow it (move, trim, split, delete).
    next = syncLinked(base, next);
    const valid = this.validate(base, next);
    if (!valid) return false;
    this.past.push(base);
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
    this.transientBase = null;
    // `valid` shares its unchanged parts with the undo step; what the drag's last step already showed keeps those objects too.
    this.project = seen === base ? valid : share(base, share(seen, valid));
    this.fixSelection();
    this.scheduleSave();
    this.emit("project");
    return true;
  }

  /** Live update while dragging. */
  transient(next: Project): void {
    if (!this.transientBase) this.transientBase = this.project;
    const base = this.transientBase;
    // Shared with the previous step (what the views compare with) and with the
    // base: whatever is back to how the drag found it is the base's own object
    // again, so commit() and cancel() need no comparison of contents.
    this.project = share(base, share(this.project, syncLinked(base, next)));
    this.emit("transient");
  }

  commit(): void {
    const base = this.transientBase;
    if (!base) return;
    const current = this.project;
    this.transientBase = null;
    // Nothing changed (see transient()): no undo step, nothing to save.
    if (sameContent(base, current)) {
      this.emit("project");
      return;
    }
    this.project = base;
    if (!this.applyFrom(base, current, current)) this.emit("project");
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
    // History entries already share their unchanged parts with their neighbours; `share` keeps the contract whatever the entry.
    this.project = withEditor(share(this.project, entry), this.project.editor);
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

  /**
   * Validates an edit of `base` (a valid project: every committed project of
   * the store is one). Only what the edit changed is validated (parseEdit);
   * the server validates the whole project again when it is saved.
   */
  private validate(base: Project, p: Project): Project | null {
    try {
      return parseEdit(base, p);
    } catch (e) {
      this.setSaveState("error", (e as Error).message);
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
    if (!this.selection && this.project.editor?.selection) this.project = withEditor(this.project, cleanView({ ...this.project.editor, selection: undefined }));
  }

  /** "save" is emitted only when what the header shows changes. */
  private setSaveState(state: SaveState, error = ""): void {
    // An error is always told: the same one again is a new failure the person must see.
    if (state === this.saveState && state !== "error") return;
    this.saveState = state;
    if (state === "error") this.saveError = error;
    this.emit("save");
  }

  private scheduleSave(delay = EDIT_DELAY): void {
    const edit = delay <= EDIT_DELAY;
    if (edit) this.unsavedEdits = true;
    const wasPending = this.saveState === "pending";
    this.setSaveState("pending");
    // A view change must not postpone a pending edit's save. A pending save
    // of the view alone waits for the view to be still (one save when a
    // scrub ends, not one every VIEW_DELAY while it lasts).
    if (wasPending && !edit && this.unsavedEdits) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save(), delay);
  }

  /** Saves run one after the other, each with the base the previous one left. */
  private save(): Promise<void> {
    this.saving = this.saving.then(() => this.doSave());
    return this.saving;
  }

  /** The server has everything committed here (content and editor state), as far as we know. */
  private get upToDate(): boolean {
    return sameContent(this.committed, this.known) && editorKey(this.committed.editor) === editorKey(this.known.editor);
  }

  private async doSave(): Promise<void> {
    if (this.saveState !== "pending") return;
    clearTimeout(this.saveTimer);
    const edits = this.unsavedEdits;
    this.unsavedEdits = false;
    if (this.upToDate) {
      // Changed and changed back, or already there (the server sent it): nothing to send.
      this.setSaveState("saved");
      return;
    }
    const gen = this.received;
    const body = this.committed;
    // Same content as the server has: only the editor state travels.
    const viewOnly = sameContent(body, this.known);
    if (viewOnly) rememberContentKey(body, this.base);
    this.inFlight = body;
    this.setSaveState("saving");
    try {
      if (viewOnly) await this.saveView(body, gen);
      else await this.saveWhole(body, gen);
      this.inFlight = null;
      // Another change may have happened while saving.
      if (this.upToDate) this.setSaveState("saved");
      else this.scheduleSave(sameContent(this.committed, this.known) ? VIEW_DELAY : EDIT_DELAY);
    } catch (e) {
      this.inFlight = null;
      const conflict = (e as SaveConflict).conflict;
      if (conflict) {
        // The project file changed on disk (an agent) while we were editing: theirs
        // wins, ours stays one Ctrl+Z away.
        this.setSaveState("saved");
        this.receive(conflict);
        this.onConflict?.();
        return;
      }
      this.unsavedEdits ||= edits;
      this.setSaveState("error", (e as Error).message);
    }
  }

  /** PUT of the whole project: the one place that serializes it. */
  private async saveWhole(body: Project, gen: number): Promise<void> {
    perfCount("save.full");
    perfCount("store.stringify");
    const base = this.base;
    const r = await api.saveProject(body, base);
    // Something arrived over the WebSocket meanwhile.
    const overtaken = gen !== this.received;
    if ("project" in r) {
      if (r.key) rememberContentKey(r.project, r.key);
      // The server kept a newer project file (an agent) and took only our editor state.
      if (!sameContent(share(body, r.project), body)) {
        // What arrived meanwhile already counts.
        if (!overtaken) this.receive({ ...r, fonts: r.fonts ?? this.snapshot.fonts });
        return;
      }
    }
    // Stored as sent: the server's key of it is the key of what we sent.
    const key = r.key ?? keyOf("project" in r ? r.project : body);
    rememberContentKey(body, key);
    this.sent.push(this.fullKey(body));
    if (this.sent.length > 20) this.sent.shift();
    if (overtaken) {
      // The server took this save with `base`, and it handles one save at a
      // time: whatever arrived for that same version (another window's
      // playhead) was there before ours, which replaced it whole. Without
      // this the next save would go out with the old base and be refused as
      // a conflict that never was. A different version that arrived is newer
      // than our save (ours would have been refused otherwise): it stays.
      if (this.base === base) {
        this.known = body;
        this.base = key;
      }
      return;
    }
    this.known = body;
    this.base = key;
    if (this.setState(r, body)) this.emit("media");
  }

  /** PUT of the editor state alone (the content is what the server has). */
  private async saveView(body: Project, gen: number): Promise<void> {
    perfCount("save.view");
    const r = await api.saveEditor(body.editor ?? null, this.base);
    // A newer project arrived over the WebSocket meanwhile: it already counts.
    if (gen !== this.received) return;
    if (r.snapshot) {
      // The server has a newer project file (an agent): it kept that and took our
      // editor state, which is therefore known to it even if the project is not
      // adopted right now (a drag in progress: the next save of content meets it).
      this.known = withEditor(this.known, body.editor);
      return this.receive({ ...r.snapshot, fonts: r.snapshot.fonts ?? this.snapshot.fonts });
    }
    this.known = body;
  }
}
