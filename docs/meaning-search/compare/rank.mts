import { fileURLToPath } from "node:url";
// Stage 2: the orders to compare, the pool to judge, and (with judgments) the scores.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
const repo = process.env.CHRISCUT_REPO ?? fileURLToPath(new URL("../../..", import.meta.url));
const F = await import(`${repo}/src/core/footage-search.ts`);
const raw: any[] = JSON.parse(readFileSync("work/raw.json", "utf8"));
const LIMIT = 12;

export const curve = (pts: number[][], x: number) => {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) return pts[i - 1][1] + ((x - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0])) * (pts[i][1] - pts[i - 1][1]);
  return pts[pts.length - 1][1];
};
const CFG = existsSync("work/curves.json") ? JSON.parse(readFileSync("work/curves.json", "utf8")) : {};
const MEANING_CURVE = CFG.meaning ?? [[0.545, 0.4], [0.575, 0.6], [0.65, 0.75], [0.7, 0.95], [0.78, 0.97]];
const PICTURE_CURVE = CFG.picture ?? [[0.06, 0.05], [0.075, 0.35], [0.09, 0.6], [0.12, 0.9], [0.16, 0.95]];
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const overlap = (a: any, b: any) => a.asset === b.asset && a.start < b.end && b.start < a.end;

/** The word hits with the meaning hits in (section 6.3 of the plan). */
function withMeaning(text: any[], meaning: any[], rank: (m: any) => number): any[] {
  const out = text.map((h) => ({ ...h }));
  for (const m of meaning) {
    const hit = out.filter((h) => h.source === "speech" && !h.match && overlap(h, m));
    if (hit.length) { for (const h of hit) h.score = Math.max(h.score, r3(rank(m))); continue; }
    out.push({ asset: m.asset, start: m.start, end: m.end, peak: m.start, score: r3(rank(m)), source: "speech", text: m.text.slice(0, 240), match: "meaning", similarity: m.cos, ...(m.weak ? { weak: true } : {}) });
  }
  return out;
}
const v1 = (m: any) => (m.weak ? 0.4 : 0.95) * m.lift;
const cal = (m: any) => curve(MEANING_CURVE, m.cos) * m.lift;

function scale(r: any, o: { join: "all" | "words" | "none"; pic?: (v: any) => number; floor?: number }) {
  const pic = o.pic ?? ((v: any) => curve(PICTURE_CURVE, v.similarity) * (0.7 + 0.3 * v.score));
  const rows: any[] = withMeaning(r.lexical, r.meaning, cal).map((h) => ({ ...h, rel: h.score }));
  const nText = rows.length;
  for (const v of r.visual) {
    const rel = pic(v);
    const host = o.join === "none" || v.weak ? null : rows.slice(0, nText).filter((h) => h.asset === v.asset && !h.also && (o.join === "all" || !h.match) && v.peak >= h.start - 1 && v.peak <= h.end + 1).sort((a, b) => b.rel - a.rel)[0];
    if (host) { host.rel = 1 - (1 - host.rel) * (1 - rel); host.also = ["visual"]; host.peak = v.peak; delete host.weak; continue; }
    rows.push({ ...v, source: "visual", rel });
  }
  return rows.map((h, i) => ({ h, i })).sort((a, b) => b.h.rel - a.h.rel || a.i - b.i).map((x) => ({ ...x.h, score: r3(x.h.rel) })).filter((h) => h.rel >= (o.floor ?? 0)).slice(0, LIMIT);
}
function rrf(r: any) {
  const K = 60;
  const rows: any[] = r.lexical.map((h: any, i: number) => ({ ...h, rel: 1 / (K + i + 1) }));
  r.meaning.forEach((m: any, i: number) => {
    const hit = rows.find((h) => h.source === "speech" && overlap(h, m));
    if (hit) hit.rel += 1 / (K + i + 1);
    else rows.push({ asset: m.asset, start: m.start, end: m.end, peak: m.start, source: "speech", text: m.text.slice(0, 240), match: "meaning", similarity: m.cos, rel: 1 / (K + i + 1), ...(m.weak ? { weak: true } : {}) });
  });
  const nText = rows.length;
  r.visual.forEach((v: any, i: number) => {
    const host = rows.slice(0, nText).find((h) => h.asset === v.asset && !h.also && v.peak >= h.start - 1 && v.peak <= h.end + 1);
    if (host) { host.rel += 1 / (K + i + 1); host.also = ["visual"]; host.peak = v.peak; return; }
    rows.push({ ...v, source: "visual", rel: 1 / (K + i + 1) });
  });
  return rows.map((h, i) => ({ h, i })).sort((a, b) => b.h.rel - a.h.rel || a.i - b.i).map((x) => x.h).slice(0, LIMIT);
}
export const SYSTEMS: Record<string, (r: any) => any[]> = {
  "today (words + pictures)": (r) => F.mergeHits(r.visual, r.lexical, LIMIT),
  "plan v1 (meaning added, today's order)": (r) => F.mergeHits(r.visual, withMeaning(r.lexical, r.meaning, v1), LIMIT),
  "scale, no join": (r) => scale(r, { join: "none" }),
  "scale, join with word hits": (r) => scale(r, { join: "words" }),
  "scale, join with any speech hit": (r) => scale(r, { join: "all" }),
  "rank fusion (RRF)": (r) => rrf(r),
};
export const keyOf = (h: any) => `${h.asset}|${h.source}${h.match ? "+m" : ""}${h.also ? "+v" : ""}|${h.start}|${h.end}|${Math.round(h.peak * 2) / 2}`;

const mode = process.argv[2];
if (mode === "pool") {
  const pool: any[] = [];
  raw.forEach((r, qi) => {
    if (r.type === "A") return;
    const items = new Map<string, any>();
    for (const sys of Object.values(SYSTEMS)) for (const h of sys(r).slice(0, 5)) if (!items.has(keyOf(h))) items.set(keyOf(h), { key: keyOf(h), asset: h.asset, start: h.start, end: h.end, peak: h.peak, source: h.source });
    pool.push({ qi, q: r.q, items: [...items.values()].sort((a, b) => a.key.localeCompare(b.key)) });
  });
  writeFileSync("work/pool.json", JSON.stringify(pool, null, 1));
  console.log("queries to judge", pool.length, "items", pool.reduce((n, p) => n + p.items.length, 0), "most in one query", Math.max(...pool.map((p) => p.items.length)));
}
export { raw, scale, rrf, withMeaning, cal, v1, MEANING_CURVE, PICTURE_CURVE };
