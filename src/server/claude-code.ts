/**
 * The Claude Code CLI that runs the editor's agent.
 *
 * The installers do not bring the CLI: it is found on the machine or
 * downloaded on demand (agents.ts, the package the SDK itself uses). In
 * development the SDK's own platform package is the fallback
 * (bundledClaudeExecutable). It signs in with the user's own Claude
 * subscription (`claude auth login`), or with the API key from the settings
 * when the user picks that.
 *
 * Also builds the environment the CLI runs in: ffmpeg and a `hyperframes`
 * command on PATH, so the agent can create and render HyperFrames
 * animations on the user's machine.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { ffmpegPath } from "../core/ffmpeg.js";
import { unpackedPath } from "../core/unpacked.js";
import { t } from "../i18n/index.js";

const require = createRequire(import.meta.url);

/** The CLI binary of the SDK's platform package, if installed (development; the installers leave it out). */
export function bundledClaudeExecutable(): string | undefined {
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  for (const suffix of ["", "-musl"]) {
    try {
      const pkg = require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}${suffix}/package.json`);
      const file = path.join(path.dirname(pkg), exe);
      if (existsSync(file)) return file;
    } catch {
      /* not installed for this platform */
    }
  }
  return undefined;
}

/** How to run a Node script: the desktop app runs its own Electron binary as Node. */
export function nodeRuntime(): { command: string; env: Record<string, string> } {
  return { command: process.execPath, env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {} };
}

/** Entry script of the HyperFrames CLI (npm package `hyperframes`; in the app, its unpacked copy: it runs as its own process). */
export function hyperframesCli(): string {
  return unpackedPath(path.join(path.dirname(require.resolve("hyperframes/package.json")), "bin", "hyperframes.mjs"));
}

/**
 * Writes `hyperframes` and `node` commands into `dir` (for PowerShell/cmd and
 * for Git Bash), so the agent's shell can run them without Node installed.
 */
export async function writeShims(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const rt = nodeRuntime();
  const hf = hyperframesCli();
  const envCmd = Object.entries(rt.env).map(([k, v]) => `set "${k}=${v}"\r\n`).join("");
  const envSh = Object.entries(rt.env).map(([k, v]) => `${k}=${v} `).join("");
  const shPath = (p: string) => p.replace(/\\/g, "/");
  const shims: Record<string, string[]> = { hyperframes: [hf], node: [] };
  for (const [name, args] of Object.entries(shims)) {
    const quoted = args.map((a) => `"${a}"`).join(" ");
    await writeFile(path.join(dir, `${name}.cmd`), `@echo off\r\n${envCmd}"${rt.command}" ${quoted} %*\r\n`);
    const sh = path.join(dir, name);
    await writeFile(sh, `#!/bin/sh\n${envSh}exec "${shPath(rt.command)}" ${args.map((a) => `"${shPath(a)}"`).join(" ")} "$@"\n`);
    await chmod(sh, 0o755).catch(() => {});
  }
}

export interface AgentEnvOptions {
  /** Folder with the `hyperframes`/`node` shims. */
  binDir: string;
  /** API key to use instead of the subscription login (settings: "Chave da API"). */
  apiKey?: string | null;
  /** Chrome for HyperFrames renders (otherwise it downloads its own on first use). */
  browserPath?: string;
}

/** Environment of the CLI process (and of HyperFrames renders). */
export function agentEnv(o: AgentEnvOptions): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  // Never inherit the session of a Claude Code that started the editor (development).
  // (The user's own shell choices are kept.)
  const keep = new Set(["CLAUDE_CODE_GIT_BASH_PATH", "CLAUDE_CODE_USE_POWERSHELL_TOOL"]);
  for (const k of Object.keys(env)) if ((k === "CLAUDECODE" || k.startsWith("CLAUDE_CODE_") || k === "CLAUDE_EFFORT") && !keep.has(k)) delete env[k];
  delete env.ANTHROPIC_API_KEY;
  if (o.apiKey) env.ANTHROPIC_API_KEY = o.apiKey;
  const ffDir = path.dirname(ffmpegPath());
  const sep = process.platform === "win32" ? ";" : ":";
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  env[pathKey] = [o.binDir, ffDir !== "." ? ffDir : "", env[pathKey] ?? ""].filter(Boolean).join(sep);
  env.HYPERFRAMES_NO_TELEMETRY = "1";
  // The editor serves the HyperFrames skills itself (list_skills/read_skill): `init` must not install copies globally.
  env.HYPERFRAMES_SKIP_SKILLS = "1";
  env.CLAUDE_AGENT_SDK_CLIENT_APP = "ChrisCut";
  if (o.browserPath) env.HYPERFRAMES_BROWSER_PATH = o.browserPath;
  return env;
}

