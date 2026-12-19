// Precision by cosine, from the judgments: what a picture or meaning similarity is worth.
const R = await import("./rank.mts");
const Sc = await import("./score.mts");
const seen = new Map<string, any>();
R.raw.forEach((r: any, qi: number) => {
  if (r.type === "A" || !Sc.judgedQ.has(qi)) return;
  for (const sys of Object.values(R.SYSTEMS) as any[]) for (const h of sys(r).slice(0, 5)) {
    const g = Sc.grades.get(`${qi}|${R.keyOf(h)}`);
    if (g === undefined || h.also) continue;
    const kind = h.source === "visual" ? "picture" : h.match === "meaning" ? "meaning" : null;
    if (!kind || h.similarity === undefined) continue;
    seen.set(`${qi}|${R.keyOf(h)}`, { kind, cos: h.similarity, g, type: r.type, first: false });
  }
  // is it the best of its kind in this query? (what the first row of that kind shows)
});
const bins: Record<string, number[]> = { picture: [0, 0.06, 0.07, 0.075, 0.08, 0.09, 0.1, 0.12, 0.14, 1], meaning: [0, 0.5, 0.545, 0.575, 0.6, 0.625, 0.65, 0.7, 0.75, 1] };
for (const kind of ["picture", "meaning"]) {
  console.log(`\n${kind}: cosine band → judged items, right (2), partly (1), wrong (0), precision (2s / all), gain (mean grade / 2)`);
  const b = bins[kind];
  for (let i = 0; i + 1 < b.length; i++) {
    const xs = [...seen.values()].filter((x) => x.kind === kind && x.cos >= b[i] && x.cos < b[i + 1]);
    if (!xs.length) continue;
    const n2 = xs.filter((x) => x.g === 2).length, n1 = xs.filter((x) => x.g === 1).length;
    console.log(`  ${b[i].toFixed(3)}–${b[i + 1].toFixed(3)}  n=${String(xs.length).padStart(3)}  2:${String(n2).padStart(3)} 1:${String(n1).padStart(3)} 0:${String(xs.length - n1 - n2).padStart(3)}  precision ${(n2 / xs.length).toFixed(2)}  gain ${((2 * n2 + n1) / (2 * xs.length)).toFixed(2)}`);
  }
}
