import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import { startServer, type RunningServer } from "../src/server/server.js";
import { AnimationVersions } from "../src/server/animation-versions.js";
import type { ChatState, ServerEvent } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

describe("animation versions (unit)", () => {
  let dir: string;
  let anim: string;
  const seen: string[] = [];
  let v: AnimationVersions;

  beforeAll(async () => {
    dir = await freshDir("animation-versions-unit");
    anim = path.join(dir, "animacoes", "azeitona");
    await mkdir(path.join(anim, "renders"), { recursive: true });
    await writeFile(path.join(anim, "index.html"), "<div>v1</div>");
    await writeFile(path.join(anim, "old.js"), "old");
    await writeFile(path.join(anim, "renders", "out.mp4"), "render");
    v = new AnimationVersions({ dir: () => dir, folders: () => [anim, path.join(dir, "animacoes", "none")], recorded: (x) => seen.push(x.id) });
  });

  it("a turn that changes nothing records nothing; one that changes files records one version, without the renders", async () => {
    await v.begin();
    expect(v.noted()).toEqual([anim]);
    expect(await v.end("nothing")).toEqual([]);
    expect(v.noted()).toEqual([]);

    await v.begin();
    await writeFile(path.join(anim, "index.html"), "<div>v2</div>");
    await rm(path.join(anim, "old.js"));
    await mkdir(path.join(anim, "lib"));
    await writeFile(path.join(anim, "lib", "new.js"), "new");
    await writeFile(path.join(anim, "renders", "out.mp4"), "another render");
    const made = await v.end("  make the   olive spin faster please, and more things after this  ");
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ folder: "animacoes/azeitona", label: "make the olive spin faster please, and more things after thi" });
    expect(seen).toEqual([made[0].id]);
  });

  it("restore puts the folder back as it was before, and again as it was after; a folder changed since is left alone", async () => {
    const [id] = seen;
    expect(await v.restore(id!, "before")).toBe("ok");
    expect(await readFile(path.join(anim, "index.html"), "utf8")).toBe("<div>v1</div>");
    expect(await readFile(path.join(anim, "old.js"), "utf8")).toBe("old");
    expect(existsSync(path.join(anim, "lib"))).toBe(false);
    // Renders are not part of a version.
    expect(await readFile(path.join(anim, "renders", "out.mp4"), "utf8")).toBe("another render");
    expect(await v.restore(id!, "after")).toBe("ok");
    expect(await readFile(path.join(anim, "index.html"), "utf8")).toBe("<div>v2</div>");
    expect(await readFile(path.join(anim, "lib", "new.js"), "utf8")).toBe("new");
    expect(existsSync(path.join(anim, "old.js"))).toBe(false);

    await writeFile(path.join(anim, "index.html"), "<div>by hand</div>");
    expect(await v.restore(id!, "before")).toBe("conflict");
    expect(await readFile(path.join(anim, "index.html"), "utf8")).toBe("<div>by hand</div>");
    expect(await v.restore("nope", "before")).toBe("gone");
  });

  it("the versions survive a restart (versions.json and the kept contents)", async () => {
    const again = new AnimationVersions({ dir: () => dir, folders: () => [anim], recorded: () => {} });
    await writeFile(path.join(anim, "index.html"), "<div>v2</div>");
    expect(await again.restore(seen[0]!, "before")).toBe("ok");
    expect(await readFile(path.join(anim, "index.html"), "utf8")).toBe("<div>v1</div>");
  });
});

describe("animation versions (the assistant's turn and Ctrl+Z)", () => {
  let dir: string;
  let srv: RunningServer;
  const agent = fakeAgent();
  const events: ServerEvent[] = [];
  let ws: WebSocket;

  beforeAll(async () => {
    dir = await freshDir("animation-versions");
    const anim = path.join(dir, "animacoes", "cofre");
    await mkdir(anim, { recursive: true });
    await writeFile(path.join(anim, "index.html"), '<div data-composition-id="c" data-width="1080" data-height="1920" data-duration="2"></div>');
    await writeFile(path.join(anim, "old.html"), "old");
    const file = path.join(dir, "v.chris");
    await writeFile(file, JSON.stringify({ format: { aspect: "9:16" } }));
    srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, agentQuery: agent.query });
    ws = new WebSocket(srv.url.replace("http", "ws") + "/api/events");
    ws.on("message", (d) => events.push(JSON.parse(String(d)) as ServerEvent));
    await new Promise((r) => ws.once("open", r));
  });

  afterAll(async () => {
    ws?.close();
    await srv?.close();
  });

  const chatState = async () => (await (await fetch(srv.url + "/api/chat")).json()) as ChatState;

  it("deleting inside the animation's folder is not asked, the change is one undo step, and restoring it brings the files back", async () => {
    agent.script.push([
      {
        tools: [
          { name: "Bash", input: { command: "rm -f animacoes/cofre/old.html" } },
          { name: "add_animation_libs", input: { folder: "animacoes/cofre", libs: ["d3"] } },
        ],
      },
      { text: "Pronto." },
    ]);
    const r = await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "use d3 na animação" }) });
    expect(r.status).toBe(202);
    await expect.poll(async () => (await chatState()).busy).toBe(false);
    const st = await chatState();
    expect(st.items.some((i) => i.kind === "permission")).toBe(false);

    await expect.poll(() => events.find((e) => e.type === "animation-version")).toBeTruthy();
    const ev = events.find((e): e is Extract<ServerEvent, { type: "animation-version" }> => e.type === "animation-version")!;
    expect(ev.version).toMatchObject({ folder: "animacoes/cofre", label: "use d3 na animação" });
    const lib = path.join(dir, "animacoes", "cofre", "lib");
    expect(existsSync(lib)).toBe(true);

    const back = await fetch(`${srv.url}/api/animation-versions/${ev.version.id}/restore`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to: "before" }) });
    expect(back.status).toBe(200);
    expect(existsSync(lib)).toBe(false);
    const fwd = await fetch(`${srv.url}/api/animation-versions/${ev.version.id}/restore`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to: "after" }) });
    expect(fwd.status).toBe(200);
    expect(existsSync(lib)).toBe(true);
    const bad = await fetch(`${srv.url}/api/animation-versions/${ev.version.id}/restore`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to: "sideways" }) });
    expect(bad.status).toBe(400);
  });

  it("deleting outside an animation's folder is still asked", async () => {
    agent.script.push([{ tools: [{ name: "Bash", input: { command: "rm -f v.chris" } }] }, { text: "ok" }]);
    await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "apague o projeto" }) });
    await expect.poll(async () => (await chatState()).items.some((i) => i.kind === "permission" && i.status === "pending")).toBe(true);
    const p = (await chatState()).items.find((i) => i.kind === "permission" && i.status === "pending") as { id: string };
    await fetch(srv.url + "/api/chat/permission", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: p.id, allow: false }) });
    await expect.poll(async () => (await chatState()).busy).toBe(false);
  });
});
