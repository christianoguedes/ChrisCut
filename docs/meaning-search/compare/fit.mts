// A small family of fitted scales, chosen by 2-fold cross-validation on the judged queries.
const R = await import("./rank.mts");
const Sc = await import("./score.mts");
const MEAN_FIT = [[0.6, 0.08], [0.625, 0.2], [0.65, 0.55], [0.7, 0.68], [0.75, 0.92], [0.8, 0.97]];
const PIC_FIT = [[0.07, 0.1], [0.1, 0.2], [0.12, 0.35], [0.135, 0.56], [0.15, 0.8], [0.17, 0.9]];
function make(p: { best: number; join: string; jf: string; mScale: number; minJoin: number }) {
  return (r: any) => {
    const rows: any[] = R.withMeaning(r.lexical, r.meaning, (m: any) => p.mScale * R.curve(MEAN_FIT, m.cos)).map((h: any) => ({ ...h, rel: h.score }));
    const n = rows.length;
    r.visual.forEach((v: any, i: number) => {
      let rel = R.curve(PIC_FIT, v.similarity);
      if (i === 0 && !v.weak) rel = Math.max(rel, p.best);
      const host = p.join === "none" ? null : rows.slice(0, n).filter((h) => h.asset === v.asset && !h.also && (p.join === "all" || !h.match) && v.peak >= h.start - 1 && v.peak <= h.end + 1 && Math.min(h.rel, rel) >= p.minJoin).sort((a, b) => b.rel - a.rel)[0];
      if (host) { const a = host.rel, b = rel; host.rel = p.jf === "or" ? 1 - (1 - a) * (1 - b) : Math.max(a, b) + 0.25 * Math.min(a, b); host.rel = Math.min(host.rel, 1); host.also = ["visual"]; host.peak = v.peak; return; }
      rows.push({ ...v, source: "visual", rel });
    });
    return rows.map((h, i) => ({ h, i })).sort((a, b) => b.h.rel - a.h.rel || a.i - b.i).map((x) => ({ ...x.h, score: Math.round(x.h.rel * 1000) / 1000 })).slice(0, 12);
  };
}
const grid: any[] = [];
for (const best of [0, 0.3, 0.45, 0.6, 0.8]) for (const join of ["none", "words", "all"]) for (const jf of ["or", "max"]) for (const mScale of [0.85, 1]) for (const minJoin of [0, 0.2]) {
  if (join === "none" && (jf !== "or" || minJoin)) continue;
  grid.push({ best, join, jf, mScale, minJoin });
}
const nd = (sys: any, fold: number | null) => { const a = Sc.evaluate(sys, (_: any, qi: number) => fold === null || qi % 2 === fold); return a.ndcg / a.ndcgN; };
const scored = grid.map((p) => ({ p, sys: make(p), f0: 0, f1: 0, all: 0 }));
for (const s of scored) { s.f0 = nd(s.sys, 0); s.f1 = nd(s.sys, 1); s.all = nd(s.sys, null); }
// cross-validation: choose on one half, measure on the other
const pick0 = scored.slice().sort((a, b) => b.f0 - a.f0)[0], pick1 = scored.slice().sort((a, b) => b.f1 - a.f1)[0];
console.log("chosen on even queries:", JSON.stringify(pick0.p), "→ odd", pick0.f1.toFixed(3));
console.log("chosen on odd queries:", JSON.stringify(pick1.p), "→ even", pick1.f0.toFixed(3));
for (const [n, s] of Object.entries(R.SYSTEMS)) console.log(`baseline ${n.padEnd(40)} even ${nd(s, 0).toFixed(3)} odd ${nd(s, 1).toFixed(3)} all ${nd(s, null).toFixed(3)}`);
console.log("\nbest 12 on all queries:");
for (const s of scored.sort((a, b) => b.all - a.all).slice(0, 12)) console.log(`  ${s.all.toFixed(3)} (even ${s.f0.toFixed(3)} odd ${s.f1.toFixed(3)})  ${JSON.stringify(s.p)}`);
console.log("\nby join, best of each:");
for (const j of ["none", "words", "all"]) for (const jf of ["or", "max"]) { const s = scored.filter((x) => x.p.join === j && x.p.jf === jf)[0]; if (s) console.log(`  ${j}/${jf}: ${s.all.toFixed(3)} ${JSON.stringify(s.p)}`); }
(globalThis as any).FIT = { make, MEAN_FIT, PIC_FIT };
export { make, MEAN_FIT, PIC_FIT };
