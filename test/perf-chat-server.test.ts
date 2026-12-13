/**
 * Server work the assistant and the snapshots repeat: the custom caption
 * animation's file is not read again for every snapshot while nothing changed
 * it, and the script tools do not read and parse every transcript again at
 * each call. Counted by calls (never timed); what changes on disk still shows.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { readCustomCaption } from "../src/core/caption-custom-file.js";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { Transcripts } from "../src/server/transcribe.js";
import type { ProjectSnapshot } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

// The real function, counted.
vi.mock("../src/core/caption-custom-file.js", async (original) => {
  const m = await original<typeof import("../src/core/caption-custom-file.js")>();
  return { ...m, readCustomCaption: vi.fn(m.readCustomCaption) };
});

const LIFT = `function draw(w, u) {
  return w.current ? { y: -60, color: "#FFFFFF" } : {};
}
`;
const DROP = `function draw(w, u) {
  return w.current ? { y: 40, color: "#FFFF00" } : {};
}
`;
const RISE = `function draw(w, u) {
  return w.current ? { y: -20, color: "#00FFFF" } : {};
}
`;

const TEXTS = ["Olá", "pessoal", "hoje", "vamos", "falar"];
function transcript(texts: string[]): Transcript {
  return {
    assetId: "fala",
    language: "pt",
    duration: 4,
    model: "test",
    createdAt: "2026-01-01T00:00:00Z",
    words: texts.map((text, i) => ({ id: i, text, start: 0.3 + i * 0.5, end: 0.7 + i * 0.5, type: "word" as const })),
  };
}

const agent = fakeAgent();
let dir: string;
let srv: RunningServer;
let bundleFile: string;
let animationFile: string;

const snap = async () => (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
/** One message to the assistant; the tools' replies of that request. */
const chat = async (text: string) => {
  const n = agent.results.length;
  await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  await expect.poll(() => agent.results.length, { timeout: 20000 }).toBe(n + 1);
  await expect.poll(async () => ((await (await fetch(srv.url + "/api/chat")).json()) as { busy: boolean }).busy, { timeout: 20000 }).toBe(false);
  return agent.results[n]!.map((r) => (r.result as { content: { text: string }[] }).content[0]!.text);
};

beforeAll(async () => {
  dir = await freshDir("perf-chat-server");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  for (const name of ["fala", "outra"])
    await runFfmpeg([
      "-f", "lavfi", "-i", "color=c=0x336699:s=320x180:r=30:d=4",
      "-f", "lavfi", "-i", "sine=f=330:d=4:sample_rate=48000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      path.join(media, `${name}.mp4`),
    ]);
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  bundleFile = path.join(cache, "fala.json");
  await writeFile(bundleFile, JSON.stringify({ transcript: transcript(TEXTS), analysis: null }));
  await mkdir(path.join(dir, "animations", "captions"), { recursive: true });
  animationFile = path.join(dir, "animations", "captions", "lift.js");
  await writeFile(animationFile, LIFT);
  const file = path.join(dir, "Perf.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "outra", type: "video", path: "media/outra.mp4" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 4 },
        { id: "c2", asset: "outra", track: "v1", start: 4, in: 0, out: 2 },
      ],
      subtitles: { style: { animation: "custom", custom: { name: "Lift", path: "animations/captions/lift.js" } }, items: [] },
    }),
  );
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, agentQuery: agent.query, agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }) });
});

afterAll(async () => {
  await srv?.close();
});

describe("the custom caption animation in the snapshot", () => {
  const reads = () => vi.mocked(readCustomCaption).mock.calls.length;

  it("is read once for a version of the project, not once per snapshot", async () => {
    expect((await snap()).captionAnimation).toEqual({ path: "animations/captions/lift.js", code: LIFT });
    const before = reads();
    for (let i = 0; i < 5; i++) expect((await snap()).captionAnimation?.code).toBe(LIFT);
    expect(reads()).toBe(before);
  });

  it("a change of the file on disk shows (the folder is watched)", async () => {
    await writeFile(animationFile, DROP);
    await expect.poll(async () => (await snap()).captionAnimation?.code, { timeout: 10000 }).toBe(DROP);
    const before = reads();
    expect((await snap()).captionAnimation?.code).toBe(DROP);
    expect(reads()).toBe(before);
  });

  it("a file written through the server shows in the very next snapshot", async () => {
    const r = await fetch(srv.url + "/api/caption-animation", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Lift", code: RISE }) });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { custom: { path: string } }).custom.path).toBe("animations/captions/lift.js");
    expect((await snap()).captionAnimation?.code).toBe(RISE);
  });

  it("a file that is gone is reported, and found again when it comes back", async () => {
    const { rm } = await import("node:fs/promises");
    await rm(animationFile);
    await expect.poll(async () => (await snap()).captionAnimation?.error ?? "", { timeout: 10000 }).not.toBe("");
    expect((await snap()).captionAnimation?.code).toBeUndefined();
    await writeFile(animationFile, LIFT);
    await expect.poll(async () => (await snap()).captionAnimation?.code, { timeout: 10000 }).toBe(LIFT);
  });
});

describe("the script tools' transcripts", () => {
  it("are read once, however many times the assistant reads the script; a transcript rewritten on disk is read again", async () => {
    const read = vi.spyOn(Transcripts.prototype, "read");
    agent.script.push([{ tools: [{ name: "get_script", input: {} }, { name: "get_script", input: {} }, { name: "get_script", input: {} }] }, { text: "ok" }]);
    const first = await chat("read the script");
    expect(first).toHaveLength(3);
    for (const s of first) expect(s).toContain("pessoal");
    expect(first[1]).toBe(first[0]);
    // The two files on the timeline, once each (one has no transcript: that answer is kept too).
    expect(read.mock.calls.map((c) => c[0]).sort()).toEqual(["fala", "outra"]);

    agent.script.push([{ tools: [{ name: "get_script", input: {} }] }, { text: "ok" }]);
    await chat("again");
    expect(read).toHaveBeenCalledTimes(2);

    // Transcribed again: another file on disk, read again.
    await writeFile(bundleFile, JSON.stringify({ transcript: transcript(["Olá", "gente", "hoje", "vamos", "falar", "mais"]), analysis: null }));
    agent.script.push([{ tools: [{ name: "get_script", input: {} }, { name: "get_script", input: {} }] }, { text: "ok" }]);
    const again = await chat("and now");
    expect(again[0]).toContain("gente");
    expect(again[0]).not.toContain("pessoal");
    expect(again[1]).toBe(again[0]);
    expect(read.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(["fala"]));
    expect(read.mock.calls.filter((c) => c[0] === "fala")).toHaveLength(2);
    expect(read.mock.calls.filter((c) => c[0] === "outra")).toHaveLength(1);
    read.mockRestore();
  });
});
