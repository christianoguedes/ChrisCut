const Sc = await import("./score.mts");
const { make } = await import("./fit.mts");
// The chosen ordering (section 14 of docs/PLAN-MEANING-SEARCH.md): measured curves, meaning × lift, MEANING_MIN 0.6, a picture joined with any speech hit.
const noLift = make({ best: 0, join: "all", jf: "or", mScale: 1, minJoin: 0 });
const R = await import("./rank.mts");
const { MEAN_FIT, PIC_FIT } = await import("./fit.mts");
const g = (r: any) => {
  const rows: any[] = R.withMeaning(r.lexical, r.meaning.filter((m: any) => m.cos >= 0.6), (m: any) => R.curve(MEAN_FIT, m.cos) * m.lift).map((h: any) => ({ ...h, rel: h.score }));
  const n = rows.length;
  for (const v of r.visual) { const rel = R.curve(PIC_FIT, v.similarity); const host = v.weak ? null : rows.slice(0, n).filter((h) => h.asset === v.asset && !h.also && v.peak >= h.start - 1 && v.peak <= h.end + 1).sort((a, b) => b.rel - a.rel)[0]; if (host) { host.rel = 1 - (1 - host.rel) * (1 - rel); host.also = ["visual"]; host.peak = v.peak; continue; } rows.push({ ...v, source: "visual", rel }); }
  return rows.map((h, i) => ({ h, i })).sort((a, b) => b.h.rel - a.h.rel || a.i - b.i).map((x) => ({ ...x.h, score: Math.round(x.h.rel * 1000) / 1000 })).slice(0, 12);
};
for (const [n, s] of [["no lift", noLift], ["× lift (chosen)", g]] as any) { const a = Sc.evaluate(s), m = Sc.evaluate(s, (r: any) => r.type === "M"); console.log(n, (a.ndcg / a.ndcgN).toFixed(3), (m.ndcg / m.ndcgN).toFixed(3)); }
const types: [string, (r: any) => boolean][] = [["all", () => true], ["seen", (r) => r.type === "S" || r.type === "B"], ["words", (r) => r.type === "W"], ["meaning", (r) => r.type === "M"]];
console.log("CHOSEN " + types.map(([t, p]) => { const a = Sc.evaluate(g, p); return `${t}: ${(a.ndcg / a.ndcgN).toFixed(3)} first ${(100 * a.p1 / a.n).toFixed(0)}% top3 ${(100 * a.s3 / a.n).toFixed(0)}% wrong3 ${(a.wrong3 / a.n).toFixed(2)}`; }).join(" | ") + " unjudged " + Sc.evaluate(g).unjudged);
const abs = R.raw.filter((r: any) => r.type === "A"), pres = R.raw.filter((r: any) => r.type !== "A");
for (const t of [0.25, 0.3, 0.35]) console.log(`CHOSEN weak<${t}: absent with a not-weak row ${abs.filter((r: any) => g(r).slice(0, 5).some((h: any) => h.score >= t)).length}/16, real queries whose first row is weak ${pres.filter((r: any) => (g(r)[0]?.score ?? 0) < t).length}/78`);
const rows: any[] = [];
R.raw.forEach((r: any, qi: number) => g(r).slice(0, 5).forEach((h: any) => rows.push({ rel: h.score, g: r.type === "A" ? 0 : Sc.grades.get(`${qi}|${R.keyOf(h)}`) ?? 0 })));
for (const [lo, hi] of [[0, 0.3], [0.3, 0.5], [0.5, 0.7], [0.7, 1.01]]) { const xs = rows.filter((x) => x.rel >= lo && x.rel < hi); console.log(`CHOSEN rel ${lo}-${hi}: n=${xs.length} right ${(xs.filter((x) => x.g === 2).length / xs.length).toFixed(2)} right-or-partly ${(xs.filter((x) => x.g > 0).length / xs.length).toFixed(2)}`); }
