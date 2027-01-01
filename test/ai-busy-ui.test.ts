/**
 * The loading patterns of the Text workspace (docs/TEXT-JOURNEY.md, section 4;
 * web/src/ui/ai-busy.ts) in a real Chrome: the busy button, the busy card with stages,
 * the skeleton cards, row by row, the top chips, and the slow and failed variants.
 * The components are bundled on their own (esbuild) with the app's styles, and the page
 * runs on Playwright's fake clock, so "every second" and "twice the usual time" are exact.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { importEsbuild } from "../src/core/unpacked.js";
import { t } from "../src/i18n/index.js";
import { freshDir } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

type AiBusy = typeof import("../web/src/ui/ai-busy.js");
declare global {
  interface Window {
    AB: AiBusy;
    log: string[];
    // Handles kept between evaluate calls.
    hb: Record<string, unknown>;
  }
}

let browser: Browser;
let page: Page;
let js = "";
let css = "";

beforeAll(async () => {
  const dir = await freshDir("ai-busy-ui");
  const entry = path.join(dir, "entry.ts");
  await writeFile(entry, `import * as ab from ${JSON.stringify(path.join(ROOT, "web/src/ui/ai-busy.ts"))};\n(window as any).AB = ab;\n`);
  const esbuild = await importEsbuild();
  const out = await esbuild.build({ entryPoints: [entry], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "silent" });
  js = out.outputFiles[0].text;
  css = (await Promise.all(["web/src/style.css", "web/src/styles/text-shell.css", "web/src/styles/ai-busy.css"].map((f) => readFile(path.join(ROOT, f), "utf8")))).join("\n");
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  await page?.close();
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  // Installed, the page's clock still runs by itself: it is paused, so only `tick` moves it. A check
  // 100 ms before a 6 s timer failed when the machine took longer than that between two reads.
  await page.clock.install({ time: new Date("2026-12-14T09:00:00Z") });
  await page.clock.pauseAt(new Date("2026-12-14T10:00:00Z"));
  await page.setContent(
    `<!doctype html><html><head><style>${css}</style></head><body>` +
      `<header class="bar"><div class="spacer"></div><div class="top-jobs" id="topJobs"></div><button id="chatToggle">A</button></header>` +
      `<main id="main" style="padding:24px;display:flex;flex-direction:column;gap:12px;width:420px"><button class="btn" id="suggest">Suggest the best passages</button></main>` +
      `</body></html>`,
  );
  await page.addScriptTag({ content: js });
  await page.evaluate(() => {
    window.log = [];
    window.hb = {};
  });
});

const log = () => page.evaluate(() => window.log.splice(0));
const text = (sel: string) => page.locator(sel).first().innerText();
const tick = (ms: number) => page.clock.runFor(ms);

describe("1. busy button", () => {
  it("becomes spinner + label + elapsed + ×; the time ticks every second; × cancels and gives the button back", async () => {
    await page.evaluate(() => {
      window.hb.b = window.AB.busyButton(document.querySelector<HTMLButtonElement>("#suggest")!, { label: "Looking for passages…", usual: 5, onCancel: () => window.log.push("cancel") });
    });
    expect(await page.locator("#suggest").isHidden()).toBe(true);
    const pill = page.locator(".ab-bbtn.busy");
    expect(await pill.locator(".ab-spin").count()).toBe(1);
    expect(await text(".ab-bbtn-text")).toBe("Looking for passages… 0:00");
    await tick(1000);
    expect(await text(".ab-bbtn-text")).toBe("Looking for passages… 0:01");
    await tick(5000);
    expect(await text(".ab-bbtn-text")).toBe("Looking for passages… 0:06");
    // Not slow yet: twice the usual time (5 s) is 10 s.
    expect(await page.locator(".ab-bbtn.slow").count()).toBe(0);
    expect(await page.locator(".ab-slow-mark").isHidden()).toBe(true);
    await tick(5000);
    expect(await page.locator(".ab-bbtn.slow").count()).toBe(1);
    expect(await page.locator(".ab-slow-mark").isVisible()).toBe(true);
    expect(await page.locator(".ab-slow-mark").getAttribute("data-tip")).toBe(t("aiBusy.slow"));
    const x = pill.locator('[data-act="busy-cancel"]');
    expect(await x.getAttribute("aria-label")).toBe(t("aiBusy.cancel"));
    await x.click();
    expect(await log()).toEqual(["cancel"]);
    expect(await page.locator(".ab-bbtn").count()).toBe(0);
    expect(await page.locator("#suggest").isVisible()).toBe(true);
  });

  it("done: check + the result + Undo for 6 s, then the plain button; Undo undoes at once", async () => {
    await page.evaluate(() => {
      const b = window.AB.busyButton(document.querySelector<HTMLButtonElement>("#suggest")!, { label: "Looking for passages…", onCancel: () => window.log.push("cancel") });
      b.done("3 passages marked", { onUndo: () => window.log.push("undo") });
    });
    const pill = page.locator(".ab-bbtn.done");
    expect(await pill.innerText()).toContain("3 passages marked");
    expect(await pill.locator(".ii").first().innerHTML()).toContain("<svg");
    expect((await pill.locator('[data-act="busy-undo"]').innerText()).trim()).toBe(t("aiBusy.undo"));
    await tick(5900);
    expect(await pill.count()).toBe(1);
    await tick(200);
    expect(await page.locator(".ab-bbtn").count()).toBe(0);
    expect(await page.locator("#suggest").isVisible()).toBe(true);

    await page.evaluate(() => {
      const b = window.AB.busyButton(document.querySelector<HTMLButtonElement>("#suggest")!, { label: "Looking…", onCancel: () => window.log.push("cancel") });
      b.done("2 passages marked", { onUndo: () => window.log.push("undo") });
    });
    await page.locator('.ab-bbtn [data-act="busy-undo"]').click();
    expect(await log()).toEqual(["undo"]);
    expect(await page.locator(".ab-bbtn").count()).toBe(0);
    expect(await page.locator("#suggest").isVisible()).toBe(true);
    // Without onUndo there is no Undo.
    await page.evaluate(() => {
      window.AB.busyButton(document.querySelector<HTMLButtonElement>("#suggest")!, { label: "Looking…", onCancel: () => {} }).done("done");
    });
    expect(await page.locator('.ab-bbtn [data-act="busy-undo"]').count()).toBe(0);
  });

  it("failed: red, the reason, Try again (back to busy, from 0:00) and the way forward", async () => {
    await page.evaluate(() => {
      const b = window.AB.busyButton(document.querySelector<HTMLButtonElement>("#suggest")!, { label: "Looking for passages…", onCancel: () => window.log.push("cancel") });
      window.hb.b = b;
    });
    await tick(4000);
    await page.evaluate(() =>
      (window.hb.b as ReturnType<AiBusy["busyButton"]>).fail({
        reason: "Could not look for the passages: no connection to the AI",
        retry: () => window.log.push("retry"),
        forward: { label: "Mark by hand", icon: "pencil", act: "pas-hand", onClick: () => window.log.push("forward") },
      }),
    );
    const pill = page.locator(".ab-bbtn.failed");
    expect(await pill.innerText()).toContain("Could not look for the passages: no connection to the AI");
    expect(await pill.locator('[role="alert"]').count()).toBe(1);
    await tick(3000);
    expect(await pill.count()).toBe(1);
    await pill.locator('[data-act="pas-hand"]').click();
    expect(await log()).toEqual(["forward"]);
    expect((await pill.locator('[data-act="busy-retry"]').innerText()).trim()).toBe(t("aiBusy.retry"));
    await pill.locator('[data-act="busy-retry"]').click();
    expect(await log()).toEqual(["retry"]);
    expect(await text(".ab-bbtn.busy .ab-bbtn-text")).toBe("Looking for passages… 0:00");
    await tick(2000);
    expect(await text(".ab-bbtn.busy .ab-bbtn-text")).toBe("Looking for passages… 0:02");
    // The × of a failure closes it.
    await page.evaluate(() => (window.hb.b as ReturnType<AiBusy["busyButton"]>).fail({ reason: "No." }));
    await page.locator('.ab-bbtn.failed [data-act="busy-dismiss"]').click();
    expect(await page.locator(".ab-bbtn").count()).toBe(0);
    expect(await page.locator("#suggest").isVisible()).toBe(true);
  });
});

describe("2. busy card with stages", () => {
  const STAGES = [
    { id: "pausa", label: "Pauses over 10 s", state: "done", count: "23 · at once, no AI" },
    { id: "hesitacao", label: "Fillers and sounds", state: "done", count: "20" },
    { id: "repeticao", label: "Repeats and mistakes", state: "running", detail: "reading take-02.mp4" },
    { id: "fora", label: "Off topic", state: "waiting" },
  ];

  it("title, bar, elapsed + usual time, the stages (check, spinner, empty circle), Cancel and the caller's actions", async () => {
    await page.evaluate((stages) => {
      const c = window.AB.busyCard({
        title: "The AI is reading the transcript",
        stages: stages as never,
        progress: 0.58,
        usual: 40,
        actions: [{ label: "Go on to the captions without waiting", icon: "arrowRight", act: "find-skip", onClick: () => window.log.push("find-skip") }],
        onCancel: () => window.log.push("cancel"),
      });
      document.querySelector("#main")!.append(c.el);
      window.hb.c = c;
    }, STAGES);
    const card = page.locator(".ab-card");
    expect(await card.getAttribute("aria-busy")).toBe("true");
    expect(await text(".ab-card-title")).toBe("The AI is reading the transcript");
    expect(await card.locator(".ab-card-head .ab-spin").count()).toBe(1);
    expect(await text(".ab-time")).toBe(`0:00 · ${t("aiBusy.usual", { n: "1" })}`);
    await tick(1000);
    expect(await text(".ab-time")).toBe(`0:01 · ${t("aiBusy.usual", { n: "1" })}`);
    await tick(17000);
    expect(await text(".ab-time")).toBe(`0:18 · ${t("aiBusy.usual", { n: "1" })}`);
    const bar = card.locator('[role="progressbar"]');
    expect(await bar.getAttribute("aria-valuenow")).toBe("58");
    expect(await bar.getAttribute("aria-label")).toBe(t("aiBusy.progress"));
    const w = await bar.evaluate((el) => [el.getBoundingClientRect().width, el.firstElementChild!.getBoundingClientRect().width]);
    expect(w[1] / w[0]).toBeGreaterThan(0.55);
    expect(w[1] / w[0]).toBeLessThan(0.61);

    const rows = card.locator(".ab-stage");
    expect(await rows.count()).toBe(4);
    expect(await rows.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.state))).toEqual(["done", "done", "running", "waiting"]);
    expect(await rows.nth(0).locator(".ab-stage-mark svg").count()).toBe(1);
    expect(await rows.nth(0).locator(".ab-stage-detail").innerText()).toBe("23 · at once, no AI");
    expect(await rows.nth(2).locator(".ab-spin").count()).toBe(1);
    expect(await rows.nth(2).locator(".ab-stage-detail").innerText()).toBe("reading take-02.mp4");
    expect(await rows.nth(2).locator(".ab-stage-label").evaluate((e) => getComputedStyle(e).fontWeight)).toBe("700");
    expect(await rows.nth(3).locator(".ab-circle").count()).toBe(1);
    expect(await rows.nth(3).locator(".ab-stage-detail").innerText()).toBe("");

    expect((await card.locator('[data-act="busy-cancel"]').innerText()).trim()).toBe(t("aiBusy.cancel"));
    await card.locator('[data-act="find-skip"]').click();
    await card.locator('[data-act="busy-cancel"]').click();
    expect(await log()).toEqual(["find-skip", "cancel"]);

    // update(): counts as chunks arrive, then every AI kind done together.
    await page.evaluate((stages) => {
      const next = stages.map((s) => (s.state === "done" ? s : { ...s, state: "done", count: "4" }));
      (window.hb.c as ReturnType<AiBusy["busyCard"]>).update({ stages: next as never, progress: 1 });
    }, STAGES);
    expect(await rows.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.state))).toEqual(["done", "done", "done", "done"]);
    expect(await bar.getAttribute("aria-valuenow")).toBe("100");
    // The elapsed time goes on from the start, not from the update.
    expect(await text(".ab-time")).toMatch(/^0:18 · /);
    await page.evaluate(() => (window.hb.c as ReturnType<AiBusy["busyCard"]>).destroy());
    expect(await card.count()).toBe(0);
  });

  it("an unknown progress shows a moving bar; a card mounted again keeps the job's start", async () => {
    await page.evaluate(() => {
      const c = window.AB.busyCard({ title: "Transcribing", progress: null, startedAt: Date.now() - 75_000, onCancel: () => {} });
      document.querySelector("#main")!.append(c.el);
    });
    expect(await page.locator(".ab-bar.indeterminate").count()).toBe(1);
    expect(await page.locator(".ab-bar").getAttribute("aria-valuenow")).toBeNull();
    expect(await text(".ab-time")).toBe("1:15");
  });

  it("slow: after twice the usual time it says so and offers Go on without waiting next to Cancel", async () => {
    await page.evaluate(() => {
      const c = window.AB.busyCard({
        title: "Finding cuts",
        progress: 0.3,
        usual: 30,
        onSkip: () => window.log.push("skip"),
        onCancel: () => window.log.push("cancel"),
      });
      document.querySelector("#main")!.append(c.el);
    });
    expect(await page.locator(".ab-slow").count()).toBe(0);
    expect(await page.locator('[data-act="busy-skip"]').count()).toBe(0);
    await tick(60_000);
    expect(await page.locator(".ab-slow").count()).toBe(0);
    await tick(1000);
    expect(await page.locator(".ab-card.slow").count()).toBe(1);
    expect(await text(".ab-slow")).toBe(t("aiBusy.slow"));
    expect((await page.locator('[data-act="busy-skip"]').innerText()).trim()).toBe(t("aiBusy.skip"));
    expect(await text(".ab-time")).toMatch(/^1:01 · /);
    await page.locator('[data-act="busy-skip"]').click();
    await page.locator('.ab-card [data-act="busy-cancel"]').click();
    expect(await log()).toEqual(["skip", "cancel"]);
  });

  it("failed: a red card with the reason, Try again (starts over) and the way forward without the AI", async () => {
    await page.evaluate(() => {
      const c = window.AB.busyCard({ title: "Finding cuts", progress: 0.4, usual: 30, onCancel: () => window.log.push("cancel") });
      document.querySelector("#main")!.append(c.el);
      window.hb.c = c;
    });
    await tick(9000);
    await page.evaluate(() =>
      (window.hb.c as ReturnType<AiBusy["busyCard"]>).fail({
        reason: "Could not look for the cuts: no connection to the AI",
        retry: () => window.log.push("retry"),
        forward: { label: "Go on and cut by hand", icon: "razor", act: "find-hand", onClick: () => window.log.push("hand") },
      }),
    );
    const card = page.locator(".ab-card.failed");
    expect(await card.getAttribute("aria-busy")).toBe("false");
    expect(await card.locator('[role="alert"]').innerText()).toContain("Could not look for the cuts: no connection to the AI");
    expect(await card.locator(".ab-spin").count()).toBe(0);
    const red = await card.evaluate((e) => getComputedStyle(e).borderTopColor);
    expect(red).toBe("rgb(229, 83, 75)"); // --danger
    await tick(70_000); // a failed card does not turn slow
    expect(await page.locator(".ab-card.slow").count()).toBe(0);
    await card.locator('[data-act="find-hand"]').click();
    await card.locator('[data-act="busy-retry"]').click();
    expect(await log()).toEqual(["hand", "retry"]);
    expect(await page.locator(".ab-card.failed").count()).toBe(0);
    expect(await text(".ab-card .ab-time")).toMatch(/^0:00 · /);
  });
});

describe("3. skeleton cards", () => {
  it("pulsing cards where the results will come, one line with the elapsed time and Cancel; slow and failed", async () => {
    await page.evaluate(() => {
      const s = window.AB.skeletonCards(3, { label: "Looking for highlights…", usual: 20, onSkip: () => window.log.push("skip"), onCancel: () => window.log.push("cancel") });
      document.querySelector("#main")!.append(s.el);
      window.hb.s = s;
    });
    expect(await page.locator(".ab-skel-card").count()).toBe(3);
    expect(await page.locator(".ab-skel-card .ab-bone").first().evaluate((e) => getComputedStyle(e).animationName)).toBe("ab-pulse");
    expect(await text(".ab-skel .ab-line-text")).toBe("Looking for highlights… 0:00");
    await tick(9000);
    expect(await text(".ab-skel .ab-line-text")).toBe("Looking for highlights… 0:09");
    await tick(32_000);
    expect(await page.locator(".ab-skel.slow .ab-slow").count()).toBe(1);
    await page.locator('.ab-skel [data-act="busy-skip"]').click();
    await page.locator('.ab-skel [data-act="busy-cancel"]').click();
    expect(await log()).toEqual(["skip", "cancel"]);
    await page.evaluate(() => (window.hb.s as ReturnType<AiBusy["skeletonCards"]>).fail({ reason: "Could not look for highlights", retry: () => window.log.push("retry") }));
    expect(await page.locator(".ab-skel.failed [role=alert]").innerText()).toContain("Could not look for highlights");
    expect(await page.locator(".ab-skel-card").count()).toBe(0);
    await page.locator('.ab-skel [data-act="busy-retry"]').click();
    expect(await log()).toEqual(["retry"]);
    expect(await page.locator(".ab-skel-card").count()).toBe(3);
    expect(await text(".ab-skel .ab-line-text")).toBe("Looking for highlights… 0:00");
  });
});

describe("4. row by row", () => {
  it("each row gets a spinner until its result comes; the header counts `12 of 41` with a Cancel", async () => {
    await page.evaluate(() => {
      const head = window.AB.rowsHeader({ total: 41, label: "Choosing the words…", onCancel: () => window.log.push("cancel") });
      const list = document.createElement("div");
      for (let i = 0; i < 3; i++) {
        const r = document.createElement("div");
        r.className = "row";
        r.textContent = `line ${i}`;
        list.append(r);
      }
      document.querySelector("#main")!.append(head.el, list);
      const rows = [...list.children].map((r) => window.AB.rowBusy(r as HTMLElement));
      window.hb.head = head;
      window.hb.rows = rows;
    });
    expect(await text(".ab-rows .ab-line-text")).toBe(`Choosing the words… ${t("aiBusy.of", { done: "0", total: "41" })}`);
    expect(await page.locator(".row .ab-spin").count()).toBe(3);
    expect(await page.locator(".row.ab-row-busy").count()).toBe(3);
    await page.evaluate(() => {
      const rows = window.hb.rows as ReturnType<AiBusy["rowBusy"]>[];
      const b = document.createElement("b");
      b.textContent = "edição";
      rows[0].done(b);
      rows[1].fail("The AI did not answer for this line");
      (window.hb.head as ReturnType<AiBusy["rowsHeader"]>).update(12);
    });
    expect(await text(".ab-rows .ab-line-text")).toBe(`Choosing the words… ${t("aiBusy.of", { done: "12", total: "41" })}`);
    expect(await page.locator(".ab-rows [role=progressbar]").getAttribute("aria-valuenow")).toBe("29");
    expect(await page.locator(".row").nth(0).innerHTML()).toBe("<b>edição</b>");
    expect(await page.locator(".row").nth(1).getAttribute("class")).toContain("ab-row-failed");
    expect(await page.locator(".row").nth(1).locator('[role="img"]').getAttribute("aria-label")).toBe("The AI did not answer for this line");
    expect(await page.locator(".row").nth(2).locator(".ab-spin").count()).toBe(1);
    await page.locator('.ab-rows [data-act="busy-cancel"]').click();
    expect(await log()).toEqual(["cancel"]);
    await page.evaluate(() => {
      (window.hb.rows as ReturnType<AiBusy["rowBusy"]>[])[2].done();
      (window.hb.head as ReturnType<AiBusy["rowsHeader"]>).update(41);
    });
    expect(await page.locator(".row").nth(2).innerText()).toBe("line 2");
    expect(await page.locator(".row .ab-spin").count()).toBe(0);
    expect(await page.locator(".ab-rows.done").count()).toBe(1);
    expect(await page.locator(".ab-rows .ab-spin").count()).toBe(0);
    expect(await page.locator('.ab-rows [data-act="busy-cancel"]').isHidden()).toBe(true);
  });
});

describe("5. top chip", () => {
  it("one job: spinner + `Cuts · 58%` + ×, a click opens its screen; several stack in a list; done: a check for 6 s", async () => {
    await page.evaluate(() => {
      window.AB.topJobs.add({ id: "cuts", label: "Cuts", progress: 0.58, onOpen: () => window.log.push("open cuts"), onCancel: () => window.log.push("cancel cuts") });
    });
    const host = page.locator("#topJobs");
    expect(await host.locator(".ab-chip").count()).toBe(1);
    expect(await host.locator(".ab-chip .ab-spin").count()).toBe(1);
    expect(await text("#topJobs .ab-job-text")).toBe("Cuts · 58%");
    // Left of the Assistant button.
    const [chip, assist] = await Promise.all([host.boundingBox(), page.locator("#chatToggle").boundingBox()]);
    expect(chip!.x + chip!.width).toBeLessThanOrEqual(assist!.x);
    await host.locator('[data-act="job-open"]').click();
    expect(await log()).toEqual(["open cuts"]);
    await page.evaluate(() => window.AB.topJobs.update("cuts", { progress: 0.6 }));
    expect(await text("#topJobs .ab-job-text")).toBe("Cuts · 60%");

    // A second job: one chip "AI working · 2" that opens the list.
    await page.evaluate(() => {
      window.AB.topJobs.add({ id: "hl", label: "Highlights", progress: null, onOpen: () => window.log.push("open hl"), onCancel: () => window.log.push("cancel hl") });
    });
    expect(await text("#topJobs .ab-chip .ab-job-text")).toBe(t("aiBusy.jobs", { n: "2" }));
    expect(await host.locator(".ab-jobs-list").count()).toBe(0);
    await host.locator('[data-act="job-list"]').click();
    expect(await host.locator('[data-act="job-list"]').getAttribute("aria-expanded")).toBe("true");
    const rows = host.locator(".ab-job");
    expect(await rows.count()).toBe(2);
    expect(await rows.nth(0).innerText()).toBe("Cuts · 60%");
    expect(await rows.nth(1).innerText()).toBe("Highlights · 0:00");
    await tick(9000);
    expect(await rows.nth(1).innerText()).toBe("Highlights · 0:09");
    expect(await rows.nth(0).locator('[data-act="job-cancel"]').getAttribute("aria-label")).toBe(t("aiBusy.cancelJob", { name: "Cuts" }));
    await rows.nth(0).locator('[data-act="job-cancel"]').click();
    expect(await log()).toEqual(["cancel cuts"]);
    // One job left: the plain chip again.
    expect(await host.locator(".ab-jobs-list").count()).toBe(0);
    expect(await text("#topJobs .ab-job-text")).toBe("Highlights · 0:09");

    await page.evaluate(() => window.AB.topJobs.done("hl"));
    expect(await host.locator(".ab-chip.done").count()).toBe(1);
    expect(await host.locator(".ab-chip .ab-spin").count()).toBe(0);
    expect(await text("#topJobs .ab-job-text")).toBe(`Highlights · ${t("aiBusy.ready")}`);
    expect(await host.locator('[data-act="job-cancel"]').count()).toBe(0);
    await tick(5900);
    expect(await host.locator(".ab-chip").count()).toBe(1);
    await tick(200);
    expect(await host.innerHTML()).toBe("");
    expect(await host.isHidden()).toBe(true);
  });

  it("the list closes on a click elsewhere; a failed job stays red until closed, its reason in the tooltip", async () => {
    await page.evaluate(() => {
      window.AB.topJobs.add({ id: "a", label: "Cuts", progress: 0.1, onCancel: () => {} });
      window.AB.topJobs.add({ id: "b", label: "Transcription", progress: 0.2, onOpen: () => window.log.push("open b"), onCancel: () => {} });
    });
    const host = page.locator("#topJobs");
    await host.locator('[data-act="job-list"]').click();
    expect(await host.locator(".ab-jobs-list").count()).toBe(1);
    await page.mouse.click(300, 600);
    expect(await host.locator(".ab-jobs-list").count()).toBe(0);
    // A row's label opens that job's screen.
    await host.locator('[data-act="job-list"]').click();
    await host.locator('.ab-job[data-job="b"] [data-act="job-open"]').click();
    expect(await log()).toEqual(["open b"]);
    expect(await host.locator(".ab-jobs-list").count()).toBe(0);

    await page.evaluate(() => {
      window.AB.topJobs.remove("b");
      window.AB.topJobs.done("a", { error: "No connection to the AI" });
    });
    const chip = host.locator(".ab-chip.failed");
    expect(await chip.count()).toBe(1);
    expect(await text("#topJobs .ab-job-text")).toBe(`Cuts · ${t("aiBusy.failed")}`);
    expect(await chip.locator('[data-act="job-open"]').getAttribute("data-tip")).toBe("No connection to the AI");
    await tick(30_000);
    expect(await chip.count()).toBe(1);
    await chip.locator('[data-act="busy-dismiss"]').click();
    expect(await host.innerHTML()).toBe("");
    expect(await page.evaluate(() => window.AB.topJobs.has("a"))).toBe(false);
  });
});
