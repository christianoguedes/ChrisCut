#!/usr/bin/env node
/**
 * chriscut — command line for people and AI agents.
 * Run `chriscut help` for the list of commands.
 */
import { readFile, writeFile } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { spawn } from "node:child_process";
import { ProbeCache, probe } from "../core/probe.js";
import { assetIdFor, loadProject, portablePath, probeAssets, projectFileName, saveProject, newProject } from "../core/project-io.js";
import { ensureProxy } from "../core/proxy.js";
import { parseSrt } from "../core/srt.js";
import { ASPECT_SIZES, ProjectValidationError, projectJsonSchema, type Aspect, type ProjectInput } from "../schema/project.js";
import { commandLine, prepareRender, render } from "../render/render.js";
import { resolveTimeline } from "../core/timeline.js";
import { LOUDNESS_TARGET } from "../core/loudness.js";

const HELP = `chriscut — the ChrisCut editing engine

Usage: chriscut <command> [options]

  init <project.chris | folder> [--aspect 9:16|4:5|1:1|16:9] [--fps 30] [--name "..."]
        Creates an empty project with 3 tracks (v1 base, v2 middle, v3 top).
        With a folder (or a name without extension), creates "<name>.chris" in it.
  import <project.chris> <files...>
        Adds files as assets (id made from the file name).
  srt <project.chris> <subtitles.srt>
        Imports the subtitles of an .srt into the project (replacing the current ones).
  validate <project.chris>
        Validates the project and shows duration, clips and warnings.
  probe <file>
        Shows a file's media information (JSON).
  proxy <project.chris>
        Makes the preview proxies of every video in the project.
  render <project.chris> [-o output.mp4] [--draft] [--from s] [--to s] [--keep-temp] [--balanced] [--cpu] [--loudness]
        Renders. --draft uses the ~480p proxies (fast, for checking).
        --from/--to render only a range (in seconds).
        --balanced uses only half the cores, at low priority (the computer stays
        usable); the default is maximum. --cpu encodes on the processor instead of
        the graphics card (by default the card is used when one works).
  snapshot <project.chris> <seconds> [-o frame.png] [--draft]
        Saves a frame of the final video at that instant (to check the edit).
  plan <project.chris> [--draft]
        Shows the ffmpeg command and the filter graph without rendering.
  serve <project.chris> [--port 4800] [--host 127.0.0.1] [--open] [--recursos folder]
        Opens the editor: local server + interface in the browser (http://127.0.0.1:4800).
        --open opens the browser automatically.
        --recursos picks the resources folder (transitions, logos, stings, music);
        default: Documents/ChrisCut/Recursos.
  setup [--port 4801] [--open]
        First-run setup in the browser: AI assistants (download, sign in, keys),
        transcription, performance and folders.
  schema [--out file.json]
        Prints the JSON Schema of the project file (.chris).

The project file is JSON with the .chris extension. Commands also accept the
project folder or an older project.json (it still opens, keeping its name).

Variables: CHRIS_FFMPEG / CHRIS_FFPROBE = path of ffmpeg/ffprobe.
           CHRISCUT_RECURSOS = resources folder. HTTPS_PROXY = proxy for the music catalogs.
`;

function openBrowser(url: string): void {
  const cmd = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true }).on("error", () => {}).unref();
}

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

function bar(f: number, stage: string): void {
  const w = 30;
  const n = Math.round(f * w);
  process.stderr.write(`\r${stage.padEnd(8)} [${"#".repeat(n)}${".".repeat(w - n)}] ${(f * 100).toFixed(0).padStart(3)}%`);
}

