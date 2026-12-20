// The judged quality of each ordering, with the text on screen.
import { readFileSync, existsSync } from "node:fs";
const R = await import("./rank2.mts");
const pool: any[] = JSON.parse(readFileSync("work/pool.json", "utf8"));
const grades = new Map<string, number>(Object.entries(JSON.parse(readFileSync("work/old-grades.json", "utf8"))) as [string, number][]);
for (const f of ["out-1", "out-2", "out-3"]) {
  const p = `work/judge/${f}.json`;
  if (!existsSync(p)) { console.log("missing", f); continue; }
  const j = JSON.parse(readFileSync(p, "utf8"));
  for (const pq of pool) { const g = j[String(pq.qi)]; if (g) for (const it of pq.items) if (g[it.letter] !== undefined) grades.set(`${pq.qi}|${it.key}`, Number(g[it.letter])); }
}
const judgedQ = new Set([...grades.keys()].map((k) => Number(k.split("|")[0])));
const sameMoment = (a: any, b: any) => a.asset === b.asset && ((a.peak >= b.start - 1 && a.peak <= b.end + 1) || (b.peak >= a.start - 1 && b.peak <= a.end + 1));
const K = 5;
export function evaluate(sys: (r: any) => any[], pick: (r: any, qi: number) => boolean = () => true) {
  const acc = { n: 0, ndcg: 0, ndcgN: 0, p1: 0, s3: 0, mrr: 0, wrong3: 0, unjudged: 0, dup: 0 };
  R.raw.forEach((r: any, qi: number) => {
    if (r.type === "A" || !judgedQ.has(qi) || !pick(r, qi)) return;
    const rows = sys(r).slice(0, K);
    const judged = [...grades].filter(([k]) => k.startsWith(`${qi}|`)).map(([k, g]) => { const [, asset, start, end, peak] = k.split("|"); return { asset, start: +start, end: +end, peak: +peak, g }; }).sort((a, b) => b.g - a.g);
    const ideal: any[] = [];
    for (const it of judged) if (!ideal.some((x) => sameMoment(x, it))) ideal.push(it);
    const idcg = ideal.slice(0, K).reduce((s, it, i) => s + it.g / Math.log2(i + 2), 0);
    let dcg = 0, first = 0, wrong = 0;
    const seen: any[] = [];
    rows.forEach((h, i) => {
      let g = grades.get(`${qi}|${R.gradeKey(h)}`);
      if (g === undefined) { acc.unjudged++; g = 0; }
      if (seen.some((x) => sameMoment(x, h))) { if (g > 0) acc.dup++; g = 0; }
      seen.push(h);
      dcg += g / Math.log2(i + 2);
      if (g === 2 && !first) first = i + 1;
      if (i < 3 && g === 0) wrong++;
    });
    acc.n++;
    if (idcg > 0) { acc.ndcg += dcg / idcg; acc.ndcgN++; }
    acc.p1 += first === 1 ? 1 : 0;
    acc.s3 += first && first <= 3 ? 1 : 0;
    acc.mrr += first ? 1 / first : 0;
    acc.wrong3 += wrong;
  });
  return acc;
}
const pct = (x: number) => (100 * x).toFixed(0).padStart(3) + "%";
const line = (name: string, a: any) => `${name.padEnd(36)} nDCG@5 ${(a.ndcg / a.ndcgN).toFixed(3)} | first right ${pct(a.p1 / a.n)} | in first 3 ${pct(a.s3 / a.n)} | MRR ${(a.mrr / a.n).toFixed(3)} | wrong in first 3 ${(a.wrong3 / a.n).toFixed(2)} | dup ${a.dup} | unjudged ${a.unjudged}`;
if (process.argv[2] === "score") {
  console.log("graded items", grades.size, "queries", judgedQ.size);
  const groups: [string, (r: any) => boolean][] = [["all", () => true], ["written on screen (T)", (r) => r.type === "T"], ["seen (S, B)", (r) => r.type === "S" || r.type === "B"], ["said in the words (W)", (r) => r.type === "W"], ["said, by meaning (M)", (r) => r.type === "M"]];
  for (const [g, pick] of groups) {
    console.log(`\n== ${g}: ${R.raw.filter((r: any, qi: number) => r.type !== "A" && judgedQ.has(qi) && pick(r)).length} queries`);
    for (const [name, sys] of Object.entries(R.SYSTEMS)) console.log(line(name, evaluate(sys as any, pick)));
  }
  const abs = R.raw.filter((r: any) => r.type === "A");
  console.log(`\n== queries about nothing (${abs.length}): rows shown / not weak, in the first 5; first row's score`);
  for (const [name, sys] of Object.entries(R.SYSTEMS)) {
    let rows = 0, sure = 0, top = 0;
    for (const r of abs) { const l = (sys as any)(r).slice(0, 5); rows += l.length; sure += l.filter((h: any) => !h.weak && (h.score ?? 1) >= 0.3).length; top += l[0]?.score ?? 0; }
    console.log(`${name.padEnd(36)} ${(rows / abs.length).toFixed(2)} / ${(sure / abs.length).toFixed(2)}   ${(top / abs.length).toFixed(2)}`);
  }
}
export { grades, judgedQ };