export interface AuthStatus {
  loggedIn: boolean;
  /** "claude.ai" (subscription), "console", "api_key", "oauth_token"… as the CLI reports it. */
  authMethod?: string;
  email?: string;
  subscriptionType?: string;
  /** The CLI could not be run at all. */
  error?: string;
}

function run(exe: string, args: string[], env: Record<string, string>, timeoutMs = 20_000): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(exe, args, { env, windowsHide: true });
    let out = "";
    let err = "";
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.stdout.on("data", (d: Buffer) => (out += d.toString()));
    p.stderr.on("data", (d: Buffer) => (err += d.toString()));
    p.on("error", (e) => {
      clearTimeout(t);
      resolve({ code: -1, out, err: e.message });
    });
    p.on("close", (code) => {
      clearTimeout(t);
      resolve({ code: code ?? -1, out, err });
    });
  });
}

export async function authStatus(exe: string | undefined, env: Record<string, string>): Promise<AuthStatus> {
  if (!exe) return { loggedIn: false, error: t("claudeCode.missing") };
  const r = await run(exe, ["auth", "status", "--json"], env);
  try {
    const j = JSON.parse(r.out) as AuthStatus & Record<string, unknown>;
    return { loggedIn: !!j.loggedIn, authMethod: j.authMethod, email: typeof j.email === "string" ? j.email : undefined, subscriptionType: typeof j.subscriptionType === "string" ? j.subscriptionType : undefined };
  } catch {
    return { loggedIn: false, error: (r.err || r.out || t("claudeCode.code", { code: r.code })).trim().slice(0, 300) };
  }
}

export async function logout(exe: string | undefined, env: Record<string, string>): Promise<void> {
  if (exe) await run(exe, ["auth", "logout"], env);
}

export type LoginState =
  | { state: "idle" }
  | { state: "waiting"; url?: string }
  | { state: "done" }
  | { state: "error"; message: string };

/**
 * `claude auth login --claudeai`: opens the browser and, when the page shows
 * a code instead of finishing by itself, waits for it on stdin.
 */
export class LoginFlow extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  current: LoginState = { state: "idle" };

  private set(s: LoginState): void {
    this.current = s;
    this.emit("state", s);
  }

  start(exe: string | undefined, env: Record<string, string>, openUrl?: (url: string) => void): LoginState {
    if (!exe) {
      this.set({ state: "error", message: t("claudeCode.missing") });
      return this.current;
    }
    this.cancel();
    const p = spawn(exe, ["auth", "login", "--claudeai"], { env, windowsHide: true });
    this.proc = p;
    let buf = "";
    let opened = false;
    this.set({ state: "waiting" });
    const onData = (d: Buffer) => {
      buf += d.toString();
      const m = buf.match(/https:\/\/\S+/);
      if (m && this.current.state === "waiting" && this.current.url !== m[0]) {
        this.set({ state: "waiting", url: m[0] });
        if (!opened && openUrl) {
          opened = true;
          openUrl(m[0]);
        }
      }
    };
    p.stdout.on("data", onData);
    p.stderr.on("data", onData);
    p.on("error", (e) => this.set({ state: "error", message: e.message }));
    p.on("close", (code) => {
      if (this.proc !== p) return;
      this.proc = null;
      if (code === 0) this.set({ state: "done" });
      else if (this.current.state === "waiting") this.set({ state: "error", message: buf.trim().split("\n").pop() || t("claudeCode.code", { code: code }) });
    });
    return this.current;
  }

  /** The code shown by the browser page ("Paste code here"). */
  sendCode(code: string): void {
    if (!this.proc) throw new Error(t("claudeCode.noLogin"));
    this.proc.stdin.write(code.trim() + "\n");
  }

  cancel(): void {
    const p = this.proc;
    this.proc = null;
    p?.kill();
    if (this.current.state === "waiting") this.set({ state: "idle" });
  }
}
