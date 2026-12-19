// Stage 3: the judged quality of each ordering.
import { readFileSync, existsSync, writeFileSync } from "node:fs";
const R = await import("./rank.mts");
const pool: any[] = JSON.parse(readFileSync("work/pool.json", "utf8"));
const grades = new Map<string, number>(); // `${qi}|${key}` → 0..2
const judgedQ = new Set<number>();
for (const f of ["out-1", "out-2", "out-3"]) {
  const p = `work/judge/${f}.json`;
  if (!existsSync(p)) continue;
  const j = JSON.parse(readFileSync(p, "utf8"));
  for (const k of Object.keys(j)) judgedQ.add(Number(k));
  for (const pq of pool) {
    const g = j[String(pq.qi)];
    if (!g) continue;
    for (const it of pq.items) if (g[it.letter] !== undefined) grades.set(`${pq.qi}|${it.key}`, Number(g[it.letter]));
  }
}
const sameMoment = (a: any, b: any) => a.asset === b.asset && ((a.peak >= b.start - 1 && a.peak <= b.end + 1) || (b.peak >= a.start - 1 && b.peak <= a.end + 1));
const K = 5;
const systems: Record<string, (r: any) => any[]> = { ...R.SYSTEMS, ...(globalThis as any).EXTRA };
export function evaluate(sys: (r: any) => any[], pick: (r: any, qi: number) => boolean = () => true) {
  const acc = { n: 0, ndcg: 0, ndcgN: 0, p1: 0, s3: 0, mrr: 0, wrong3: 0, unjudged: 0, dup: 0 };
  R.raw.forEach((r: any, qi: number) => {
    if (r.type === "A" || !judgedQ.has(qi) || !pick(r, qi)) return;
    const rows = sys(r).slice(0, K);
    // the best possible list from everything judged for this query (a moment counts once)
    const judged = pool.find((p) => p.qi === qi)!.items.map((it: any) => ({ ...it, g: grades.get(`${qi}|${it.key}`) ?? 0 })).sort((a: any, b: any) => b.g - a.g);
    const ideal: any[] = [];
    for (const it of judged) if (!ideal.some((x) => sameMoment(x, it))) ideal.push(it);
    const idcg = ideal.slice(0, K).reduce((s, it, i) => s + it.g / Math.log2(i + 2), 0);
    let dcg = 0, first = 0, wrong = 0;
    const seen: any[] = [];
    rows.forEach((h, i) => {
      let g = grades.get(`${qi}|${R.keyOf(h)}`);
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
export function line(name: string, a: any) {
  return `${name.padEnd(40)} nDCG@5 ${(a.ndcg / a.ndcgN).toFixed(3)} | right hit first ${pct(a.p1 / a.n)} | in the first 3 ${pct(a.s3 / a.n)} | MRR ${(a.mrr / a.n).toFixed(3)} | wrong rows in the first 3: ${(a.wrong3 / a.n).toFixed(2)} | repeated moments ${a.dup} | unjudged ${a.unjudged}`;
}
if (process.argv[2] === "score") {
  console.log("judged items", grades.size);
  const groups: [string, (r: any) => boolean][] = [["all", () => true], ["seen (S, B)", (r) => r.type === "S" || r.type === "B"], ["said in the words (W)", (r) => r.type === "W"], ["said, by meaning (M)", (r) => r.type === "M"]];
  for (const [g, pick] of groups) {
    console.log(`\n== ${g}: ${R.raw.filter((r: any, qi: number) => r.type !== "A" && judgedQ.has(qi) && pick(r)).length} queries`);
    for (const [name, sys] of Object.entries(systems)) console.log(line(name, evaluate(sys, pick)));
  }
  // queries about nothing: how many rows, and how many that are not marked weak
  console.log("\n== queries about nothing (16): rows shown / rows not marked weak, in the first 5");
  for (const [name, sys] of Object.entries(systems)) {
    let rows = 0, sure = 0, top = 0;
    const abs = R.raw.filter((r: any) => r.type === "A");
    for (const r of abs) { const l = sys(r).slice(0, 5); rows += l.length; sure += l.filter((h: any) => !h.weak).length; top += l[0]?.score ?? 0; }
    console.log(`${name.padEnd(40)} ${(rows / abs.length).toFixed(2)} / ${(sure / abs.length).toFixed(2)}   first row's score ${(top / abs.length).toFixed(2)}`);
  }
}
export { grades, pool, sameMoment, judgedQ };
