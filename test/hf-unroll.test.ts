/**
 * "Make editable" (unrollTween in src/core/hf-edit.ts): repeats, staggers and
 * tweens on several elements become plain tweens. Each rewrite is played in a
 * real browser with the real GSAP next to the original, frame by frame,
 * forward and backward (src/core/hf-compare.ts): they must look the same.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { chromium, type Browser } from "playwright";
import { applySequenceOp, mirrorEase, readSequence, SequenceEditError, staggerOffsets, type SequenceModel } from "../src/core/hf-edit.js";
import { compareFrames, sampleFrames, sampleTimes, type FrameSamples } from "../src/core/hf-compare.js";
import { gsapFile } from "../src/render/captions.js";
import { TARJA } from "./fixtures/hf-sequences.js";
import { t } from "../src/i18n/index.js";

const tweenOf = (m: SequenceModel, id: string, i = 0) => m.elements.find((e) => e.id === id)!.tweens[i];
const unroll = (html: string, tween: string) => applySequenceOp(html, { op: "unroll", tween });

/** TARJA with its last tweens at fixed times (the loop of the exit would block nothing, but keep it simple). */
const BASE = TARJA.replace(
  `["#nome", "#cargo"].forEach((sel, i) => tl.to(sel, { opacity: 0, duration: 0.3 }, 4.4 + i * 0.1));`,
  `tl.to("#nome", { opacity: 0, duration: 0.3 }, 4.4);\n      tl.to("#cargo", { opacity: 0, duration: 0.3 }, 4.5);`,
);
const YOYO = BASE.replace(
  `tl.from("#nome", { y: 40, duration: 0.5, ease: "power2.out" }, 0.3);`,
  `tl.to("#nome", { y: -100, duration: 1, repeat: 3, yoyo: true, repeatDelay: 0.2, ease: "power2.out" }, 0.3);`,
);
const STARS = BASE.replace(
  `<div class="ponto"></div>`,
  `<div class="ponto"></div>
    <div id="e1" class="estrela" style="position:absolute;left:100px;top:100px;width:10px;height:10px;background:#fff"></div>
    <div class="estrela" style="position:absolute;left:200px;top:100px;width:10px;height:10px;background:#fff"></div>
    <div class="estrela" style="position:absolute;left:300px;top:100px;width:10px;height:10px;background:#fff"></div>
    <div id="e4" class="estrela" style="position:absolute;left:400px;top:100px;width:10px;height:10px;background:#fff"></div>
    <div class="estrela" style="position:absolute;left:500px;top:100px;width:10px;height:10px;background:#fff"></div>`,
).replace(
  `tl.to("#cargo", { keyframes:`,
  `tl.from(".estrela", { opacity: 0, scale: 0.5, duration: 0.4, ease: "back.out(2)", stagger: { each: 0.15, from: "center", yoyo: true, repeat: 1 } }, 1);
      tl.to(".estrela", { y: 300, rotation: 90, duration: 0.6 }, 3);
      tl.to("#cargo", { keyframes:`,
);

let browser: Browser;
let gsap: string;
beforeAll(async () => {
  browser = await chromium.launch();
  gsap = await readFile(gsapFile(), "utf8");
});
afterAll(async () => {
  await browser?.close();
});

async function frames(html: string, times: number[], delay = 0): Promise<FrameSamples> {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  try {
    await page.setContent(html.replace(`<script src="gsap.min.js"></script>`, () => `<script>${gsap}</script>`));
    if (delay) await page.waitForTimeout(delay);
    return await page.evaluate(([src, ts]) => (new Function(`return (${src})`)() as typeof sampleFrames)(window, ts), [sampleFrames.toString(), times] as const);
  } finally {
    await page.close();
  }
}
async function expectSame(before: string, after: string): Promise<void> {
  const m = readSequence(before);
  const times = sampleTimes(m.composition.duration!, m.composition.fps);
  const diff = compareFrames(await frames(before, times), await frames(after, times), times);
  expect(diff).toBeNull();
}

