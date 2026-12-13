/**
 * The assistants the chat can use, found on the user's machine or downloaded
 * on demand. No CLI ships inside the app.
 *
 * - claude: Claude Code, driven through the Agent SDK (the binary of the SDK's
 *   platform package, at the SDK's own version).
 * - codex: OpenAI's Codex through `codex-acp` (the ACP adapter from
 *   @agentclientprotocol/codex-acp, a bundled script run with the app's Node,
 *   which drives the official `codex` binary of @openai/codex; it shares the
 *   `codex` CLI's login in ~/.codex).
 * - gemini: Google's Gemini CLI, `gemini --acp` (a single bundled script, run
 *   with the app's own Node: Electron as Node in the desktop app).
 * - opencode: OpenCode, `opencode acp`: many providers, with free models.
 *
 * Detection: an installed copy in the app's folder, then the PATH and common
 * install folders; sign-in by environment variables, the CLIs' own credential
 * files and the keys saved in Settings.
 * Downloads come from the npm registry at pinned, tested versions, checked
 * against the registry's sha512 before they are unpacked.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as tar from "tar";
import type { AgentAuth, AgentId, AgentInstall, AgentSummary } from "./types.js";
import { t } from "../i18n/index.js";

const require = createRequire(import.meta.url);

export type { AgentId, AgentInstall, AgentAuth, AgentSummary };
export const AGENT_IDS: AgentId[] = ["claude", "codex", "gemini", "opencode"];

export interface AgentDef {
  id: AgentId;
  /** What the user sees: "Claude", "ChatGPT (Codex)"… */
  name: string;
  vendor: string;
  /** One line about it (Portuguese). */
  blurb: string;
  /** How the chat talks to it. */
  protocol: "claude-sdk" | "acp";
  /** Command names searched on the PATH. */
  commands: string[];
  /** Arguments that start ACP mode. */
  acpArgs: string[];
  /** npm package (for this platform) and the file inside it to run. */
  pkg(platform: NodeJS.Platform, arch: string): AgentPackage | null;
  /** Environment variables holding an API key it accepts, with the provider of the key. */
  envKeys: { name: string; provider: string }[];
  /** Provider of the key the user can save for it in Settings (env variable it goes into). */
  savedKey?: { provider: string; env: string; label: string; url: string };
  /** Files that exist once the user signed in with the CLI (relative to the home folder, or absolute). */
  authFiles(env: NodeJS.ProcessEnv, home: string): string[];
  /** Works with no sign-in at all (OpenCode's free models). */
  freeTier?: string;
}

/** What a download installs. */
export interface AgentPackage {
  name: string;
  version: string;
  /** File to run, relative to the package (found by name if it moved). */
  file: string;
  runner?: "node";
  /** More packages unpacked into `node_modules/<as>` of the main one, each checked against its own sha512. */
  deps?: { name: string; version: string; as: string }[];
  /** Variables set when the agent starts: paths relative to the main package (must exist after the download). */
  env?: Record<string, string>;
  /** Files made executable after unpacking (relative to the main package). */
  executables?: string[];
}

const exeSuffix = (p: NodeJS.Platform) => (p === "win32" ? ".exe" : "");
const npmPlatform = (p: NodeJS.Platform) => (p === "win32" ? "win32" : p === "darwin" ? "darwin" : "linux");

/** Version of the Agent SDK this build uses: Claude Code is downloaded at the same version. */
function sdkVersion(): string {
  try {
    return (require("@anthropic-ai/claude-agent-sdk/package.json") as { version: string }).version;
  } catch {
    return "latest";
  }
}

/** Tested versions (bump together with the tests that exercise them). */
export const PINNED = { gemini: "0.73.0", codexAcp: "2.14.1", codex: "0.177.3", opencode: "1.19.6" };

