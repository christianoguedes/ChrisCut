/**
 * The tests as CI runs them (.github/workflows/build.yml):
 *
 *   node scripts/test-ci.mjs --shard 2/4
 *
 * 1. Test files are split over the machines by how long each takes
 *    (test/durations.json), so every machine finishes at about the same time.
 * 2. A file that failed runs once more at the end, alone (one worker, nothing
 *    beside it): a UI test file shares one page between its tests, so retrying
 *    a single test over what the failed one left behind does not recover it,
 *    while the whole file from the start does. A real bug fails again.
 * 3. The job summary lists what failed, what only passed when its file ran
 *    again and what only passed on a retry, each with its first error, so an
 *    unstable test is seen (and fixed) instead of hidden by the retry.
 *
 * The report of each machine is kept as an artifact (test/.tmp/ci-report-*.json).
 * `node scripts/test-ci.mjs --durations <report.json>...` writes
 * test/durations.json again from downloaded reports.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const durationsFile = path.join(root, "test", "durations.json");
/** More failed files than this is a broken build, not an unstable test: no second run. */
const MAX_RERUN = 6;

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** Every test file, as `test/name.test.ts`. */
function testFiles() {
  return readdirSync(path.join(root, "test"))
    .filter((n) => n.endsWith(".test.ts"))
    .sort()
    .map((n) => `test/${n}`);
}

/** The files of shard `index` (1-based) of `count`: the longest first, each to the machine with the least so far. */
export function shardFiles(files, durations, index, count) {
  const known = Object.values(durations).sort((a, b) => a - b);
  const fallback = known.length ? known[Math.floor(known.length / 2)] : 10;
  const cost = (f) => durations[f] ?? fallback;
  const bins = Array.from({ length: count }, () => ({ total: 0, files: [] }));
  for (const f of [...files].sort((a, b) => cost(b) - cost(a) || a.localeCompare(b))) {
    const bin = bins.reduce((least, b) => (b.total < least.total ? b : least));
    bin.total += cost(f);
    bin.files.push(f);
  }
  return bins[index - 1].files.sort();
}

function vitest(files, report, env) {
  rmSync(report, { force: true });
  const r = spawnSync(
    process.execPath,
    [path.join(root, "node_modules", "vitest", "vitest.mjs"), "run", ...files, "--reporter=default", `--reporter=${path.join(root, "test", "ci-reporter.ts")}`],
    { cwd: root, stdio: "inherit", env: { ...process.env, ...env, CHRISCUT_TEST_REPORT: report } },
  );
  return { code: r.status ?? 1, report: existsSync(report) ? readJson(report) : null };
}

const failedFiles = (report) => report.files.filter((f) => f.state === "failed");

function lines(title, rows) {
  if (!rows.length) return [];
  const out = [`### ${title}`, ""];
  for (const [file, name, errors] of rows) {
    out.push(`- \`${file}\`${name ? ` › ${name}` : ""}`);
    for (const e of errors.slice(0, 2)) out.push(`  - ${e.replace(/\s+/g, " ")}`);
  }
  out.push("");
  return out;
}

const testRows = (files, state) => files.flatMap((f) => f.tests.filter((t) => t.state === state).map((t) => [f.file, t.name, t.errors]));
const fileRows = (files) => files.filter((f) => f.errors.length).map((f) => [f.file, "", f.errors]);

function summary(label, first, second, recovered) {
  const still = second ? failedFiles(second) : first ? failedFiles(first) : [];
  const flaky = [...testRows(first?.files ?? [], "flaky"), ...testRows(second?.files ?? [], "flaky")];
  const md = [
    ...lines(`Failed (${label})`, [...testRows(still, "failed"), ...fileRows(still)]),
    ...lines(`Unstable: passed only when the file ran again alone (${label})`, [...testRows(recovered, "failed"), ...fileRows(recovered)]),
    ...lines(`Unstable: passed only on a retry (${label})`, flaky),
  ];
  if (!md.length) return;
  console.log(`\n${md.join("\n")}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md.join("\n")}\n`);
}

function run(shard) {
  const [index, count] = shard ? shard.split("/").map(Number) : [1, 1];
  if (!(index >= 1 && index <= count)) throw new Error(`--shard ${shard}: expected n/total`);
  const durations = existsSync(durationsFile) ? readJson(durationsFile) : {};
  const files = shardFiles(testFiles(), durations, index, count);
  const label = `${index}/${count}`;
  const tmp = path.join(root, "test", ".tmp");
  mkdirSync(tmp, { recursive: true });
  console.log(`Shard ${label}: ${files.length} test files`);

  const first = vitest(files, path.join(tmp, `ci-first-${index}.json`), {});
  let second = null;
  let recovered = [];
  let code = first.code;
  const failed = first.report ? failedFiles(first.report) : [];
  if (failed.length && failed.length <= MAX_RERUN) {
    console.log(`\nRunning again, alone: ${failed.map((f) => f.file).join(", ")}\n`);
    // The interface is already built; one file at a time, nothing else loading the machine.
    const again = vitest(failed.map((f) => f.file), path.join(tmp, `ci-second-${index}.json`), { TEST_WORKERS: "1", CHRISCUT_SKIP_WEB_BUILD: "1" });
    second = again.report;
    code = again.code;
    if (second) {
      const bad = new Set(failedFiles(second).map((f) => f.file));
      recovered = failed.filter((f) => !bad.has(f.file));
    }
  }
  summary(label, first.report, second, recovered);
  writeFileSync(path.join(tmp, `ci-report-${index}.json`), JSON.stringify({ shard: label, first: first.report, second, recovered: recovered.map((f) => f.file) }, null, 2));
  process.exit(code);
}

/** test/durations.json from the reports of a run (each file's time in its first run). */
function writeDurations(reports) {
  const durations = existsSync(durationsFile) ? readJson(durationsFile) : {};
  const present = new Set(testFiles());
  for (const r of reports) for (const f of readJson(r).first?.files ?? []) durations[f.file] = Math.max(1, Math.round(f.duration));
  const out = Object.fromEntries(Object.entries(durations).filter(([f]) => present.has(f)).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(durationsFile, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`${durationsFile}: ${Object.keys(out).length} files`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const args = process.argv.slice(2);
  if (args[0] === "--durations") writeDurations(args.slice(1));
  else run(args[0] === "--shard" ? args[1] : args.find((a) => a.startsWith("--shard="))?.slice(8));
}
