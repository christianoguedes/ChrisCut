/**
 * What the tests did in CI lately (docs/TESTING.md, "Reading the history"):
 *
 *   node scripts/test-history.mjs            the last 20 runs of the Tests workflow on main
 *   node scripts/test-history.mjs 40         the last 40
 *   node scripts/test-history.mjs 20 <branch>
 *
 * For each run: its result. Then each test that failed or was unstable, most frequent first, with
 * how many runs it touched, how (failed in both tries, passed only when its file ran again alone,
 * passed only on a retry), its last error and the commits it was seen on. Read from the summary
 * scripts/test-ci.mjs writes in each job's log, through the GitHub REST API (`gh api`: the gh CLI,
 * signed in). Runs made before that summary existed show only their result.
 */
import { execFileSync } from "node:child_process";

const count = Number(process.argv[2]) || 20;
const branch = process.argv[3] || "main";

function gh(apiPath) {
  return execFileSync("gh", ["api", apiPath], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function repo() {
  const url = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim();
  const m = /github\.com[/:]([^/]+)\/([^/.]+?)(?:\.git)?$/.exec(url) ?? /\/git\/([^/]+)\/([^/.]+?)(?:\.git)?$/.exec(url);
  if (!m) throw new Error(`not a GitHub remote: ${url}`);
  return `${m[1]}/${m[2]}`;
}

const KINDS = { Failed: "failed", "Unstable: passed only when the file ran again alone": "rerun", "Unstable: passed only on a retry": "retry" };

/** The summary lines of one job's log: `### <kind> (<shard>)`, then `- \`file\` › name` and `  - error`. */
function parseLog(text) {
  const out = [];
  let kind = null;
  let last = null;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/^\S+Z /, "").replace(/\u001b\[[0-9;]*m/g, "");
    const head = /^### (.+?) \(\d+\/\d+\)$/.exec(line);
    if (head) {
      kind = KINDS[head[1]] ?? null;
      continue;
    }
    if (!kind) continue;
    const test = /^- `([^`]+)`(?: › (.*))?$/.exec(line);
    if (test) {
      last = { kind, file: test[1], name: test[2] ?? "(the file itself)", error: "" };
      out.push(last);
      continue;
    }
    const err = /^ {2}- (.*)$/.exec(line);
    if (err && last && !last.error) {
      last.error = err[1];
      continue;
    }
    // A blank line belongs to the summary; anything else ends it.
    if (line.trim() !== "" && !err) kind = null;
  }
  if (out.length) return out;
  // No summary (a run from before it, or a job stopped early): vitest's own FAIL lines.
  const lines = text.split("\n").map((l) => l.replace(/^\S+Z /, "").replace(/\u001b\[[0-9;]*m/g, ""));
  lines.forEach((line, i) => {
    const m = /^ FAIL {2}(test\/\S+) > (.*?)(?: \((?:initial run|1st retry|initial run, 1st retry)\))?$/.exec(line);
    if (m && !out.some((o) => o.file === m[1] && o.name === m[2])) out.push({ kind: "failed", file: m[1], name: m[2], error: (lines[i + 1] ?? "").trim() });
  });
  return out;
}

const r = repo();
const runs = JSON.parse(gh(`repos/${r}/actions/workflows/build.yml/runs?branch=${encodeURIComponent(branch)}&per_page=${Math.min(count, 100)}`)).workflow_runs.slice(0, count);
const seen = new Map();
console.log(`Tests on ${branch}, last ${runs.length} runs (newest first):\n`);
for (const run of runs) {
  const jobs = JSON.parse(gh(`repos/${r}/actions/runs/${run.id}/jobs?per_page=100`)).jobs.filter((j) => /^Tests/.test(j.name));
  const found = [];
  for (const j of jobs) {
    let log = "";
    try {
      log = gh(`repos/${r}/actions/jobs/${j.id}/logs`);
    } catch {
      /* logs expired */
    }
    const tests = parseLog(log);
    found.push(...tests);
    // A job that failed outside the tests (typecheck, an install step): name the step.
    if (j.conclusion === "failure" && !tests.length) {
      const step = j.steps?.find((st) => st.conclusion === "failure")?.name ?? "?";
      found.push({ kind: "failed", file: `(${j.name})`, name: `step "${step}"`, error: "" });
    }
  }
  const minutes = jobs.length ? Math.max(...jobs.map((j) => (Date.parse(j.completed_at) - Date.parse(j.started_at)) / 60000 || 0)) : 0;
  const marks = found.map((f) => (f.kind === "failed" ? "✗" : "~")).join("");
  console.log(`${run.created_at.slice(0, 16).replace("T", " ")}  ${run.head_sha.slice(0, 7)}  ${(run.conclusion ?? run.status).padEnd(9)} ${minutes.toFixed(1).padStart(4)} min  ${marks}`);
  for (const f of found) {
    const key = `${f.file} › ${f.name}`;
    const s = seen.get(key) ?? { failed: 0, rerun: 0, retry: 0, runs: new Set(), commits: [], error: "" };
    s[f.kind]++;
    s.runs.add(run.id);
    if (!s.commits.includes(run.head_sha.slice(0, 7))) s.commits.push(run.head_sha.slice(0, 7));
    if (!s.error) s.error = f.error;
    seen.set(key, s);
  }
}
if (!seen.size) {
  console.log("\nNo test failed or was unstable in these runs.");
} else {
  console.log("\nTests that failed or were unstable (✗ failed in both tries, ~ passed only when run again):\n");
  for (const [key, s] of [...seen].sort((a, b) => b[1].runs.size - a[1].runs.size)) {
    const how = [s.failed && `${s.failed} failed`, s.rerun && `${s.rerun} passed when its file ran again`, s.retry && `${s.retry} passed on a retry`].filter(Boolean).join(", ");
    console.log(`${String(s.runs.size).padStart(3)} run(s)  ${key}\n          ${how}; commits ${s.commits.join(" ")}\n          ${s.error.slice(0, 300)}\n`);
  }
}
