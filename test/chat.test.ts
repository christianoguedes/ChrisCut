/**
 * Chat with Claude Code: the server routes, the panel, the editor tools, the
 * permission brake and the memories, with a scripted fake agent in place of
 * the CLI (no network, no account needed).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { applyPatch, CHAT_MODELS, deletedPaths, matchModels, needsApproval, sequenceLines } from "../src/server/chat.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ChatItem, ChatSessionInfo, ChatState, MemoryView } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";
import { t, tn } from "../src/i18n/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const agent = fakeAgent();
let loggedIn = true;

let srv: RunningServer;
let dir: string;
let browser: Browser;
let page: Page;
const errors: string[] = [];
let firstUsers = 0;

beforeAll(async () => {
  dir = await freshDir("chat");
  const file = await makeSample(dir, { long: false });
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    agentQuery: agent.query,
    agentAuthStatus: async () => ({ loggedIn, authMethod: "claude.ai" }),
  });
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
  page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "1"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

const chatState = async () => (await (await fetch(srv.url + "/api/chat")).json()) as ChatState;
const post = (url: string, body: unknown) => fetch(srv.url + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const idle = async () => {
  for (let i = 0; i < 300; i++) {
    if (!(await chatState()).busy) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("chat still busy");
};

describe("applyPatch", () => {
  it("replace / add / remove with JSON Pointer", () => {
    const doc = { a: [1, 2], b: { c: 1, "x/y": 2 } };
    expect(applyPatch(doc, [{ op: "replace", path: "/a/1", value: 5 }])).toEqual({ a: [1, 5], b: { c: 1, "x/y": 2 } });
    expect(applyPatch(doc, [{ op: "add", path: "/a/-", value: 3 }, { op: "remove", path: "/b/x~1y" }])).toEqual({ a: [1, 2, 3], b: { c: 1 } });
    expect(() => applyPatch(doc, [{ op: "replace", path: "/nope/1", value: 1 }])).toThrow(/does not exist/);
    expect(doc.a).toEqual([1, 2]); // the input is not modified
  });
});

describe("needsApproval", () => {
  const allowed = [path.resolve("/proj"), path.resolve("/recursos")];
  it("the open sequence reaches the assistant: engine, file, frame and the selected element (with its code line)", () => {
    expect(sequenceLines(undefined)).toEqual([]);
    const lines = sequenceLines({
      clipId: "c7", assetId: "card", engine: "remotion", file: "animacoes/card/src/index.ts", time: 1.5, frame: 45, fps: 30,
      element: { id: "seq-0", label: "Title", tag: "Sequence", start: 0.5, duration: 2, keyframe: 1, code: { file: "src/Card.tsx", line: 12, column: 4 } },
    });
    expect(lines[0]).toContain('the Remotion animation of clip "c7"');
    expect(lines[1]).toBe("sequence playhead: 1.500 s of the composition (frame 45 at 30 fps)");
    expect(lines[2]).toBe('element selected in the sequence: "Title", <Sequence>, id "seq-0", 0.500–2.500 s, keyframe at 1.000 s selected, code src/Card.tsx:12');
  });

  it("asks before deleting or touching files outside the project", () => {
    expect(needsApproval("mcp__editor__patch_project", {}, allowed)).toBeNull();
    expect(needsApproval("Read", { file_path: "/etc/passwd" }, allowed)).toBeNull();
    expect(needsApproval("Write", { file_path: path.resolve("/proj/animacoes/a/index.html") }, allowed)).toBeNull();
    expect(needsApproval("Write", { file_path: path.resolve("/outro/x.txt") }, allowed)).toMatch(/outside the project folder/);
    expect(needsApproval("Bash", { command: "hyperframes render animacoes/a" }, allowed)).toBeNull();
    expect(needsApproval("Bash", { command: "rm -rf animacoes" }, allowed)).toMatch(/deletes files/);
    expect(needsApproval("PowerShell", { command: "Remove-Item x.mp4" }, allowed)).toMatch(/deletes files/);
    expect(needsApproval("Bash", { command: "cp a b" }, allowed, path.resolve("/outro/b"))).toMatch(/outside the project folder/);
  });

  it("deleting inside an animation's folder (kept before the turn) is not asked; the folder itself, around it or what cannot be read is", () => {
    const proj = path.resolve("/proj");
    const safe = [path.join(proj, "animacoes", "azeitona")];
    const ask = (command: string) => needsApproval("Bash", { command }, allowed, undefined, safe, proj);
    expect(ask("rm -f animacoes/azeitona/old.html animacoes/azeitona/frames/*.png")).toBeNull();
    expect(ask(`rm -rf "${path.join(proj, "animacoes", "azeitona", "tmp")}" 2>/dev/null && ls`)).toBeNull();
    expect(ask("cd animacoes/azeitona && rm -rf build lib/old.js")).toBeNull();
    expect(ask("find animacoes/azeitona/snap -name '*.png' -delete")).toBeNull();
    expect(ask("rm -f animacoes/azeitona/frame-*.png")).toBeNull();
    expect(needsApproval("PowerShell", { command: "Remove-Item -Recurse -Force animacoes/azeitona/old" }, allowed, undefined, safe, proj)).toBeNull();
    // The whole animation, the folder of all animations, another one, the project: asked.
    expect(ask("rm -rf animacoes/azeitona")).toMatch(/deletes files/);
    expect(ask("rm -rf animacoes/azeitona/*")).toBeNull();
    expect(ask("rm -rf animacoes/*")).toMatch(/deletes files/);
    expect(ask("rm -rf animacoes/outra/x.html")).toMatch(/deletes files/);
    expect(ask("rm animacoes/azeitona/a.html ../fora.txt")).toMatch(/deletes files/);
    expect(ask("rm -rf animacoes/azeitona/../../x")).toMatch(/deletes files/);
    // What cannot be read for sure: asked.
    expect(ask("rm -rf $DIR/x")).toMatch(/deletes files/);
    expect(ask("rm -rf `pwd`/x")).toMatch(/deletes files/);
    expect(ask("rm -rf ~/x")).toMatch(/deletes files/);
    expect(ask("git clean -fdx animacoes/azeitona")).toMatch(/deletes files/);
    expect(ask("find animacoes/azeitona -exec rm {} \\;")).toMatch(/deletes files/);
    // Without folders kept (no turn running), every delete is asked.
    expect(needsApproval("Bash", { command: "rm animacoes/azeitona/a.html" }, allowed, undefined, [], proj)).toMatch(/deletes files/);
    expect(deletedPaths("rm -f a b; rmdir c", proj)).toEqual([path.join(proj, "a"), path.join(proj, "b"), path.join(proj, "c")]);
  });
});

describe("chat in the editor", () => {
  it("shows the panel with the model and effort choices", async () => {
    await page.waitForSelector(".chat .chat-model option", { state: "attached" });
    const models = await page.locator(".chat-model option").allTextContents();
    // The assistant's name is in the picker beside it: the models are named without it (never cut short by the narrow field).
    expect(models).toContain("Opus 5.5");
    expect(models.some((m) => m.startsWith("Claude"))).toBe(false);
    expect(await page.locator(".chat-effort option").count()).toBe(5);
    await page.selectOption(".chat-model", "claude-sonnet-5-5");
    await page.selectOption(".chat-effort", "high");
    await expect.poll(async () => (await chatState()).model).toBe("claude-sonnet-5-5");
    // (its own request, sent after the model's: the state may still be the model's answer)
    await expect.poll(async () => (await chatState()).effort).toBe("high");
  });

  it("a message carries the exact time and what is on screen; the agent edits through tools and takes a screenshot", async () => {
    agent.script.push([
      {
        thinking: "Preciso de um dissolve no corte em 2 s.",
        text: "Vou colocar o dissolve.",
        tools: [{ name: "patch_project", input: { ops: [{ op: "add", path: "/clips/1/transitionIn", value: { type: "dissolve", duration: 0.5 } }] } }],
      },
      { tools: [{ name: "screenshot", input: { at: "cursor" } }] },
      { text: "Pronto: **cross dissolve** de 0,5 s entre `c1` e `c2`." },
    ]);
    await page.evaluate(() => window.chrisCut.seek(2));
    await page.click('[data-clip="c2"]', { position: { x: 20, y: 10 } });
    await page.fill(".chat textarea", "põe um dissolve aqui");
    await page.press(".chat textarea", "Enter");
    await page.waitForSelector(".msg.assistant b", { timeout: 20000 });
    await idle();

    // The edit reached the project file and the editor (as an undoable step).
    const onDisk = JSON.parse(await readFile(path.join(dir, "Exemplo.chris"), "utf8"));
    expect(onDisk.clips[1].transitionIn).toEqual({ type: "dissolve", duration: 0.5 });
    await expect.poll(() => page.locator('[data-trans="c2:in"]').count()).toBe(1);

    // What the agent received: the moment in the prompt, the editor's tools, the model and effort chosen.
    const call = agent.calls[0];
    expect(call.prompt).toContain("<editor>");
    expect(call.prompt).toContain("time: 00:02.000");
    expect(call.prompt).toMatch(/on screen \(top to bottom\):\n- clip "logo1", image "logo"[^\n]*\n- clip "t1"[^\n]*chroma key\n- clip "c3"[^\n]*\n- clip "c2", video "bruto", track "Base", 2–4 s, shows 2 s of the file/);
    expect(call.prompt).toContain("subtitle 1 (1.63–2.47 s)");
    expect(call.prompt).toContain("põe um dissolve aqui");
    // What is selected and the active track, so "this clip" / "on this layer" make sense.
    expect(call.prompt).toMatch(/selection: clip "c2" \(video "[^"]*bruto[^"]*", track "v1" \(Base\), layer 3 of 3 counting from the bottom, 2\.000–4\.000 s\)/);
    expect(call.prompt).toMatch(/active track: "v1" \(Base\)/);
    expect(call.options).toMatchObject({ model: "claude-sonnet-5-5", effort: "high", cwd: dir, permissionMode: "default" });
    expect(Object.keys(call.options.mcpServers ?? {})).toEqual(["editor"]);
    const sys = call.options.systemPrompt as { append: string };
    expect(sys.append).toContain("Project file manual (.chris)");
    // The names the assistant gives to what the person reads in the editor (a new track) follow the app's language.
    expect(sys.append).toMatch(/Answer the user in English.*What you name for the person to read in the editor \(a new track, a saved style, an option\) is named in English too/s);
    expect(sys.append).toContain(`Edit file: ${path.join(dir, "Exemplo.chris")} (a .chris file is plain UTF-8 JSON`);
    expect(sys.append).toContain(path.join(dir, "memory.md"));
    const shot = agent.results[0][1].result as { content: { type: string; text?: string }[] };
    expect(shot.content[0].type, shot.content[0].text).toBe("image");
    expect(shot.content.at(-1)!.text).toContain("Frame at 2.000 s");

    // What the user sees.
    const st = await chatState();
    expect(st.items.map((i) => i.kind)).toEqual(["user", "thinking", "assistant", "tool", "tool", "assistant"]);
    expect(await page.locator(".msg.tool.ok").count()).toBe(2);
    expect(await page.locator(".msg.tool img").count()).toBe(1);
    expect(await page.locator(".msg.assistant").last().innerHTML()).toContain("<code>c1</code>");
    // Tools in a row fold into the last one; "+1 earlier step" opens the run in order, and closes it.
    const toggle = page.locator(".tool-run-toggle");
    expect(await toggle.textContent()).toBe(tn("chat.steps", 1));
    expect(await page.locator(".msg.tool:visible").count()).toBe(1);
    await toggle.click();
    expect(await page.locator(".msg.tool:visible").count()).toBe(2);
    expect(await page.locator(".tool-run-toggle").textContent()).toBe(t("chat.stepsHide"));
    await page.locator(".tool-run-toggle").click();
    expect(await page.locator(".msg.tool:visible").count()).toBe(1);

    // Undo from the editor (focus out of the chat box, as after a click on the timeline).
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Control+z");
    await expect.poll(() => page.locator('[data-trans="c2:in"]').count()).toBe(0);
  });

  it("the marked range goes with the message, and shows above the box and on the bubble", async () => {
    const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const seek = (time: number) => page.evaluate((x) => window.chrisCut.seek(x), time);
    const ask = async (text: string) => {
      agent.script.push([{ text: "ok" }]);
      await page.fill(".chat textarea", text);
      await page.press(".chat textarea", "Enter");
      await expect.poll(async () => (await chatState()).items.some((i) => i.kind === "user" && i.text === text)).toBe(true);
      await idle();
      return agent.calls.at(-1)!.prompt;
    };
    const chip = page.locator(".chat-range");
    const bubble = page.locator(".msg.user").last();
    await blur();
    expect(await chip.isVisible()).toBe(false);
    await seek(1);
    await page.keyboard.press("i");
    await seek(3);
    await page.keyboard.press("o");
    await seek(2);
    expect(await chip.textContent()).toBe("00:01:00 → 00:03:00");
    expect(await chip.isVisible()).toBe(true);
    const marked = await ask("o que é dito aqui?");
    for (const line of ["time: 00:02.000", "marked range: 00:01.000 → 00:03.000", "the time above is inside the marked range"]) expect(marked).toContain(line);
    await expect.poll(() => bubble.locator(".range-tag").textContent()).toBe("00:01:00 → 00:03:00");

    // Another range, pulled with the playhead's right ear: the message has what is on the timeline when it is sent.
    await blur();
    const ear = await page.locator(".tl-ear.out").boundingBox();
    const end = await page.locator('[data-clip="c2"]').boundingBox();
    await page.mouse.move(ear!.x + ear!.width / 2, ear!.y + ear!.height / 2);
    await page.mouse.down();
    await page.mouse.move(end!.x + end!.width, ear!.y + ear!.height / 2, { steps: 6 });
    await page.mouse.up();
    expect(await ask("e agora este?")).toContain("marked range: 00:02.000 → 00:04.000");

    await blur();
    await page.keyboard.press("Control+Shift+x");
    expect(await chip.isVisible()).toBe(false);
    expect(await ask("sem marca")).toContain("marked range: none");
    await expect.poll(() => bubble.textContent()).toContain("sem marca");
    expect(await bubble.locator(".range-tag").count()).toBe(0);

    // The tag is kept with the conversation.
    await page.reload();
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await expect.poll(() => page.locator(".range-tag").allTextContents()).toEqual(["00:01:00 → 00:03:00", "00:02:00 → 00:04:00"]);
  });

  it("sent while it plays: the time is where the video is", async () => {
    agent.script.push([{ text: "ok" }]);
    await page.fill(".chat textarea", "tocando");
    await page.evaluate(() => window.chrisCut.seek(0));
    await page.locator("#play").click();
    await page.waitForFunction(() => window.chrisCut.state().time > 0.5);
    await page.press(".chat textarea", "Enter");
    const now = await page.evaluate(() => window.chrisCut.state().time);
    await page.evaluate(() => window.chrisCut.engine.pause());
    await expect.poll(async () => (await chatState()).items.some((i) => i.kind === "user" && i.text === "tocando")).toBe(true);
    await idle();
    const sent = Number(agent.calls.at(-1)!.prompt.match(/time: [\d:.]+ \(([\d.]+) s/)![1]);
    expect(sent).toBeGreaterThan(0.4);
    expect(Math.abs(sent - now)).toBeLessThan(1);
  });

  it("the next message continues the same Claude Code session", async () => {
    agent.script.push([{ text: "ok" }]);
    await post("/api/chat", { text: "e agora?" });
    await idle();
    expect(agent.calls.at(-1)!.options.resume).toBe("sess-1");
  });

  it("screenshot by phrase finds the moment in the subtitles", async () => {
    // Edited in the editor, like the user would (an outside PUT would race with the page's own saves).
    await page.evaluate(async () => {
      const p = structuredClone(window.chrisCut.store.project);
      p.subtitles.items = [{ start: 1, end: 3, text: "A universidade transforma a nossa região" }];
      window.chrisCut.store.apply(p);
      await window.chrisCut.store.flush();
    });
    agent.script.push([{ tools: [{ name: "screenshot", input: { phrase: "nossa regiao" } }, { name: "screenshot", input: { phrase: "não existe" } }] }, { text: "visto" }]);
    await post("/api/chat", { text: "confere a legenda" });
    await idle();
    const [found, missing] = agent.results.at(-1)!.map((r) => r.result as { content: { type: string; text?: string }[]; isError?: boolean });
    const tt = Number(found.content.at(-1)!.text!.match(/Frame at ([\d.]+) s/)![1]);
    expect(tt).toBeGreaterThan(2);
    expect(tt).toBeLessThan(3);
    expect(found.content.at(-1)!.text).toContain('subtitle 0 (1–3 s): "A universidade transforma a nossa região"');
    expect(missing.isError).toBe(true);
  });

  it("screenshot by frame number uses the project fps", async () => {
    agent.script.push([{ tools: [{ name: "screenshot", input: { frame: 45 } }] }, { text: "visto" }]);
    await post("/api/chat", { text: "mostra o quadro 45" });
    await idle();
    const r = agent.results.at(-1)![0].result as { content: { type: string; text?: string }[] };
    const fps = await page.evaluate(() => window.chrisCut.store.project.format.fps);
    expect(Number(r.content.at(-1)!.text!.match(/Frame at ([\d.]+) s/)![1])).toBeCloseTo(45 / fps, 3);
  });

  it("deleting files asks the user first: Negar and Permitir", async () => {
    agent.script.push([{ text: "Vou limpar.", tools: [{ name: "Bash", input: { command: "rm -rf renders" } }] }, { text: "Certo, não apaguei." }]);
    await page.fill(".chat textarea", "limpa os renders");
    await page.press(".chat textarea", "Enter");
    await page.waitForSelector(".msg.permission.pending");
    expect(await page.locator(".msg.permission pre").textContent()).toContain("rm -rf renders");
    await page.click(`.msg.permission button:has-text('${t("chat.deny")}')`);
    await idle();
    expect(agent.results.at(-1)![0].result).toHaveProperty("denied");
    expect(await page.locator(".msg.permission.denied").count()).toBe(1);

    agent.script.push([{ tools: [{ name: "Bash", input: { command: "rm old.mp4" } }, { name: "Bash", input: { command: "ffmpeg -version" } }] }, { text: "feito" }]);
    await page.fill(".chat textarea", "pode apagar o old.mp4");
    await page.press(".chat textarea", "Enter");
    await page.waitForSelector(".msg.permission.pending");
    await page.click(`.msg.permission.pending button:has-text('${t("chat.allow")}')`);
    await idle();
    // The harmless command did not ask.
    expect(agent.results.at(-1)!.map((r) => r.result)).toEqual([{ allowed: true }, { allowed: true }]);
    expect(await page.locator(".msg.permission.allowed").count()).toBe(1);
  });

  it("the assistant's questions (AskUserQuestion) wait for the person's choice", async () => {
    const questions = [
      { question: "Qual estilo?", header: "Estilo", multiSelect: false, options: [{ label: "3D realista", description: "three.js" }, { label: "2D", description: "SVG" }] },
      { question: "Quais cores?", header: "Cores", multiSelect: true, options: [{ label: "Azul", description: "" }, { label: "Verde", description: "" }] },
    ];
    agent.script.push([{ tools: [{ name: "AskUserQuestion", input: { questions } }] }, { text: "Combinado." }]);
    await page.fill(".chat textarea", "faz uma animação");
    await page.press(".chat textarea", "Enter");
    await page.waitForSelector(".msg.question.pending");
    // Nothing goes back until the person answers.
    expect(await page.locator('.msg.question [data-act="answer"]').isDisabled()).toBe(true);
    await page.click('.msg.question .q-opt:has-text("2D")');
    await page.click('.msg.question .q-opt:has-text("Azul")');
    await page.click('.msg.question .q-opt:has-text("Verde")');
    await page.click('.msg.question [data-act="answer"]');
    await idle();
    expect(agent.results.at(-1)![0].result).toEqual({ allowed: true, answers: { "Qual estilo?": "2D", "Quais cores?": "Azul, Verde" } });
    expect(await page.locator(".msg.question.answered").count()).toBe(1);

    // Skipped: the assistant reads "[No preference]" and chooses.
    agent.script.push([{ tools: [{ name: "AskUserQuestion", input: { questions: questions.slice(0, 1) } }] }, { text: "Escolhi." }]);
    await post("/api/chat", { text: "outra" });
    await page.waitForSelector(".msg.question.pending");
    await page.click('.msg.question [data-act="skip"]');
    await idle();
    expect(agent.results.at(-1)![0].result).toEqual({ allowed: true, answers: { "Qual estilo?": "[No preference]" } });
  });

  it("messages: Ctrl+C copies selected text, ↑ brings back what was sent, the reuse button writes it again", async () => {
    agent.script.push([{ text: "Resposta para copiar." }]);
    await page.fill(".chat textarea", "primeira mensagem");
    await page.press(".chat textarea", "Enter");
    await idle();
    // Selected text in an answer: Ctrl+C is the browser's copy (not the timeline's clip copy).
    await page.evaluate(() => {
      (window as unknown as { copied: number }).copied = 0;
      document.addEventListener("copy", () => (window as unknown as { copied: number }).copied++);
      const el = [...document.querySelectorAll(".msg.assistant")].pop()!;
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      const r = document.createRange();
      r.selectNodeContents(el.querySelector("p") ?? el);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
    });
    await page.keyboard.press("Control+c");
    expect(await page.evaluate(() => (window as unknown as { copied: number }).copied)).toBe(1);
    // ↑ in the empty box: the last message sent; ↓ back to the draft.
    await page.click(".chat textarea");
    await page.keyboard.press("ArrowUp");
    expect(await page.inputValue(".chat textarea")).toBe("primeira mensagem");
    await page.keyboard.press("ArrowDown");
    expect(await page.inputValue(".chat textarea")).toBe("");
    await page.hover(".msg.user >> nth=-1");
    await page.click('.msg.user >> nth=-1 >> [data-act="reuse"]');
    expect(await page.inputValue(".chat textarea")).toBe("primeira mensagem");
    await page.fill(".chat textarea", "");
  });

  it("an invalid edit comes back to the agent as an error and changes nothing", async () => {
    const before = await readFile(path.join(dir, "Exemplo.chris"), "utf8");
    // Counted once the panel has drawn what came before (a busy page may draw an earlier error late).
    await idle();
    const toolErrors = page.locator(".msg.tool.error");
    let errorsBefore = await toolErrors.count();
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(150);
      const n = await toolErrors.count();
      if (n === errorsBefore) break;
      errorsBefore = n;
    }
    agent.script.push([{ tools: [{ name: "patch_project", input: { ops: [{ op: "replace", path: "/clips/0/out", value: -3 }] } }] }, { text: "Ops, valor inválido." }]);
    await post("/api/chat", { text: "teste" });
    await idle();
    const result = agent.results.at(-1)![0].result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/clips\.0\.out/);
    await expect.poll(() => page.locator(".msg.tool.error").count()).toBe(errorsBefore + 1);
    expect(JSON.parse(await readFile(path.join(dir, "Exemplo.chris"), "utf8")).clips[0].out).toBe(JSON.parse(before).clips[0].out);
  });

  it("skills: the prompt points at them and says which engine fits; without Remotion, nothing of it reaches the assistant", async () => {
    agent.script.push([{ tools: [{ name: "list_skills", input: {} }, { name: "read_skill", input: { name: "chriscut-hyperframes" } }, { name: "read_skill", input: { name: "chriscut-hyperframes", file: "../../x" } }, { name: "read_skill", input: { name: "chriscut-remotion" } }] }, { text: "Li." }]);
    await post("/api/chat", { text: "anime um título" });
    await idle();
    const sys = (agent.calls.at(-1)!.options.systemPrompt as { append: string }).append;
    expect(sys).toContain("## Skills (Agent Skills)");
    expect(sys).toContain("read `chriscut-hyperframes` first");
    expect(sys).toContain("## Animation engines and which tool to use");
    expect(sys).toContain("If the user names a technology, use it");
    expect(sys).toContain("starts from the web");
    // 3D scenes with characters: the toy3d kit, its skill, and the beat sheet the user approves first.
    expect(sys).toContain("read `chriscut-3d` first");
    expect(sys).toContain("beat sheet to approve before building, unless they asked to build it directly");
    // Narration for an animation: the voice tools, and never a recording before the person's OK.
    expect(sys).toContain("Libraries, sound, narration and per-clip texts: `chriscut-hyperframes` (read it before writing an animation).");
    const hf = await readFile(path.join(import.meta.dirname, "..", "assets", "agent-skills", "chriscut-hyperframes", "SKILL.md"), "utf8");
    expect(hf).toContain("Show the narration text and wait for the OK before recording");
    expect(hf).toContain("call `voice_sample` for it in the same answer");
    // Remotion is not installed here: the prompt, the manual and the skills never mention it.
    expect(sys).not.toMatch(/remotion/i);
    const [list, read, outside, rm] = agent.results.at(-1)!.map((r) => r.result as { isError?: boolean; content: { text: string }[] });
    const listed = JSON.parse(list.content[0].text) as { skills: { name: string; source: string }[]; note?: string };
    // ChrisCut's own: the base skill, the specialists by subject and the engine's; then the engine's official ones.
    const own = ["chriscut", "chriscut-3d", "chriscut-audio", "chriscut-auto-edit", "chriscut-footage", "chriscut-framing", "chriscut-hyperframes", "chriscut-subtitles"];
    expect(listed.skills.map((s) => s.source)).toEqual([...own.map(() => "chriscut"), "hyperframes", "hyperframes", "hyperframes"]);
    expect(listed.skills.map((s) => s.name).slice(0, own.length)).toEqual(own);
    expect(listed.skills.find((s) => s.name === "chriscut-hyperframes")).toEqual({ name: "chriscut-hyperframes", description: expect.any(String), source: "chriscut" });
    expect(JSON.stringify(listed)).not.toMatch(/remotion/i);
    expect(read.content[0].text).toMatch(/^<skill name="chriscut-hyperframes" file="SKILL.md">\n---\nname: chriscut-hyperframes/);
    expect(outside.isError).toBe(true);
    expect(outside.content[0].text).toBe(t("skills.outside"));
    expect(rm.isError).toBe(true);
    expect(rm.content[0].text).toBe(t("skills.notFound", { name: "chriscut-remotion" }));
    const st = await chatState();
    expect(st.items.filter((i) => i.kind === "tool").slice(-4).map((i) => (i as { summary: string }).summary)).toEqual([
      t("chatSrv.toolSkills"),
      t("chatSrv.toolReadSkill", { name: "chriscut-hyperframes" }),
      t("chatSrv.toolReadSkill", { name: "chriscut-hyperframes › ../../x" }),
      t("chatSrv.toolReadSkill", { name: "chriscut-remotion" }),
    ]);
  });

  it("memories: edited in the settings, sent to the agent, cleared", async () => {
    await page.click("#settings");
    await page.waitForSelector("dialog.settings .set-mem textarea");
    const areas = page.locator("dialog.settings .set-mem textarea");
    await areas.nth(0).fill("- Prefiro cortes secos.");
    await page.locator("dialog.settings .set-mem").nth(0).locator(`button:has-text('${t("common.save")}')`).click();
    await areas.nth(1).fill("- Locutora: Ana Souza, reitora.");
    await page.locator("dialog.settings .set-mem").nth(1).locator(`button:has-text('${t("common.save")}')`).click();
    await expect.poll(async () => ((await (await fetch(srv.url + "/api/memory")).json()) as MemoryView).project).toContain("Ana Souza");
    const mem = (await (await fetch(srv.url + "/api/memory")).json()) as MemoryView;
    expect(mem.global).toContain("cortes secos");
    expect(await readFile(path.join(dir, "memory.md"), "utf8")).toContain("Ana Souza");

    agent.script.push([{ text: "ok" }]);
    await post("/api/chat", { text: "oi" });
    await idle();
    const sys = (agent.calls.at(-1)!.options.systemPrompt as { append: string }).append;
    // Hand-written bullets become items: each gets its id, written back to the file the person sees.
    expect(sys).toMatch(/<global-memory>\n- \[g1\] Prefiro cortes secos\.\n<\/global-memory>/);
    expect(sys).toContain("- [p1] Locutora: Ana Souza, reitora.");
    expect(((await (await fetch(srv.url + "/api/memory")).json()) as MemoryView).global).toContain("- [g1] Prefiro cortes secos.");

    page.once("dialog", (d) => void d.accept());
    await page.locator("dialog.settings .set-mem").nth(1).locator(`button:has-text('${t("settings.clear")}')`).click();
    await expect.poll(() => existsSync(path.join(dir, "memory.md"))).toBe(false);
    await page.click("dialog.settings header .ib[aria-label=Close]");
  });

  it("when Claude Code is not signed in, the panel offers to sign in", async () => {
    loggedIn = false;
    await page.reload();
    await page.waitForSelector(".chat-login:not([hidden])");
    expect(await page.locator(".chat-login").textContent()).toContain("is not connected");
    loggedIn = true;
  });

  it("the conversation is saved and survives a reload; Nova conversa clears it", async () => {
    const users = (await chatState()).items.filter((i) => i.kind === "user").length;
    expect(users).toBeGreaterThan(5);
    await page.reload();
    await page.waitForSelector(".msg.user");
    expect(await page.locator(".msg.user").count()).toBe(users);
    expect(existsSync(path.join(dir, ".chris-cache", "chat.json"))).toBe(true);
    // A new conversation: nothing to confirm, the old one stays in the history.
    await page.click(".chat-head .ib[data-icon=newChat]");
    await expect.poll(() => page.locator(".msg").count()).toBe(0);
    expect((await chatState()).items).toEqual([]);
    firstUsers = users;
  });

  it("history: the earlier conversation is listed; opening it brings it back and resumes its session", async () => {
    const list = (await (await fetch(srv.url + "/api/chat/sessions")).json()) as ChatSessionInfo[];
    expect(list).toHaveLength(1); // the new, empty conversation is not listed
    expect(list[0]).toMatchObject({ current: false, agent: "claude", messages: firstUsers, project: { here: true } });
    await page.click(".chat-history-btn");
    await page.locator(".chat-session").first().waitFor();
    expect(await page.locator(".chat-session").count()).toBe(1);
    expect(await page.locator(".chat-session-title").innerText()).toContain(list[0].title);
    await page.click(".chat-session");
    await expect.poll(() => page.locator(".msg.user").count()).toBe(firstUsers);
    expect(await page.locator(".chat-history").isHidden()).toBe(true);
    expect(await page.locator(".chat-composer").isVisible()).toBe(true);
    agent.script.push([{ text: "voltei" }]);
    await post("/api/chat", { text: "continuando" });
    await idle();
    expect(agent.calls.at(-1)!.options.resume).toBeTruthy();
  });

  it("continue with another assistant: a new conversation seeded with a summary", async () => {
    const [cur] = (await (await fetch(srv.url + "/api/chat/sessions")).json()) as ChatSessionInfo[];
    expect(cur.current).toBe(true);
    await page.click(".chat-history-btn");
    await page.locator(".chat-session").first().waitFor();
    await page.locator(`.chat-session[data-session="${cur.id}"] .chat-continue`).selectOption("claude");
    await page.locator(".msg.summary").waitFor();
    const st = await chatState();
    expect(st.items).toHaveLength(1);
    const sum = st.items[0] as Extract<ChatItem, { kind: "summary" }>;
    expect(sum).toMatchObject({ kind: "summary", from: "claude" });
    expect(sum.goal.length).toBeGreaterThan(0);
    expect(sum.done.length).toBeGreaterThan(0);
    expect(sum.recent.at(-1)!.text).toBe("voltei");
    agent.script.push([{ text: "ok" }]);
    await post("/api/chat", { text: "segue daqui" });
    await idle();
    const call = agent.calls.at(-1)!;
    expect(call.options.resume).toBeUndefined(); // a fresh session for the new conversation
    expect(call.prompt).toContain("Summary of the previous conversation");
    expect(call.prompt).toContain(sum.goal.slice(0, 40));
    // Both conversations are in the history now; the summary one is open.
    const after = (await (await fetch(srv.url + "/api/chat/sessions")).json()) as ChatSessionInfo[];
    expect(after.map((s) => s.current)).toEqual([true, false]);
  });

  it("all projects: another project's conversation is listed and can be brought here", async () => {
    const other = await freshDir("chat-other");
    const chats = path.join(other, ".chris-cache", "chats");
    await mkdir(chats, { recursive: true });
    const items: ChatItem[] = [
      { kind: "user", text: "legenda amarela no outro projeto", at: 1 },
      { kind: "assistant", text: "feito, amarela" },
    ];
    await writeFile(path.join(chats, "abc123-x.json"), JSON.stringify({ version: 2, id: "abc123-x", updated: 5, model: "sonnet", effort: "medium", items, sessionId: "old", agent: "claude" }));
    const index = path.join(path.dirname(process.env.CHRISCUT_SETTINGS!), "chat-projects.json");
    // The last conversation may still be saving (the chat is no longer busy before its file and this
    // index are written): the index is read once it stays the same, so the server does not write over the entry added here.
    await idle();
    const read = () => readFile(index, "utf8").catch(() => "");
    let text = await read();
    for (let i = 0; i < 50; i++) {
      await new Promise((r) => setTimeout(r, 200));
      const again = await read();
      if (again === text && again) break;
      text = again;
    }
    const prev = JSON.parse(text) as unknown[];
    await writeFile(`${index}.test.tmp`, JSON.stringify([...prev, { dir: other, name: "Outro", updated: 5 }]));
    await rename(`${index}.test.tmp`, index);

    expect(((await (await fetch(srv.url + "/api/chat/sessions")).json()) as ChatSessionInfo[]).some((s) => !s.project.here)).toBe(false);
    await page.click(".chat-history-btn");
    await page.click(`.chat-scope:has-text("${t("chat.allProjects")}")`);
    const row = page.locator('.chat-session[data-session="abc123-x"]');
    await row.waitFor();
    expect(await page.locator(".chat-history-project", { hasText: "Outro" }).count()).toBe(1);
    await row.click();
    // The conversation brought here, not just "one message": the one that was open may have one too, and
    // the message below would then go to it, before the other was open.
    await expect.poll(() => page.locator(".msg.user").allTextContents()).toEqual([expect.stringContaining("legenda amarela no outro projeto")]);
    agent.script.push([{ text: "ok" }]);
    await post("/api/chat", { text: "aqui também" });
    await idle();
    const call = agent.calls.at(-1)!;
    expect(call.options.resume).toBeUndefined(); // its session belongs to the other folder
    expect(call.prompt).toContain("legenda amarela no outro projeto");
    // Copied, not moved: the other project keeps its conversation.
    expect(existsSync(path.join(chats, "abc123-x.json"))).toBe(true);
    // Deleting a conversation here.
    const mine = (await (await fetch(srv.url + "/api/chat/sessions")).json()) as ChatSessionInfo[];
    const old = mine.find((s) => !s.current)!;
    expect((await post("/api/chat/sessions/delete", { id: old.id })).ok).toBe(true);
    const left = (await (await fetch(srv.url + "/api/chat/sessions")).json()) as ChatSessionInfo[];
    expect(left.some((s) => s.id === old.id)).toBe(false);
    expect((await post("/api/chat/sessions/open", { id: "../../etc" })).status).toBe(400);
  });

  it("the model menu shows only the models this account can use, as Claude Code reports them", async () => {
    expect(matchModels(CHAT_MODELS, [{ value: "default" }, { value: "opus", resolvedModel: "claude-opus-5-5" }, { value: "claude-haiku-5-5" }])).toEqual(["claude-opus-5-5", "claude-haiku-5-5"]);
    expect(matchModels(CHAT_MODELS, [{ value: "sonnet" }])).toEqual(["claude-sonnet-5-5"]);
    expect(matchModels(CHAT_MODELS, [{ value: "something-else" }])).toEqual(CHAT_MODELS.map((m) => m.id)); // nothing known: all
    agent.models = [
      { value: "default", displayName: "Default", description: "" },
      { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet", description: "" },
      { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku", description: "" },
    ];
    agent.script.push([{ text: "ok" }]);
    await post("/api/chat", { text: "oi" });
    await idle();
    await expect.poll(async () => (await page.locator(".chat-model option").allTextContents()).join("|")).not.toContain("Opus");
    const opts = await page.locator(".chat-model option").allTextContents();
    expect(opts.some((o) => o.includes("Sonnet"))).toBe(true);
    expect(opts.some((o) => o.includes("Haiku"))).toBe(true);
    expect(opts.some((o) => o.includes("Fable"))).toBe(false);
    agent.models = undefined;
  });

  it("a conversation that arrives older than the events after it (a slow answer at load) is fetched again, without errors", async () => {
    // The page's first answer to /api/chat/screen is taken now and handed over only after a turn
    // whose events the page received first (and dropped, having no conversation yet): the
    // conversation it gets is older than the next turn's events, whose indices skip past its end.
    const p2 = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const errs: string[] = [];
    p2.on("pageerror", (e) => errs.push(e.message));
    await p2.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "1"));
    let held: { route: import("playwright").Route; body: string } | null = null;
    let release: () => void = () => {};
    const released = new Promise<void>((r) => (release = r));
    await p2.route("**/api/chat/screen", async (route) => {
      if (held) return route.continue();
      const r = await route.fetch();
      held = { route, body: await r.text() };
      await released;
      await route.fulfill({ status: 200, contentType: "application/json", body: held.body });
    });
    try {
      await p2.goto(srv.url);
      await p2.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
      await expect.poll(() => !!held).toBe(true);
      agent.script.push([{ text: "primeira" }]);
      await post("/api/chat", { text: "enquanto carrega" });
      await idle();
      release();
      // At least the held conversation: on a busy machine the first turn's last events can reach the page after it,
      // and the page then already fetched the newer one.
      await expect.poll(() => p2.locator(".msg.user").count()).toBeGreaterThanOrEqual((JSON.parse(held!.body) as ChatState).items.filter((i) => i.kind === "user").length);
      agent.script.push([{ text: "segunda" }]);
      await post("/api/chat", { text: "depois" });
      await idle();
      const users = (await chatState()).items.filter((i) => i.kind === "user").length;
      await expect.poll(() => p2.locator(".msg.user").count()).toBe(users);
      expect(errs).toEqual([]);
    } finally {
      await p2.close();
    }
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