describe("make editable: the pieces", () => {
  it("the mirror of an ease (GSAP builds .in from .out)", () => {
    expect(mirrorEase("power2.out")).toBe("power2.in");
    expect(mirrorEase("power2")).toBe("power2.in");
    expect(mirrorEase("back.in(1.7)")).toBe("back.out(1.7)");
    expect(mirrorEase("sine.inOut")).toBe("sine.inOut");
    expect(mirrorEase("none")).toBe("none");
    expect(mirrorEase("Power3.easeIn")).toBe("Power3.easeOut");
    expect(mirrorEase("steps(5)")).toBeNull();
    expect(mirrorEase("slow(0.7, 0.7)")).toBeNull();
  });
  it("stagger offsets as GSAP distributes them", () => {
    expect(staggerOffsets(5, { each: 0.1 })).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
    expect(staggerOffsets(5, { each: 0.1, from: "end" })).toEqual([0.4, 0.3, 0.2, 0.1, 0]);
    expect(staggerOffsets(5, { each: 0.1, from: "center" })).toEqual([0.4, 0.2, 0, 0.2, 0.4]);
    expect(staggerOffsets(5, { each: 0.1, from: "edges" })).toEqual([0, 0.2, 0.4, 0.2, 0]);
    expect(staggerOffsets(4, { amount: 1 })).toEqual([0, 0.3333333, 0.6666667, 1]);
    expect(staggerOffsets(1, { each: 0.5 })).toEqual([0]);
  });
});

describe("comparing two versions", () => {
  it("a CSS animation on the clock (the pulsing dot) samples the same however late each page is read", async () => {
    const m = readSequence(BASE);
    const times = sampleTimes(m.composition.duration!, m.composition.fps);
    const first = await frames(BASE, times);
    // The second page read 0.35 s later in its own clock: without the CSS animations set to the sampled time, the dot differs.
    const later = await frames(BASE, times, 350);
    expect(compareFrames(first, later, times)).toBeNull();
  });
});