async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  const { values: o, positionals: pos } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      aspect: { type: "string" },
      fps: { type: "string" },
      name: { type: "string" },
      output: { type: "string", short: "o" },
      out: { type: "string" },
      draft: { type: "boolean" },
      balanced: { type: "boolean" },
      equilibrado: { type: "boolean" }, // older spelling of --balanced
      cpu: { type: "boolean" },
      "keep-temp": { type: "boolean" },
      // The finished mix at the standard volume (-14 LUFS): one gain, peaks limited.
      loudness: { type: "boolean" },
      port: { type: "string" },
      host: { type: "string" },
      json: { type: "boolean" },
      open: { type: "boolean" },
      from: { type: "string" },
      to: { type: "string" },
      recursos: { type: "string" },
    },
  });

  const need = (i: number, what: string) => pos[i] ?? fail(`missing ${what}. See: chriscut help`);

  switch (cmd) {
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return;

    case "schema": {
      const text = JSON.stringify(projectJsonSchema(), null, 2) + "\n";
      if (o.out) await writeFile(o.out, text);
      else process.stdout.write(text);
      return;
    }

    case "init": {
      let file = path.resolve(need(0, "the project path (e.g. \"My video.chris\")"));
      // A folder (existing, or a name without extension) gets "<folder name>.chris".
      if ((existsSync(file) && statSync(file).isDirectory()) || !path.extname(file)) file = path.join(file, projectFileName(o.name ?? path.basename(file)));
      if (existsSync(file)) fail(`${file} already exists`);
      const aspect = (o.aspect ?? "9:16") as Aspect;
      if (!(aspect in ASPECT_SIZES)) fail(`--aspect must be one of ${Object.keys(ASPECT_SIZES).join(", ")}`);
      // Named after the .chris file ("My video.chris" → "My video"), or the folder of a project.json.
      const name = o.name ?? (path.extname(file).toLowerCase() === ".chris" ? path.basename(file, path.extname(file)) : path.basename(path.dirname(file)));
      await saveProject(file, newProject(name, aspect, o.fps ? Number(o.fps) : 30));
      console.log(`created ${file}`);
      return;
    }

    case "import": {
      const file = need(0, "the project file (.chris)");
      const files = pos.slice(1);
      if (!files.length) fail("give at least one file");
      const lp = await loadProject(file);
      const taken = new Set(lp.project.assets.map((a) => a.id));
      for (const f of files) {
        const info = await probe(f);
        const id = assetIdFor(f, taken);
        taken.add(id);
        lp.project.assets.push({ id, type: info.kind, path: portablePath(lp.dir, f) });
        console.log(
          `+ ${id}  (${info.kind}${info.kind !== "audio" ? ` ${info.width}x${info.height}` : ""}${info.duration ? ` ${info.duration.toFixed(2)}s` : ""})`,
        );
      }
      await saveProject(lp.file, lp.project);
      return;
    }

    case "srt": {
      const file = need(0, "the project file (.chris)");
      const srt = need(1, "the .srt file");
      const lp = await loadProject(file);
      const items = parseSrt(await readFile(srt, "utf8"));
      lp.project.subtitles.items = items;
      lp.project.subtitles.source = portablePath(lp.dir, srt);
      await saveProject(lp.file, lp.project);
      console.log(`${items.length} subtitles imported`);
      return;
    }

    case "probe": {
      console.log(JSON.stringify(await probe(need(0, "the file")), null, 2));
      return;
    }

    case "validate": {
      const lp = await loadProject(need(0, "the project file (.chris)"));
      const media = await probeAssets(lp);
      const tl = resolveTimeline(lp.project, media);
      if (o.json) {
        console.log(JSON.stringify({ ok: true, duration: tl.duration, width: tl.width, height: tl.height, clips: tl.clips.length, warnings: tl.warnings }, null, 2));
        return;
      }
      console.log(`ok — ${tl.width}x${tl.height} @ ${tl.fps}fps, ${tl.duration.toFixed(2)}s, ${tl.clips.length} clips, ${lp.project.subtitles.items.length} subtitles`);
      for (const [id, m] of media) if (m.hdr) console.log(`"${id}" is HDR: converted to SDR (BT.709) in the preview and the render`);
      for (const w of tl.warnings) console.log(`warning: ${w}`);
      return;
    }

    case "proxy": {
      const lp = await loadProject(need(0, "the project file (.chris)"));
      const media = await probeAssets(lp);
      for (const [id, info] of media) {
        if (info.kind !== "video") continue;
        const out = await ensureProxy(lp.dir, info, (p) => bar(p, id.slice(0, 8)));
        process.stderr.write("\n");
        console.log(`${id} → ${path.relative(process.cwd(), out!)}`);
      }
      return;
    }

    case "plan": {
      const lp = await loadProject(need(0, "the project file (.chris)"));
      const { plan, workDir } = await prepareRender(lp, { draft: o.draft, reverseCopies: false });
      console.log(`# run from: ${workDir}\n# (the render writes graph.txt and subs.ass there)\n`);
      console.log(commandLine(plan));
      console.log("\n# graph.txt\n" + plan.filterGraph);
      if (plan.ass) console.log("# subs.ass\n" + plan.ass);
      for (const w of plan.warnings) console.log(`warning: ${w}`);
      return;
    }

    case "render": {
      const lp = await loadProject(need(0, "the project file (.chris)"));
      const t0 = Date.now();
      const r = await render(lp, {
        output: o.output,
        draft: o.draft,
        keepTemp: o["keep-temp"],
        performance: o.balanced || o.equilibrado ? "balanced" : "max",
        acceleration: o.cpu ? "cpu" : "gpu",
        range: o.from || o.to ? { start: Number(o.from ?? 0), end: Number(o.to ?? Infinity) } : undefined,
        // --loudness: the finished mix at the standard volume (-14 LUFS).
        ...(o.loudness ? { loudness: LOUDNESS_TARGET } : {}),
        probeCache: new ProbeCache(),
        onProgress: (p, stage) => bar(p, stage),
      });
      process.stderr.write("\n");
      for (const w of r.warnings) console.log(`warning: ${w}`);
      if (r.loudness && r.loudness.final !== null) console.log(`volume: ${r.loudness.measured ?? "silence"} LUFS -> ${r.loudness.final} LUFS (${r.loudness.gain >= 0 ? "+" : ""}${r.loudness.gain} dB)`);
      if (r.encoder !== "libx264") console.log(`encoded on the graphics card (${r.encoder})`);
      console.log(`✔ ${r.output}  (${r.width}x${r.height}, ${r.duration.toFixed(2)}s, in ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      return;
    }

    case "snapshot": {
      const lp = await loadProject(need(0, "the project file (.chris)"));
      const t = Number(need(1, "the instant in seconds"));
      if (!Number.isFinite(t) || t < 0) fail("invalid instant");
      const r = await render(lp, { output: o.output, draft: o.draft, still: true, range: { start: t, end: t + 1 }, probeCache: new ProbeCache() });
      for (const w of r.warnings) console.log(`warning: ${w}`);
      console.log(`✔ ${r.output}`);
      return;
    }

    case "serve": {
      const { startServer } = await import("../server/server.js");
      const file = need(0, "the project file (.chris)");
      const srv = await startServer({ projectFile: file, port: Number(o.port ?? 4800), host: o.host ?? "127.0.0.1", recursosDir: o.recursos });
      if (o.open) openBrowser(srv.url);
      return;
    }

    case "setup": {
      const { startSetupServer } = await import("../server/setup-server.js");
      const { UserSettings } = await import("../server/settings.js");
      const srv = await startSetupServer({ settings: await new UserSettings().load(), port: Number(o.port ?? 4801), openExternal: openBrowser });
      console.log(`First-run setup: ${srv.url}/onboarding.html`);
      if (o.open) openBrowser(`${srv.url}/onboarding.html`);
      return;
    }

    default:
      fail(`unknown command "${cmd}". See: chriscut help`);
  }
}

main(process.argv.slice(2)).catch((e: unknown) => {
  if (e instanceof ProjectValidationError) fail(e.message);
  fail(`error: ${(e as Error).message}`);
});