/** Rust target of Codex's platform package (its vendor/<triple>/bin folder). */
const codexTriple = (p: NodeJS.Platform, a: string): string | null => {
  const cpu = a === "x64" ? "x86_64" : a === "arm64" ? "aarch64" : null;
  if (!cpu) return null;
  return p === "win32" ? `${cpu}-pc-windows-msvc` : p === "darwin" ? `${cpu}-apple-darwin` : p === "linux" ? `${cpu}-unknown-linux-musl` : null;
};

export const AGENTS: Record<AgentId, AgentDef> = {
  claude: {
    id: "claude",
    name: "Claude",
    vendor: "Anthropic",
    get blurb() { return t("agentsSrv.blurbClaude"); },
    protocol: "claude-sdk",
    commands: ["claude"],
    acpArgs: [],
    pkg: (p, a) => ({ name: `@anthropic-ai/claude-agent-sdk-${npmPlatform(p)}-${a}`, version: sdkVersion(), file: `claude${exeSuffix(p)}` }),
    envKeys: [{ name: "ANTHROPIC_API_KEY", provider: "anthropic" }, { name: "CLAUDE_CODE_OAUTH_TOKEN", provider: "anthropic" }],
    authFiles: (env, home) => [path.join(env.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude"), ".credentials.json")],
  },
  codex: {
    id: "codex",
    name: "ChatGPT (Codex)",
    vendor: "OpenAI",
    get blurb() { return t("agentsSrv.blurbCodex"); },
    protocol: "acp",
    commands: ["codex-acp"],
    acpArgs: [],
    pkg: (p, a) => {
      const triple = codexTriple(p, a);
      if (!triple) return null;
      const plat = `codex-${npmPlatform(p)}-${a}`;
      const bin = path.join("node_modules", "@openai", plat, "vendor", triple, "bin", `codex${exeSuffix(p)}`);
      return {
        name: "@agentclientprotocol/codex-acp",
        version: PINNED.codexAcp,
        file: path.join("dist", "index.js"),
        runner: "node",
        // The adapter runs `codex app-server`: the official CLI and its native binary (npm's optional dependency, by platform).
        deps: [
          { name: "@openai/codex", version: PINNED.codex, as: "@openai/codex" },
          { name: "@openai/codex", version: `${PINNED.codex}-${npmPlatform(p)}-${a}`, as: `@openai/${plat}` },
        ],
        env: { CODEX_PATH: bin },
        executables: [bin],
      };
    },
    envKeys: [{ name: "OPENAI_API_KEY", provider: "openai" }, { name: "CODEX_API_KEY", provider: "openai" }],
    savedKey: { provider: "openai", env: "OPENAI_API_KEY", get label() { return t("agentsSrv.keyOpenai"); }, url: "https://platform.openai.com/api-keys" },
    authFiles: (env, home) => [path.join(env.CODEX_HOME ?? path.join(home, ".codex"), "auth.json")],
  },
  gemini: {
    id: "gemini",
    name: "Gemini",
    vendor: "Google",
    get blurb() { return t("agentsSrv.blurbGemini"); },
    protocol: "acp",
    commands: ["gemini"],
    acpArgs: ["--acp"],
    pkg: () => ({ name: "@google/gemini-cli", version: PINNED.gemini, file: path.join("bundle", "gemini.js"), runner: "node" }),
    envKeys: [{ name: "GEMINI_API_KEY", provider: "google" }, { name: "GOOGLE_API_KEY", provider: "google" }],
    savedKey: { provider: "google", env: "GEMINI_API_KEY", get label() { return t("agentsSrv.keyGemini"); }, url: "https://aistudio.google.com/apikey" },
    authFiles: (_env, home) => [path.join(home, ".gemini", "oauth_creds.json")],
  },
  opencode: {
    id: "opencode",
    name: "OpenCode",
    get vendor() { return t("agentsSrv.vendorMany"); },
    get blurb() { return t("agentsSrv.blurbOpencode"); },
    protocol: "acp",
    commands: ["opencode"],
    acpArgs: ["acp"],
    pkg: (p, a) => ({ name: `opencode-${p === "win32" ? "windows" : npmPlatform(p)}-${a}`, version: PINNED.opencode, file: `opencode${exeSuffix(p)}` }),
    envKeys: [
      { name: "ANTHROPIC_API_KEY", provider: "anthropic" },
      { name: "OPENAI_API_KEY", provider: "openai" },
      { name: "GEMINI_API_KEY", provider: "google" },
      { name: "GOOGLE_GENERATIVE_AI_API_KEY", provider: "google" },
      { name: "OPENROUTER_API_KEY", provider: "openrouter" },
    ],
    authFiles: (env, home) => [path.join(env.XDG_DATA_HOME ?? path.join(home, ".local", "share"), "opencode", "auth.json")],
    get freeTier() { return t("agentsSrv.free"); },
  },
};

/** How to start a process for an agent. */
export interface LaunchSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** .cmd/.bat on Windows: run through the shell. */
  shell?: boolean;
}

export type RegistryFetch = (url: string) => Promise<Response>;

export interface AgentManagerOptions {
  /** Folder of downloaded agents (<settings>/agentes). */
  dir: string;
  /** Saved API keys, by provider. */
  savedKey(provider: string): string | undefined;
  fetch?: RegistryFetch;
  registry?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Search the PATH and common folders (tests turn it off). */
  /** Look on the PATH too (default; CHRISCUT_AGENTS_SYSTEM=0 turns it off: the tests, so they never run a real CLI). */
  searchSystem?: boolean;
  /** Claude Code uses the saved Anthropic key (settings: "Chave da API") rather than the account. */
  claudeKeyActive?: () => boolean;
  /** Node runtime for JS agents (default: this process, as Node). */
  node?: () => { command: string; env: Record<string, string> };
  /** Override of a definition (tests point packages at a fake registry). */
  defs?: Partial<Record<AgentId, Partial<AgentDef>>>;
}

/** Common install folders searched besides the PATH. */
function extraDirs(home: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const d = [path.join(home, ".local", "bin"), path.join(home, ".npm-global", "bin"), path.join(home, ".claude", "local"), path.join(home, ".opencode", "bin"), path.join(home, ".bun", "bin")];
  if (platform === "win32") {
    if (env.APPDATA) d.push(path.join(env.APPDATA, "npm"));
    if (env.LOCALAPPDATA) d.push(path.join(env.LOCALAPPDATA, "Programs", "claude"));
  } else d.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin");
  return d;
}

export class AgentManager {
  /** Where keys in environment variables are looked for (process.env; tests give their own). */
  readonly env: NodeJS.ProcessEnv;
  private readonly home: string;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly registry: string;
  private readonly fetchFn: RegistryFetch;
  private readonly installing = new Map<AgentId, { received: number; total: number }>();
  private readonly errors = new Map<AgentId, string>();
  private readonly versionCache = new Map<string, string | undefined>();
  private located = new Map<AgentId, AgentInstall | null>();
  /** Sign-in in progress, by agent (set by the routes). */
  /** Sign-ins checked some other way (Claude Code's own status: on the Mac its account lives in the Keychain, not in a file). */
  readonly authHints = new Map<AgentId, AgentAuth>();
  readonly logins = new Map<AgentId, { status: "running" | "error"; message?: string; url?: string }>();
  private listeners = new Set<() => void>();

  constructor(private readonly o: AgentManagerOptions) {
    this.env = o.env ?? process.env;
    this.home = o.home ?? os.homedir();
    this.platform = o.platform ?? process.platform;
    this.arch = o.arch ?? process.arch;
    this.registry = (o.registry ?? "https://registry.npmjs.org").replace(/\/$/, "");
    this.fetchFn = o.fetch ?? ((u) => fetch(u));
  }

  def(id: AgentId): AgentDef {
    return { ...AGENTS[id], ...this.o.defs?.[id] } as AgentDef;
  }

  /** Called whenever an install or sign-in changes. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  changed(): void {
    for (const fn of this.listeners) fn();
  }

  private appDir(id: AgentId): string {
    return path.join(this.o.dir, id);
  }

  /** The copy the app downloaded, if any. */
  private async appInstall(id: AgentId): Promise<AgentInstall | null> {
    try {
      const meta = JSON.parse(await readFile(path.join(this.appDir(id), "installed.json"), "utf8")) as { version: string; file: string; runner?: "node"; env?: Record<string, string> };
      const root = path.join(this.appDir(id), meta.version);
      const file = path.join(root, meta.file);
      if (!existsSync(file)) return null;
      const env = meta.env ? Object.fromEntries(Object.entries(meta.env).map(([k, v]) => [k, path.join(root, v)])) : undefined;
      return { source: "app", path: file, version: meta.version, runner: meta.runner, ...(env ? { env } : {}) };
    } catch {
      return null;
    }
  }

  /** A command on the PATH or in a common install folder. */
  private findCommand(names: string[]): string | null {
    const sep = this.platform === "win32" ? ";" : ":";
    const pathKey = Object.keys(this.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    const dirs = [...(this.env[pathKey] ?? "").split(sep).filter(Boolean), ...extraDirs(this.home, this.env, this.platform)];
    const exts = this.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
    for (const name of names)
      for (const d of dirs)
        for (const e of exts) {
          const f = path.join(d, name + e);
          if (existsSync(f)) return f;
        }
    return null;
  }

  private version(file: string): Promise<string | undefined> {
    if (this.versionCache.has(file)) return Promise.resolve(this.versionCache.get(file));
    return new Promise((resolve) => {
      const shell = /\.(cmd|bat)$/i.test(file);
      let out = "";
      let p;
      try {
        p = spawn(file, ["--version"], { windowsHide: true, shell, env: this.env as Record<string, string> });
      } catch {
        resolve(undefined);
        return;
      }
      const t = setTimeout(() => p.kill(), 8000);
      p.stdout?.on("data", (d) => (out += d));
      p.on("error", () => {
        clearTimeout(t);
        resolve(undefined);
      });
      p.on("close", () => {
        clearTimeout(t);
        const v = /(\d+\.\d+\.\d+[\w.-]*)/.exec(out)?.[1];
        this.versionCache.set(file, v);
        resolve(v);
      });
    });
  }

  /** Where the agent is: the app's copy first, then the system. */
  async locate(id: AgentId): Promise<AgentInstall | null> {
    let found = await this.appInstall(id);
    if (!found && (this.o.searchSystem ?? process.env.CHRISCUT_AGENTS_SYSTEM !== "0")) {
      const f = this.findCommand(this.def(id).commands);
      if (f) found = { source: "system", path: f, version: await this.version(f) };
    }
    this.located.set(id, found);
    return found;
  }

  /** The Claude Code binary for the Agent SDK. */
  claudeExecutable(): string | undefined {
    return this.located.get("claude")?.path;
  }

  /** Sign-in, as far as it can be seen without running the agent. */
  auth(id: AgentId): AgentAuth {
    const d = this.def(id);
    if (d.savedKey && this.o.savedKey(d.savedKey.provider)) return { ok: true, method: "key", via: t("agentsSrv.viaKey") };
    if (id === "claude" && this.o.savedKey("anthropic") && (this.o.claudeKeyActive?.() ?? true)) return { ok: true, method: "key", via: t("agentsSrv.viaApiKey") };
    const hint = this.authHints.get(id);
    if (hint?.ok) return hint;
    for (const f of d.authFiles(this.env, this.home)) if (existsSync(f)) return { ok: true, method: "account", via: t("agentsSrv.viaAccount") };
    // Claude Code never takes a key from the environment (the app drops it so the account wins): offer to keep it instead.
    const envFound = d.envKeys.find((k) => this.env[k.name])?.name;
    if (envFound && id !== "claude") return { ok: true, method: "env", via: t("agentsSrv.viaEnv", { name: envFound }) };
    if (d.freeTier) return { ok: true, method: "free", via: d.freeTier };
    return envFound ? { ok: false, envFound } : { ok: false };
  }

  async summary(id: AgentId): Promise<AgentSummary> {
    const d = this.def(id);
    const install = await this.locate(id);
    const auth = this.auth(id);
    const pkg = d.pkg(this.platform, this.arch);
    return {
      id,
      name: d.name,
      vendor: d.vendor,
      blurb: d.blurb,
      protocol: d.protocol,
      install,
      available: pkg?.version ?? "",
      auth,
      ready: !!install && auth.ok,
      installing: this.installing.get(id),
      login: this.logins.get(id),
      error: this.errors.get(id),
      savedKey: d.savedKey ? { provider: d.savedKey.provider, label: d.savedKey.label, url: d.savedKey.url, saved: !!this.o.savedKey(d.savedKey.provider) } : undefined,
    };
  }

  async list(): Promise<AgentSummary[]> {
    return Promise.all(AGENT_IDS.map((id) => this.summary(id)));
  }

  /** Environment for an agent's process: the base plus the saved keys it understands. */
  agentEnv(id: AgentId, base: Record<string, string>): Record<string, string> {
    const env = { ...base };
    const d = this.def(id);
    // Keys from the user's environment (the base drops ANTHROPIC_API_KEY for Claude Code's sake).
    for (const k of d.envKeys) if (!env[k.name] && this.env[k.name]) env[k.name] = this.env[k.name]!;
    if (d.savedKey) {
      const k = this.o.savedKey(d.savedKey.provider);
      if (k) env[d.savedKey.env] = k;
    }
    if (id === "opencode") {
      for (const [prov, name] of [["anthropic", "ANTHROPIC_API_KEY"], ["openai", "OPENAI_API_KEY"], ["google", "GOOGLE_GENERATIVE_AI_API_KEY"], ["openrouter", "OPENROUTER_API_KEY"]] as const) {
        const k = this.o.savedKey(prov);
        if (k && !env[name]) env[name] = k;
      }
    }
    return env;
  }

  /** Command line that starts the agent in ACP mode. */
  async launch(id: AgentId, base: Record<string, string>): Promise<LaunchSpec> {
    const inst = await this.locate(id);
    if (!inst) throw new Error(t("agentsSrv.notInstalled", { name: this.def(id).name }));
    const env = { ...this.agentEnv(id, base), ...inst.env };
    const args = this.def(id).acpArgs;
    if (inst.runner === "node") {
      const node = this.o.node?.() ?? { command: process.execPath, env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {} };
      return { command: node.command, args: [inst.path, ...args], env: { ...env, ...node.env } };
    }
    return { command: inst.path, args, env, shell: /\.(cmd|bat)$/i.test(inst.path) };
  }

  /** Downloads the pinned version into the app's folder (checked against the registry's sha512). */
  async install(id: AgentId): Promise<AgentInstall> {
    if (this.installing.has(id)) throw new Error(t("agentsSrv.downloading"));
    const pkg = this.def(id).pkg(this.platform, this.arch);
    if (!pkg) throw new Error(t("agentsSrv.noBuild"));
    this.errors.delete(id);
    this.installing.set(id, { received: 0, total: 0 });
    this.changed();
    const dir = this.appDir(id);
    const tmp = path.join(dir, `.download-${process.pid}-${Date.now()}`);
    try {
      await mkdir(tmp, { recursive: true });
      const out = path.join(tmp, "pkg");
      const all = [{ name: pkg.name, version: pkg.version, to: out }, ...(pkg.deps ?? []).map((d) => ({ name: d.name, version: d.version, to: path.join(out, "node_modules", ...d.as.split("/")) }))];
      // Every package's metadata first: a missing one fails before any download.
      const metas: { url: string; integrity: string }[] = [];
      for (const p of all) {
        const metaUrl = `${this.registry}/${p.name.replace("/", "%2F")}/${encodeURIComponent(p.version)}`;
        const metaRes = await this.fetchFn(metaUrl);
        if (!metaRes.ok) throw new Error(t("agentsSrv.registry", { status: metaRes.status, name: p.name, version: p.version }));
        const meta = (await metaRes.json()) as { dist?: { tarball?: string; integrity?: string; } };
        const url = meta.dist?.tarball;
        const integrity = meta.dist?.integrity;
        if (!url || !integrity?.startsWith("sha512-")) throw new Error(t("agentsSrv.noIntegrity"));
        metas.push({ url, integrity });
      }
      const progress = { received: 0, total: 0 };
      this.installing.set(id, progress);
      let last = 0;
      for (let i = 0; i < all.length; i++) {
        const { url, integrity } = metas[i]!;
        const tgz = path.join(tmp, `pkg-${i}.tgz`);
        const res = await this.fetchFn(url);
        if (!res.ok || !res.body) throw new Error(t("agentsSrv.downloadFailed", { status: res.status }));
        const size = Number(res.headers.get("content-length") ?? 0);
        // The total grows as each package starts (the native binary, the big one, comes last).
        progress.total = size ? progress.received + size : 0;
        this.changed();
        const counter = new TransformStream<Uint8Array, Uint8Array>({
          transform: (chunk, ctl) => {
            progress.received += chunk.byteLength;
            if (Date.now() - last > 250) {
              last = Date.now();
              this.changed();
            }
            ctl.enqueue(chunk);
          },
        });
        await pipeline(Readable.fromWeb(res.body.pipeThrough(counter) as never), createWriteStream(tgz));
        const hash = createHash("sha512");
        await pipeline(createReadStream(tgz), hash);
        if (`sha512-${hash.digest("base64")}` !== integrity) throw new Error(t("agentsSrv.badIntegrity"));
        await mkdir(all[i]!.to, { recursive: true });
        await tar.x({ file: tgz, cwd: all[i]!.to, strip: 1 });
        await rm(tgz, { force: true });
      }
      const file = await findFile(out, pkg.file);
      if (!file) throw new Error(t("agentsSrv.noFile", { file: pkg.file }));
      if (this.platform !== "win32" && !pkg.runner) await chmod(file, 0o755);
      for (const rel of [...Object.values(pkg.env ?? {}), ...(pkg.executables ?? [])])
        if (!existsSync(path.join(out, rel))) throw new Error(t("agentsSrv.noFile", { file: rel }));
      if (this.platform !== "win32") for (const rel of pkg.executables ?? []) await chmod(path.join(out, rel), 0o755);
      const final = path.join(dir, pkg.version);
      await rm(final, { recursive: true, force: true });
      await rename(out, final);
      const rel = path.relative(out, file);
      await writeFile(path.join(dir, "installed.json"), JSON.stringify({ version: pkg.version, file: rel, runner: pkg.runner, name: pkg.name, env: pkg.env, at: Date.now() }), "utf8");
      // Older versions are removed.
      for (const e of await readdir(dir).catch(() => [] as string[])) if (e !== pkg.version && e !== "installed.json" && !e.startsWith(".download-")) await rm(path.join(dir, e), { recursive: true, force: true }).catch(() => {});
      return (await this.locate(id))!;
    } catch (e) {
      this.errors.set(id, (e as Error).message);
      throw e;
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
      this.installing.delete(id);
      this.changed();
    }
  }

  /** Removes the app's own copy (a system install is left alone). */
  async uninstall(id: AgentId): Promise<void> {
    // Retried: on Windows a process that was just closed keeps its .exe locked for a moment.
    await rm(this.appDir(id), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    this.changed();
  }
}

/** First file named like `rel` (its base name) under `dir`, preferring the exact relative path. */
async function findFile(dir: string, rel: string): Promise<string | null> {
  const exact = path.join(dir, rel);
  if (existsSync(exact)) return exact;
  const base = path.basename(rel);
  const walk = async (d: string, depth: number): Promise<string | null> => {
    if (depth > 4) return null;
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isFile() && e.name === base) return p;
    }
    for (const e of await readdir(d, { withFileTypes: true })) if (e.isDirectory()) {
      const r = await walk(path.join(d, e.name), depth + 1);
      if (r) return r;
    }
    return null;
  };
  const r = await walk(dir, 0);
  return r && (await stat(r)).isFile() ? r : null;
}
