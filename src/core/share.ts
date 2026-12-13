/**
 * Structural sharing between two versions of a JSON-like value (a project).
 *
 * `share(prev, next)` returns a value equal to `next` in which every subtree
 * that did not change is the very object `prev` had. Code that keeps the
 * previous version can then tell what an edit touched with `===`, without
 * comparing contents, and the versions kept for undo share their memory.
 *
 * `parseEdit(valid, next)` builds on that to validate an edit of a valid
 * project by validating only what the edit changed.
 *
 * Browser-safe: no Node imports.
 */
import { parseProject, type Project } from "../schema/project.js";

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null;

/** The `id` of an array element that has one (clips, assets, tracks, captions made from a transcript). */
const idOf = (v: unknown): string | undefined => (isObject(v) && typeof v.id === "string" ? v.id : undefined);

/**
 * `next`, reusing by reference every subtree equal to the one `prev` has in
 * the same place. Neither argument is changed: a container is copied only
 * when one of its children is replaced by `prev`'s.
 *
 * - The result is `prev` itself when the two are equal, and `next` itself
 *   when nothing of `prev` could be reused.
 * - Equal means equal as JSON: key order does not matter and a key holding
 *   `undefined` counts as missing.
 * - Array elements are matched by position; elements with a string `id` are
 *   matched by that id when the position holds another one, so a clip keeps
 *   its identity when clips before it are added or removed.
 * - Every node of `next` is compared with at most one node of `prev`: the
 *   cost is linear in the size of the part of `next` that is not already the
 *   same object as in `prev` (shared subtrees are skipped in one comparison).
 *
 * Only for plain JSON-like data (objects, arrays, strings, numbers, booleans,
 * null) that is never mutated in place afterwards.
 */
export function share<T>(prev: unknown, next: T): T {
  if (prev === next || !isObject(prev) || !isObject(next)) return next;
  const nextIsArray = Array.isArray(next);
  if (nextIsArray !== Array.isArray(prev)) return next;
  return (nextIsArray ? shareArray(prev as unknown as unknown[], next as unknown[]) : shareObject(prev, next)) as T;
}

function shareObject(prev: Json, next: Json): Json {
  let equal = true;
  let out: Json | null = null;
  let defined = 0;
  for (const k of Object.keys(next)) {
    const n = next[k];
    if (n === undefined) continue;
    defined++;
    const p = prev[k];
    const s = share(p, n);
    if (s !== p) equal = false;
    if (s !== n) (out ??= { ...next })[k] = s;
  }
  if (equal) {
    // Every value of `next` is `prev`'s: equal unless `prev` holds something more.
    let before = 0;
    for (const k of Object.keys(prev)) if (prev[k] !== undefined) before++;
    if (before === defined) return prev;
  }
  return out ?? next;
}

function shareArray(prev: unknown[], next: unknown[]): unknown[] {
  let equal = prev.length === next.length;
  let out: unknown[] | null = null;
  let byId: Map<string, unknown> | undefined;
  for (let i = 0; i < next.length; i++) {
    const n = next[i];
    let p = prev[i];
    const id = idOf(n);
    if (id !== undefined && idOf(p) !== id) {
      // Another element sits here now (one was added, removed or moved): find this one's old self.
      if (!byId) {
        byId = new Map();
        for (const e of prev) {
          const eid = idOf(e);
          if (eid !== undefined) byId.set(eid, e);
        }
      }
      p = byId.get(id);
    }
    const s = share(p, n);
    if (s !== prev[i]) equal = false;
    if (s !== n) (out ??= next.slice())[i] = s;
  }
  return equal ? prev : (out ?? next);
}

/**
 * True when two versions of an object hold the same values under every key
 * but `except`, compared with `===`. For versions related by `share` (or made
 * from one another by copying), that is the same as comparing their contents.
 */
export function sameExcept(a: object, b: object, except: string): boolean {
  if (a === b) return true;
  const x = a as Json;
  const y = b as Json;
  for (const k of Object.keys(x)) if (k !== except && x[k] !== y[k]) return false;
  for (const k of Object.keys(y)) if (k !== except && x[k] !== y[k]) return false;
  return true;
}

/** The elements of `after` that are not objects of `before`, and how to put their validated versions back in place. */
function changedOf<T extends object>(before: T[], after: T[]): { changed: T[]; merge: (parsed: T[]) => T[] } {
  if (before === after) return { changed: [], merge: () => after };
  const had = new Set<T>(before);
  const changed = after.filter((x) => !had.has(x));
  return {
    changed,
    merge: (parsed) => {
      let j = 0;
      return after.map((x) => (had.has(x) ? x : parsed[j++]));
    },
  };
}

/**
 * `parseProject(next)` for an edit of `valid`, a project that already went
 * through it: same result, same errors, but only what the edit changed is
 * validated, so the cost follows the size of the edit and not of the project
 * (a whole parse of an hour-long project is felt on every drop).
 *
 * Why this is the same as validating everything (`ProjectSchema`):
 * - every clip and every caption is validated on its own, so one that is
 *   still the object `valid` has (after `share`) needs no second look, and
 *   validating a valid value again returns it unchanged (the schema only
 *   fills defaults);
 * - a clip is also checked against the assets and the tracks: when either of
 *   those changed, the whole project is validated;
 * - the only rule between two clips is that ids are unique: checked here over
 *   all of them; no rule relates two captions, or a caption and a clip;
 * - everything else (format, render settings, caption style, the editor
 *   state…) is small and validated every time.
 * The changed clips and captions go through the real schema, inside a project
 * that has only them. If that fails, or an id repeats, the whole project is
 * validated instead: errors come from there, with the real positions.
 * A NEW RULE BETWEEN ELEMENTS in `ProjectSchema` (two clips, a clip and a
 * caption…) must be mirrored here; test/share.test.ts compares both ways of
 * validating over many valid and invalid edits and fails when they disagree.
 *
 * The result shares every unchanged part with `valid`.
 */
export function parseEdit(valid: Project, next: Project): Project {
  const edit = share(valid, next);
  if (edit === valid) return valid;
  if (edit.assets !== valid.assets || edit.tracks !== valid.tracks) return share(valid, parseProject(next));
  const clips = changedOf(valid.clips, edit.clips);
  const items = changedOf(valid.subtitles.items, edit.subtitles.items);
  let part: Project;
  try {
    part = parseProject({ ...edit, clips: clips.changed, subtitles: { ...edit.subtitles, items: items.changed } });
  } catch {
    return share(valid, parseProject(next));
  }
  // Also when no clip is new: the same clip may be there twice.
  if (edit.clips !== valid.clips && new Set(edit.clips.map((c) => c.id)).size !== edit.clips.length) return share(valid, parseProject(next));
  return share(valid, { ...part, clips: clips.merge(part.clips), subtitles: { ...part.subtitles, items: items.merge(part.subtitles.items) } });
}
