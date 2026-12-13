/**
 * Comparing projects: a JSON with sorted keys, and a short key of a project's
 * content (everything but the `editor` state). The UI sends the key of the
 * version it edited from with each save, so the server can tell when
 * the project file was changed by someone else in the meantime.
 *
 * Browser-safe: no Node imports.
 */

/** JSON with sorted keys: key order must not make two equal values look different. */
export function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : val,
  );
}

/** The project's content without the editor state, as stable JSON. */
export function contentJson(p: object): string {
  return stableJson({ ...p, editor: undefined });
}

/** 53-bit hash (cyrb53) of the content, as hex. */
export function contentKey(p: object): string {
  return hashString(contentJson(p));
}

/** Keys already known, per project object. Projects are never changed in place, so a key stays true for its object. */
const known = new WeakMap<object, string>();

/**
 * `contentKey(p)`, worked out at most once per object. Only for values that
 * are never mutated in place (the editor's and the server's project: every
 * edit makes a new object). `onCompute` runs when the key had to be computed
 * (one sorted serialization of the whole project), so callers can count it.
 */
export function contentKeyOf(p: object, onCompute?: () => void): string {
  let k = known.get(p);
  if (k === undefined) {
    onCompute?.();
    k = contentKey(p);
    known.set(p, k);
  }
  return k;
}

/** Records the content key of `p` when someone else already worked it out (the server sends it with the project). */
export function rememberContentKey(p: object, key: string): void {
  known.set(p, key);
}

/** `p` with another editor state. The content is the same, so a key known for `p` is known for the result. */
export function withEditor<P extends { editor?: unknown }>(p: P, editor: P["editor"]): P {
  const out = { ...p, editor };
  const k = known.get(p);
  if (k !== undefined) known.set(out, k);
  return out;
}

/** 53-bit hash (cyrb53) of a string, as hex (e.g. a clip's animation values in the render cache). */
export function hashString(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}
