#!/usr/bin/env -S npx tsx
/**
 * Journey bench (docs/PLAN-AI-JOURNEY-MEMORY.md 10.5 and 14.7): the numbers the owner judges
 * Edit with AI by, read from a `learning.json` (next to `settings.json`). A developer tool, run by
 * hand; `npm test` never runs it, and nothing is sent anywhere.
 *
 *   npx tsx scripts/journey-bench.mts <learning.json> [--kind talk|footage|animated]
 *
 * Prints, over the `built` journey runs: how often a pre-filled value was kept, per source
 * (the person's words, this project, memory, habit, last edit, the assistant's guess, the
 * material, the default); the share of proposed steps that stayed on; the share of the final
 * trail that had been proposed; the share of plans the assistant took part in; and, per kind,
 * whether "the usual" is ready.
 */
import { readFile } from "node:fs/promises";
import { EDIT_KINDS, type EditKind } from "../src/core/edit-digest.js";
import { journeyStats, routineReady } from "../src/core/journey.js";
import { parseLearning } from "../src/core/learning.js";

const args = process.argv.slice(2);
const kindAt = args.indexOf("--kind");
const kind = kindAt >= 0 ? (args[kindAt + 1] as EditKind) : undefined;
const file = args.find((a, i) => !a.startsWith("--") && (kindAt < 0 || i !== kindAt + 1));
if (!file) {
  console.error("usage: npx tsx scripts/journey-bench.mts <learning.json> [--kind talk|footage|animated]");
  process.exit(1);
}

const l = parseLearning(JSON.parse(await readFile(file, "utf8")));
const runs = kind ? l.journey.runs.filter((r) => r.kind === kind) : l.journey.runs;
const s = journeyStats(runs);
const pct = (x: number) => `${Math.round(x * 100)}%`;

console.log(`${file}\n${runs.length} journey runs, ${s.runs} built${kind ? ` (${kind})` : ""}\n`);
console.log("kept as pre-filled, by source:");
for (const [src, v] of Object.entries(s.keptBySource)) console.log(`  ${src.padEnd(15)} ${pct(v!.rate).padStart(4)}  (${v!.kept} kept, ${v!.chose} changed)`);
console.log(`\nproposed steps that stayed on:      ${pct(s.stepsKept)}`);
console.log(`final steps that had been proposed: ${pct(s.stepsProposed)}`);
console.log(`plans with the assistant's part:    ${pct(s.modelShare)}`);
console.log(`\n"the usual" ready: ${EDIT_KINDS.map((k) => `${k} ${routineReady(l.journey.runs, k) ? "yes" : "no"}`).join(" · ")}`);
const states = new Map<string, number>();
for (const r of runs) states.set(r.state, (states.get(r.state) ?? 0) + 1);
console.log(`runs by state: ${[...states].map(([k, n]) => `${k} ${n}`).join(" · ")}`);
