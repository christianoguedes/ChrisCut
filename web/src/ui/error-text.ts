/**
 * An error for the chat: the sentence a person reads first, and the raw part (a JSON answer, a
 * stack, the other lines) kept apart, shown on demand in the code font.
 */
export function splitError(text: string): { head: string; detail: string } {
  const all = text.trim();
  const nl = all.indexOf("\n");
  const first = nl < 0 ? all : all.slice(0, nl);
  const code = first.search(/[[{]\s*["{]/);
  // The raw part starts inside the first line ("API Error: 500 {…}"): only when words come before it.
  const at = code > 0 && /\p{L}/u.test(first.slice(0, code)) ? code : nl < 0 ? all.length : nl;
  const detail = all.slice(at).trim();
  // Two short sentences are one message, not a head and a log.
  if (detail && at === nl && all.length <= 240 && !/^\s*at .*:\d+|[{}<>]/m.test(detail)) return { head: all, detail: "" };
  return { head: all.slice(0, at).trim().replace(/[:\-–—\s]+$/, ""), detail };
}
