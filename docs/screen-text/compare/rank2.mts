// The orders to compare with the text on screen as a fourth way, the pool to judge, and the scores.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
const repo = "/home/user/ChrisCut";
const F = await import(`${repo}/src/core/footage-search.ts`);
const MS = await import(`${repo}/src/core/meaning-search.ts`);
const ST = await import(`${repo}/src/core/screen-text.ts`);
const assets = ["natal", "v05", "v12", "skate", "duo"];
const old: any[] = JSON.parse(readFileSync("../cmp/work/raw.json", "utf8"));
const neu: any[] = JSON.parse(readFileSync("work/raw-new.json", "utf8"));
export const raw: any[] = [...old, ...neu];
// the text on screen of each file, read by ChrisCut's own reader (scratchpad/ocr/out/ts)
const screens = assets.map((a) => {
  const per = JSON.parse(readFileSync(`../ocr/out/ts/${a}.json`, "utf8"));
  const n = Math.max(...Object.keys(per).map(Number)) + 1;
  const frames = Array.from({ length: n }, (_, i) => per[String(i)]?.lines ?? []);
  return { asset: a, segments: ST.screenSegments({ frames }) };
});
for (const r of raw) r.screen = ST.searchScreen(screens, r.q, { limit: 12 });
const LIMIT = 12;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const meaningHits = (r: any) => r.meaning.map((m: any) => ({ asset: m.asset, start: m.start, end: m.end, similarity: m.cos, lift: m.lift, weak: m.weak, text: m.text }));
const said = (r: any) => MS.withMeaning(r.lexical, meaningHits(r));
const near = (h: any, a: number, b: number, pad = 1) => a <= h.end + pad && b >= h.start - pad;

type Opt = { sRel: (s: any) => number; joinSpeech: boolean; joinPic: boolean; jf?: "or" | "max"; picPeak?: boolean };
function merge(r: any, o: Opt) {
  const join = (a: number, b: number) => (o.jf === "max" ? Math.max(a, b) : 1 - (1 - a) * (1 - b));
  const rows: any[] = said(r).map((h: any) => ({ ...h, rel: h.score }));
  const nSaid = rows.length;
  const took = new Set<any>();
  for (const s of r.screen) {
    const rel = o.sRel(s);
    const host = o.joinSpeech ? rows.slice(0, nSaid).filter((h) => !took.has(h) && h.asset === s.asset && near(h, s.start, s.end)).sort((a, b) => b.rel - a.rel)[0] : null;
    if (host) { took.add(host); host.rel = join(host.rel, rel); host.also = [...(host.also ?? []), "screen"]; continue; }
    rows.push({ ...s, rel });
  }
  for (const v of r.visual) {
    const pr = F.pictureRelevance(v.similarity);
    const sure = v.similarity >= F.WEAK_SIMILARITY;
    const host = sure ? rows.filter((h) => h.asset === v.asset && !h.pic && (h.source === "speech" ? v.peak >= h.start - 1 && v.peak <= h.end + 1 : o.joinPic && h.source === "screen" && v.peak >= h.start && v.peak < h.end)).sort((a, b) => b.rel - a.rel)[0] : null;
    if (host) { host.pic = true; host.rel = join(host.rel, pr); host.also = [...(host.also ?? []), "visual"]; if (host.source === "speech" || o.picPeak) host.peak = v.peak; continue; }
    rows.push({ ...v, source: "visual", rel: pr });
  }
  return rows.map((h, i) => ({ h, i })).sort((a, b) => b.h.rel - a.h.rel || (a.h.source === "visual" ? 1 : 0) - (b.h.source === "visual" ? 1 : 0) || a.i - b.i).map((x) => ({ ...x.h, score: r3(x.h.rel), weak: x.h.rel < F.RELEVANCE_WEAK })).slice(0, LIMIT);
}
function rrf(r: any) {
  const K = 60;
  const ways = [said(r), r.screen, r.visual.filter((v: any) => v.similarity >= F.WEAK_SIMILARITY)];
  const rows: any[] = [];
  for (const list of ways) list.forEach((h: any, i: number) => {
    const same = rows.find((x) => x.asset === h.asset && near(x, h.peak, h.peak));
    if (same) { same.rel += 1 / (K + i + 1); same.also = [...(same.also ?? []), h.source ?? "visual"]; return; }
    rows.push({ ...h, source: h.source ?? "visual", rel: 1 / (K + i + 1) });
  });
  return rows.map((h, i) => ({ h, i })).sort((a, b) => b.h.rel - a.h.rel || a.i - b.i).map((x) => x.h).slice(0, LIMIT);
}
const conf = (s: any) => 0.7 + 0.3 * Math.min(1, Math.max(0, (s.read - 0.5) / 0.4));
const size = (s: any) => 0.7 + 0.3 * Math.min(1, s.size / 0.05);
export const SYSTEMS: Record<string, (r: any) => any[]> = {
  "today (no screen text)": (r) => F.mergeHits(r.visual, said(r), LIMIT),
  "screen rows, word scale, no join": (r) => merge(r, { sRel: (s) => s.score, joinSpeech: false, joinPic: false }),
  "screen, word scale, joins": (r) => merge(r, { sRel: (s) => s.score, joinSpeech: true, joinPic: true }),
  "screen x0.85, joins": (r) => merge(r, { sRel: (s) => 0.85 * s.score, joinSpeech: true, joinPic: true }),
  "screen x read confidence, joins": (r) => merge(r, { sRel: (s) => s.score * conf(s), joinSpeech: true, joinPic: true }),
  "screen x text size, joins": (r) => merge(r, { sRel: (s) => s.score * size(s), joinSpeech: true, joinPic: true }),
  "screen, partial x0.8, joins": (r) => merge(r, { sRel: (s) => (s.score >= 1 ? 1 : 0.8 * s.score), joinSpeech: true, joinPic: true }),
  "screen, word scale, joins by max": (r) => merge(r, { sRel: (s) => s.score, joinSpeech: true, joinPic: true, jf: "max" }),
  "partial x0.8, join speech only": (r) => merge(r, { sRel: (s) => (s.score >= 1 ? 1 : 0.8 * s.score), joinSpeech: true, joinPic: false }),
  "partial x0.8, joins, picture's frame": (r) => merge(r, { sRel: (s) => (s.score >= 1 ? 1 : 0.8 * s.score), joinSpeech: true, joinPic: true, picPeak: true }),
  "ChrisCut's mergeHits (implemented)": (r) => F.mergeHits(r.visual, [...said(r), ...r.screen], LIMIT),
  "rank fusion (RRF)": (r) => rrf(r),
};
export const gradeKey = (h: any) => `${h.asset}|${r3(h.start)}|${r3(h.end)}|${Math.round(h.peak * 2) / 2}`;
export { merge, said, conf, size };

