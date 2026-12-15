import { existsSync, readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { defineConfig } from "vitest/config";

const tmp = path.resolve(import.meta.dirname, "test", ".tmp");

/** Playwright's headless shell, for HyperFrames renders (instead of letting it download its own Chrome). */
function headlessShell(): string | undefined {
  if (process.env.HYPERFRAMES_BROWSER_PATH) return process.env.HYPERFRAMES_BROWSER_PATH;
  try {
    // .../ms-playwright/chromium-NNNN/chrome-linux64/chrome → .../ms-playwright/chromium_headless_shell-NNNN/...
    const root = path.resolve(chromium.executablePath(), "..", "..", "..");
    for (const d of readdirSync(root).filter((n) => n.startsWith("chromium_headless_shell-")).sort().reverse()) {
      for (const sub of ["chrome-headless-shell-linux64", "chrome-headless-shell-win64", "chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64"]) {
        for (const exe of ["chrome-headless-shell", "chrome-headless-shell.exe"]) {
          const p = path.join(root, d, sub, exe);
          if (existsSync(p)) return p;
        }
      }
    }
  } catch {
    /* no Playwright browser */
  }
  return undefined;
}

const shell = headlessShell();

export default defineConfig({
  test: {
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // Files run in parallel (each test file uses its own folder in test/.tmp,
    // and each worker its own settings and recursos: see setup-env.ts).
    // The UI is built once in global-setup.ts.
    maxWorkers: Number(process.env.TEST_WORKERS) || Math.min(4, availableParallelism()),
    // UI tests drive a real Chrome: on a loaded CI machine one may miss a
    // timing once. Retry there only (a real bug fails both times).
    retry: process.env.CI ? 1 : 0,
    // expect.poll waits for what the page or the server does next. Its own default (1 s) is
    // missed by a machine busy with the test files running beside it; a poll that passes
    // returns as soon as it does, so only one that would fail waits the whole time.
    expect: { poll: { timeout: 15_000, interval: 50 } },
    globalSetup: ["test/global-setup.ts"],
    setupFiles: ["test/setup-env.ts"],
    // Agent worktrees (.claude/worktrees) hold copies of the test files.
    exclude: ["**/node_modules/**", "**/dist/**", ".claude/**"],
    // Never read the developer's own key (settings and recursos: setup-env.ts).
    env: {
      ANTHROPIC_API_KEY: "",
      HYPERFRAMES_NO_TELEMETRY: "1",
      // Remotion (never in the app: the user installs it) comes from the devDependencies.
      CHRISCUT_REMOTION_KIT: path.resolve(import.meta.dirname),
      ...(shell ? { HYPERFRAMES_BROWSER_PATH: shell } : {}),
    },
  },
});