describe("make editable: rewrites that play the same", () => {
  it("repeat + yoyo + repeatDelay: one tween per cycle, the way back with the mirrored ease", async () => {
    const tw = tweenOf(readSequence(YOYO), "nome");
    expect(tw).toMatchObject({ editable: true, unroll: "repeat", repeat: { count: 3, yoyo: true, delay: 0.2 } });
    const out = unroll(YOYO, tw.id);
    expect(out).not.toMatch(/repeat|yoyo/);
    expect(out).toContain(`tl.to("#nome", { y: -100, duration: 1, ease: "power2.out" }, 0.3);`);
    expect(out).toContain(`tl.fromTo("#nome", { y: -100 }, { y: 0, duration: 1, ease: "power2.in", immediateRender: false }, 1.5);`);
    expect(out).toContain(`tl.fromTo("#nome", { y: 0 }, { y: -100, duration: 1, ease: "power2.out", immediateRender: false }, 2.7);`);
    const m = readSequence(out);
    const nome = m.elements.find((e) => e.id === "nome")!;
    expect(nome.tweens.filter((x) => x.props.includes("y")).map((x) => [x.start, x.editable, x.repeat])).toEqual([
      [0.3, true, undefined],
      [1.5, true, undefined],
      [2.7, true, undefined],
      [3.9, true, undefined],
    ]);
    // Only the statement changed: the rest of the file is the same.
    expect(out.slice(0, out.indexOf("tl.to(\"#nome\""))).toBe(YOYO.slice(0, YOYO.indexOf("tl.to(\"#nome\"")));
    await expectSame(YOYO, out);
  });

  it("from() repeated without yoyo, and repeat: -1 until the animation ends", async () => {
    const html = BASE.replace(`tl.from("#nome", { y: 40, duration: 0.5, ease: "power2.out" }, 0.3);`, `tl.from("#nome", { y: 40, x: -20, duration: 0.7, repeat: -1 }, 0.3);`);
    const tw = tweenOf(readSequence(html), "nome");
    expect(tw.unroll).toBe("repeat");
    const out = unroll(html, tw.id);
    // 5 s: 0.3 + 7 × 0.7 = 5.2 covers it.
    expect(out.split(`tl.fromTo("#nome"`).length - 1).toBe(6);
    await expectSame(html, out);
  });

  it("a stagger from the center (yoyo inside it): one tween per element at its own time; elements without id get theirs", async () => {
    const m = readSequence(STARS);
    const st = m.elements.find((e) => e.id === "e1")!.tweens.find((x) => x.method === "from")!;
    expect(st).toMatchObject({ editable: false, unroll: "stagger" });
    const out = unroll(STARS, st.id);
    expect(out).not.toContain("stagger");
    expect(out.match(/ data-hf-id="/g)?.length).toBe(3);
    expect(out.match(/\[data-hf-id="/g)?.length).toBe(3);
    const after = readSequence(out);
    // GSAP spreads `each` × (count − 1) over the distance to the center: 0.3 per step here.
    const starts = after.elements.map((e) => e.tweens.find((x) => x.method === "from" && x.props.includes("scale"))).filter((x) => !!x);
    expect(starts.map((x) => [x.start, x.editable, x.unroll, x.repeat])).toEqual([
      [1.6, true, "repeat", { count: 1, yoyo: true }],
      [1.3, true, "repeat", { count: 1, yoyo: true }],
      [1, true, "repeat", { count: 1, yoyo: true }],
      [1.3, true, "repeat", { count: 1, yoyo: true }],
      [1.6, true, "repeat", { count: 1, yoyo: true }],
    ]);
    await expectSame(STARS, out);
    // Then each one's repeat too.
    const again = unroll(out, starts[0].id);
    await expectSame(STARS, again);
  });

  it("one tween on several elements, no stagger: one per element", async () => {
    const m = readSequence(STARS);
    const many = m.elements.find((e) => e.id === "e4")!.tweens.find((x) => x.method === "to")!;
    expect(many).toMatchObject({ editable: false, unroll: "targets" });
    const out = unroll(STARS, many.id);
    expect(out.match(/tl\.to\(["'].*?["'], \{ y: 300, rotation: 90, duration: 0\.6 \}, 3\);/g)?.length).toBe(5);
    expect(out).toContain(`tl.to('[data-hf-id="`);
    await expectSame(STARS, out);
  });
});

describe("make editable: refused when it cannot be exact", () => {
  const refuses = (html: string, tween: string, reason: string) => {
    let err: unknown;
    try {
      unroll(html, tween);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SequenceEditError);
    expect((err as Error).message).toBe(t("hfEdit.unrollNo", { reason }));
  };
  const nomeTween = (html: string) => tweenOf(readSequence(html), "nome");

  it("a random stagger, a computed repeat, a custom ease on the way back", () => {
    const random = STARS.replace(`stagger: { each: 0.15, from: "center", yoyo: true, repeat: 1 }`, `stagger: { each: 0.15, from: "random" }`);
    const st = readSequence(random).elements.find((e) => e.id === "e1")!.tweens.find((x) => x.method === "from")!;
    expect(st.unroll).toBeUndefined();
    refuses(random, st.id, t("hfEdit.unrollStagger"));
    const computed = YOYO.replace("repeat: 3", "repeat: n");
    expect(nomeTween(computed).unroll).toBeUndefined();
    refuses(computed, nomeTween(computed).id, t("hfEdit.valuesComputed"));
    const steps = YOYO.replace(`ease: "power2.out"`, `ease: "steps(4)"`);
    refuses(steps, nomeTween(steps).id, t("hfEdit.unrollEase", { ease: "steps(4)" }));
  });

  it("later animations placed relative to it, a group that repeats as a whole, a relative value", () => {
    const relative = YOYO.replace(`tl.to("#nome", { opacity: 0, duration: 0.3 }, 4.4);`, `tl.to("#nome", { opacity: 0, duration: 0.3 }, "<");`);
    refuses(relative, nomeTween(relative).id, t("hfEdit.unrollRelative"));
    const group = STARS.replace(`stagger: { each: 0.15, from: "center", yoyo: true, repeat: 1 } }`, `stagger: 0.1, repeat: 2 }`);
    const st = readSequence(group).elements.find((e) => e.id === "e1")!.tweens.find((x) => x.method === "from")!;
    refuses(group, st.id, t("hfEdit.unrollStaggerRepeat"));
    const plus = YOYO.replace(`y: -100, duration: 1, repeat: 3`, `y: "+=100", duration: 1, repeat: 3`);
    refuses(plus, nomeTween(plus).id, t("hfEdit.unrollUnit", { prop: "y" }));
  });

  it("nothing to undo", () => {
    refuses(BASE, nomeTween(BASE).id, t("hfEdit.unrollNothing"));
    expect(nomeTween(BASE).unroll).toBeUndefined();
  });
});