if (process.argv[2] === "pool") {
  // old grades: by query and grade key
  const oldPool: any[] = JSON.parse(readFileSync("../cmp/work/pool.json", "utf8"));
  const known = new Map<string, number>();
  for (const f of ["out-1", "out-2", "out-3"]) {
    const j = JSON.parse(readFileSync(`../cmp/work/judge/${f}.json`, "utf8"));
    for (const p of oldPool) { const g = j[String(p.qi)]; if (g) for (const it of p.items) if (g[it.letter] !== undefined) known.set(`${p.qi}|${gradeKey(it)}`, Number(g[it.letter])); }
  }
  writeFileSync("work/old-grades.json", JSON.stringify(Object.fromEntries(known)));
  const pool: any[] = [];
  raw.forEach((r, qi) => {
    if (r.type === "A") return;
    const items = new Map<string, any>();
    for (const sys of Object.values(SYSTEMS)) for (const h of sys(r).slice(0, 5)) {
      const k = gradeKey(h);
      if (known.has(`${qi}|${k}`) || items.has(k)) continue;
      items.set(k, { key: k, asset: h.asset, start: h.start, end: h.end, peak: h.peak });
    }
    if (items.size) pool.push({ qi, q: r.q, items: [...items.values()].sort((a, b) => a.key.localeCompare(b.key)) });
  });
  writeFileSync("work/pool.json", JSON.stringify(pool, null, 1));
  console.log("queries to judge", pool.length, "items", pool.reduce((n, p) => n + p.items.length, 0), "most", Math.max(...pool.map((p) => p.items.length)));
}
if (process.argv[2] === "show") {
  for (const [i, r] of raw.entries()) if (i >= 94) console.log(r.type, r.q, "→", r.screen.slice(0, 3).map((s: any) => `${s.asset}@${s.peak} ${s.score} "${s.text.slice(0, 50)}"`).join(" ; "));
}
