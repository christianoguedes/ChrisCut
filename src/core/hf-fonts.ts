/**
 * The fonts of a HyperFrames animation shown live.
 *
 * A render embeds the fonts the composition asks for (HyperFrames' own step:
 * the families it ships, else Google Fonts, else the computer's). The live
 * page had only what the computer has, so a title in Poppins turned into
 * Helvetica as soon as its text was edited in the inspector. `liveFontCss` runs
 * that same step (`injectDeterministicFontFaces`, from the bundled package, so
 * the same version as the render) and gives back its `@font-face` rules, which
 * the live page loads as a stylesheet (server: /hf/_fonts/…).
 *
 * It runs in a process of its own (about 0.3 s): the desktop app's server is
 * its main process, and loading the package there would hold the window. The
 * result is kept by what decides the fonts, in memory and in
 * `.chris-cache/hyperframes/fonts`.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { getHyperframesRunner } from "./hyperframes.js";
import { resolveInside } from "./hf-live.js";
import { unpackedPath } from "./unpacked.js";

const require = createRequire(import.meta.url);

/** Google Fonts are asked only for the characters of the page; a text typed later may use any of these. */
const LATIN = Array.from({ length: 0x180 - 0x20 }, (_, i) => String.fromCharCode(0x20 + i)).filter((c) => !/[\u007f-\u00a0<>&"'`]/.test(c)).join("");
/** Longest wait for the fonts (no network): the page shows without them, and the next load asks again. */
const TIMEOUT_MS = 12_000;
/** A result with a family missing (no network) is asked again after this. */
const RETRY_MS = 60_000;

/** The step itself, in the child. `CHRISCUT_HF_FONTS=offline`: only the families that ship with the package. */
const CHILD = `
const { pathToFileURL } = require("node:url");
let html = "";
process.stdin.setEncoding("utf8").on("data", (d) => (html += d)).on("end", async () => {
  try {
    const m = await import(pathToFileURL(process.argv[1]).href);
    let missing = false;
    const quiet = () => {};
    const off = process.env.CHRISCUT_HF_FONTS === "offline";
    const out = await m.injectDeterministicFontFaces(html, {
      failClosedFontFetch: false,
      logger: { info: quiet, debug: quiet, warn: () => (missing = true), error: () => (missing = true) },
      fontFetchRetryPolicy: { maxElapsedMs: 5000 },
      ...(off ? { fetchImpl: async () => { throw new TypeError("offline"); }, allowSystemFontCapture: false } : {}),
    });
    const css = /<style[^>]*data-hyperframes-deterministic-fonts[^>]*>([\\s\\S]*?)<\\/style>/.exec(out);
    process.stdout.write(JSON.stringify({ css: css ? css[1] : "", missing }));
  } catch (e) {
    process.stderr.write(String((e && e.message) || e));
    process.exitCode = 1;
  }
});`;

let moduleFile: string | null | undefined;
/** The package's font step (its file name carries a build hash); null when this version has none. */
function fontModule(): string | null {
  if (moduleFile !== undefined) return moduleFile;
  try {
    const dist = unpackedPath(path.join(path.dirname(require.resolve("hyperframes/package.json")), "dist"));
    const name = readdirSync(dist).find((f) => /^deterministicFonts-.*\.js$/.test(f));
    moduleFile = name ? path.join(dist, name) : null;
  } catch {
    moduleFile = null;
  }
  return moduleFile;
}

/** The composition's HTML plus the styles of the local files it loads (stylesheets, sub-compositions). */
async function withLinked(html: string, root: string, base = root, depth = 0): Promise<string> {
  if (depth > 2) return "";
  let out = html;
  const refs = [
    ...[...html.matchAll(/<link\b[^>]*>/gi)].filter((m) => /stylesheet/i.test(m[0])).map((m) => /\bhref\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1]),
    ...[...html.matchAll(/\bdata-composition-src\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]),
  ];
  for (const ref of refs) {
    if (!ref || /^(?:[a-z]+:|\/|#)/i.test(ref)) continue;
    const rel = path.relative(root, path.resolve(base, decodeURI(ref.split(/[?#]/)[0])));
    const file = resolveInside(root, rel.split(path.sep));
    if (!file || !existsSync(file)) continue;
    const text = await readFile(file, "utf8").catch(() => "");
    out += /\.html?$/i.test(file) ? await withLinked(text, root, path.dirname(file), depth + 1) : `<style>${text}</style>`;
  }
  return out;
}

/** What decides the fonts: the lines that name one (or a CSS variable, which may) and the characters beyond Latin. */
function fontKey(html: string, extra: string): string {
  const lines = [...new Set(html.split(/\r?\n/).filter((l) => /font|--/i.test(l)).map((l) => l.trim()))];
  return createHash("sha1").update(`1|${path.basename(fontModule() ?? "")}|${process.env.CHRISCUT_HF_FONTS ?? ""}|${lines.join("\n")}|${extra}`).digest("hex").slice(0, 20);
}

const beyondLatin = (s: string) => [...new Set([...s].filter((c) => c.codePointAt(0)! >= 0x180))].sort().join("");

interface Kept {
  css: Promise<string>;
  /** Asked again after this. */
  until: number;
  /** What an earlier try got: given at once while a new one runs. */
  before?: string;
}
const kept = new Map<string, Kept>();

function run(module: string, html: string): Promise<{ css: string; missing: boolean }> {
  const r = getHyperframesRunner();
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...r?.env };
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
    const p = spawn(r?.command ?? process.execPath, ["-e", CHILD, module], { env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), TIMEOUT_MS);
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => (err = (err + d.toString()).slice(-500)));
    p.on("error", reject);
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(err || `fonts: ${code}`));
      try {
        resolve(JSON.parse(Buffer.concat(out).toString("utf8")) as { css: string; missing: boolean });
      } catch (e) {
        reject(e as Error);
      }
    });
    p.stdin.on("error", () => {});
    p.stdin.end(html);
  });
}

/** The `@font-face` rules the render would embed in the composition at `entry`; "" when there are none, or they cannot be had. */
export async function liveFontCss(entry: string, cacheDir: string, texts = ""): Promise<string> {
  const module = fontModule();
  if (!module) return "";
  const html = await withLinked(await readFile(entry, "utf8"), path.dirname(entry));
  if (!/font/i.test(html)) return "";
  const extra = beyondLatin(html + texts);
  const key = fontKey(html, extra);
  const had = kept.get(key);
  if (had && had.until > Date.now()) return had.before ?? had.css;
  const file = path.join(cacheDir, `${key}.css`);
  const before = had && (await had.css);
  const mine: Kept = { css: Promise.resolve(""), until: Infinity, before };
  mine.css = (async () => {
    if (existsSync(file)) return readFile(file, "utf8");
    try {
      const r = await run(module, `${html}<p>${LATIN}${extra}</p>`);
      if (r.missing) mine.until = Date.now() + RETRY_MS;
      else {
        await mkdir(cacheDir, { recursive: true });
        const tmp = `${file}.${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
        await writeFile(tmp, r.css, "utf8");
        await rename(tmp, file);
      }
      delete mine.before;
      return r.css;
    } catch {
      // The page shows with the computer's fonts, as before.
      mine.until = Date.now() + RETRY_MS;
      return before ?? "";
    }
  })();
  kept.set(key, mine);
  if (kept.size > 40) kept.delete(kept.keys().next().value!);
  return before ?? mine.css;
}
