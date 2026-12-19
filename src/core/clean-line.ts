/**
 * `cleanLine`: the one cleaning every free text that ChrisCut learns goes through (the edit
 * digest, its index, the journey runs), when written and when read. No tag can be closed or
 * opened by a stored text, and no text is longer than its limit.
 *
 * Browser-safe: no Node imports. In its own file so the schema can use it without importing
 * the digest's code.
 */

/** Collapses whitespace, removes `<`, `>` and backticks, trims, cuts to `max` characters (with `…` when cut). */
export function cleanLine(s: string, max: number): string {
  const t = String(s ?? "")
    .replace(/[<>`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length <= max) return t;
  return t.slice(0, Math.max(0, max - 1)).trimEnd() + "…";
}
