/**
 * Vitest reporter for the CI runner (scripts/test-ci.mjs): writes what the run
 * needs to act on, as JSON, to the file named by CHRISCUT_TEST_REPORT. For each
 * test file: its state and how long it took; and each test that failed or only
 * passed on a retry, with the errors of every attempt (the default reporter
 * shows nothing of a test that passed on its retry).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Reporter, TestModule } from "vitest/node";

export interface ReportedTest {
  name: string;
  state: "failed" | "flaky";
  retries: number;
  errors: string[];
}

export interface ReportedFile {
  file: string;
  state: string;
  /** Seconds, tests and hooks. */
  duration: number;
  /** Errors outside any test (the file could not be read, a hook failed). */
  errors: string[];
  tests: ReportedTest[];
}

const ANSI = /\u001b\[[0-9;]*m/g;

/** The message and the place in the test file, short enough for a summary. */
function brief(e: { message?: string; stacks?: { file: string; line: number }[]; stack?: string }): string {
  const message = (e.message ?? "").replace(ANSI, "").split("\n").slice(0, 6).join(" ").slice(0, 1500);
  const at = e.stacks?.find((s) => /[\\/]test[\\/]/.test(s.file));
  return at ? `${message} (${path.basename(at.file)}:${at.line})` : message;
}

export default class CiReporter implements Reporter {
  onTestRunEnd(modules: ReadonlyArray<TestModule>): void {
    const out = process.env.CHRISCUT_TEST_REPORT;
    if (!out) return;
    const files: ReportedFile[] = [];
    for (const m of modules) {
      const tests: ReportedTest[] = [];
      for (const test of m.children.allTests()) {
        const result = test.result();
        const d = test.diagnostic();
        const flaky = result.state === "passed" && !!d?.flaky;
        if (result.state !== "failed" && !flaky) continue;
        tests.push({
          name: test.fullName,
          state: flaky ? "flaky" : "failed",
          retries: d?.retryCount ?? 0,
          errors: (result.errors ?? []).map(brief),
        });
      }
      files.push({
        file: m.relativeModuleId.split(path.sep).join("/"),
        state: m.state(),
        duration: Math.round(m.diagnostic().duration) / 1000,
        errors: m.errors().map(brief),
        tests,
      });
    }
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify({ files }, null, 2));
  }
}
