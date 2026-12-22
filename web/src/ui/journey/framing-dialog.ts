/**
 * The frame of one shot adjusted by hand before the build (docs/AI-JOURNEY.md 13): the auto
 * reframe window's own look and geometry, over the draft: drag the frame (height and side),
 * centre the person, choose who is followed, how close and how much the camera moves.
 * Everything set here is this shot's ("Apply to every shot" makes it everyone's).
 * Nothing touches the project: `apply` gives the values back.
 */
import { cropFor, offsetFor, reframeGeometry, type ReframeFraming } from "../../../../src/core/reframe.js";
import type { ShotFraming } from "../../../../src/core/journey-draft.js";
import { t } from "../../../../src/i18n/index.js";
import { api } from "../../api.js";
import { h } from "../dom.js";
import { iconButton, inlineIcon } from "../icons.js";
import { seg } from "./controls.js";

type Box = [number, number, number, number];
type Size = { width: number; height: number };
type Position = "center" | "left" | "right";

export interface FramingAdjust {
  shot: ShotFraming;
  framing: ReframeFraming;
  smoothness: NonNullable<ShotFraming["smoothness"]>;
  position: Position;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function openFramingDialog(o: { n: number; title: string; asset: string; at: number; source: Size; frame: Size; people: Box[]; box: Box | null; value: FramingAdjust; many: boolean; apply(v: FramingAdjust, all: boolean): void }): () => void {
  let { framing, smoothness, position } = o.value;
  let box = o.box;
  let picked = !!o.value.shot.target;
  let center = !!o.value.shot.center;
  let offset = o.value.shot.offset ?? { x: 0, y: 0 };
  const ratio = o.source.width / o.source.height;
  // The picture fits the window whatever its shape.
  const sw = Math.round(Math.min(680, window.innerWidth * 0.52, window.innerHeight * 0.62 * ratio));
  const url = api.reframeAssetFrameUrl(o.asset, o.at);
  const win = h("div", { class: "rf-win" });
  const grip = h("button", { type: "button", class: "rf-grip", "data-act": "frame-grip" });
  const boxes = h("div", { class: "rf-boxes" });
  const stage = h("div", { class: "rf-stage", style: `width:${sw}px;height:${Math.round(sw / ratio)}px` }, h("img", { class: "rf-img", src: url, alt: "", draggable: "false" }), win, boxes, grip);
  const mh = Math.min(300, window.innerHeight * 0.36);
  const mr = o.frame.width / o.frame.height;
  const mw = Math.min(300, mh * mr);
  const miniImg = h("img", { class: "rf-mini-img", src: url, alt: "", draggable: "false" });
  const mini = h("div", { class: "rf-mini", "data-act": "frame-mini", style: `width:${mw}px;height:${mw / mr}px` }, miniImg);
  const controls = h("div", { class: "rf-controls" });

  const windowNow = () => cropFor(box, framing, o.source, o.frame, position, center ? { center: true } : { offset });
  const moveTo = (u: number, v: number) => {
    if (!box || center) return;
    const g = reframeGeometry(o.source, o.frame, framing);
    offset = offsetFor(box, g, clamp(u, g.u[0], g.u[1]), clamp(v, g.v[0], g.v[1]));
    draw();
  };
  const draw = () => {
    const w = windowNow();
    Object.assign(win.style, { left: `${w.left * 100}%`, top: `${w.top * 100}%`, width: `${w.width * 100}%`, height: `${w.height * 100}%` });
    win.classList.toggle("movable", !!box && !center);
    win.classList.toggle("locked", center);
    grip.hidden = !box;
    grip.classList.toggle("locked", center);
    grip.setAttribute("aria-disabled", String(center));
    grip.replaceChildren(inlineIcon(center ? "lock" : "move", 16));
    const tip = center ? t("reframe.lockedTip") : t("reframe.moveTip");
    grip.dataset.tip = tip;
    grip.setAttribute("aria-label", tip);
    Object.assign(grip.style, { left: `${(w.left + w.width / 2) * 100}%`, top: `${(w.top + w.height) * 100}%` });
    const iw = mw / w.width;
    const ih = mw / mr / w.height;
    Object.assign(miniImg.style, { width: `${iw}px`, height: `${ih}px`, left: `${-w.left * iw}px`, top: `${-w.top * ih}px` });
    reset.hidden = center || !box || (!offset.x && !offset.y);
  };
  const reset = iconButton("undo", t("reframe.offsetReset"), () => {
    offset = { x: 0, y: 0 };
    draw();
  }, { cls: "sm flat", data: { act: "frame-reset" } });

  const paintBoxes = () => {
    boxes.replaceChildren(
      ...(o.people.length < 2
        ? []
        : o.people.map((p, i) => {
            const on = !!box && box.join() === p.join();
            const b = h("button", { type: "button", class: `rf-box${on ? " sel" : ""}${p[1] < 0.06 ? " low-tag" : ""}`, "data-act": "frame-person", "aria-label": t("reframe.person", { n: i + 1 }), "aria-pressed": String(on), "data-tip": t("reframe.followThis"), style: `left:${p[0] * 100}%;top:${p[1] * 100}%;width:${(p[2] - p[0]) * 100}%;height:${(p[3] - p[1]) * 100}%` }, h("span", { class: "rf-tag" }, String(i + 1)));
            b.onclick = () => {
              box = p;
              picked = true;
              paint();
            };
            return b;
          })),
    );
  };
  const row = (k: string, el: HTMLElement) => [h("span", { class: "rf-k" }, k), el];
  const paint = () => {
    const centerIn = h("input", { type: "checkbox", checked: center, "data-act": "frame-center", "aria-label": t("reframe.centerTip") });
    centerIn.onchange = () => {
      center = centerIn.checked;
      draw();
    };
    controls.replaceChildren(
      ...(box
        ? row(t("reframe.center"), h("div", { class: "rf-pos" }, h("label", { class: "sw", "data-tip": t("reframe.centerTip") }, centerIn, h("i", {})), reset))
        : row(t("journey.framing.position"), seg((["left", "center", "right"] as const).map((v) => ({ value: v, label: t(`journey.value.framing.position.${v}` as "journey.value.framing.position.center") })), position, (v) => ((position = v as Position), paint()), { act: "frame-position" }))),
      ...row(t("journey.framing.framing"), seg((["tight", "medium", "wide"] as const).map((v) => ({ value: v, label: t(`journey.value.framing.framing.${v}` as "journey.value.framing.framing.tight") })), framing, (v) => ((framing = v as ReframeFraming), paint()), { act: "frame-framing" })),
      ...row(t("journey.framing.smoothness"), seg(["low", "mid", "high"].map((v) => ({ value: v, label: t(`journey.value.framing.smoothness.${v}` as "journey.value.framing.smoothness.low"), tip: t(`journey.framing.smoothTip.${v}` as "journey.framing.smoothTip.low") })), smoothness, (v) => ((smoothness = v as FramingAdjust["smoothness"]), paint()), { act: "frame-smoothness" })),
    );
    paintBoxes();
    draw();
  };

  let from: { x: number; y: number; u: number; v: number } | null = null;
  const end = () => {
    from = null;
    stage.classList.remove("dragging");
  };
  for (const el of [win, grip] as HTMLElement[]) {
    el.addEventListener("pointerdown", (e) => {
      if (!box || center || e.button !== 0) return;
      const w = windowNow();
      from = { x: e.clientX, y: e.clientY, u: w.left + w.width / 2, v: w.top + w.height / 2 };
      el.setPointerCapture(e.pointerId);
      stage.classList.add("dragging");
      e.preventDefault();
    });
    el.addEventListener("pointermove", (e) => {
      if (!from) return;
      const r = stage.getBoundingClientRect();
      moveTo(from.u + (e.clientX - from.x) / Math.max(1, r.width), from.v + (e.clientY - from.y) / Math.max(1, r.height));
    });
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  }
  grip.addEventListener("keydown", (e) => {
    const by = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key];
    if (!by) return;
    e.preventDefault();
    const w = windowNow();
    moveTo(w.left + w.width / 2 + by[0] * 0.01, w.top + w.height / 2 + by[1] * 0.01);
  });

  const apply = (all: boolean) => {
    const moved = !center && !!box && (offset.x !== 0 || offset.y !== 0);
    o.apply(
      {
        shot: { ...(picked && box ? { target: o.value.shot.target && o.value.shot.target.box.join() === box.join() ? o.value.shot.target : { t: o.at, box } } : {}), ...(center ? { center: true } : moved ? { offset } : {}), checked: true },
        framing,
        smoothness,
        position,
      },
      all,
    );
    close();
  };
  const dlg = h(
    "dialog",
    { class: "reframe-dlg jm-frame-dlg", "aria-label": t("journey.framing.adjust") },
    h("header", {}, h("span", { class: "rf-head-ico" }, inlineIcon("target", 16)), h("h2", {}, t("journey.framing.adjust")), h("span", { class: "rf-sub" }, `${o.n} · ${o.title}`), h("span", { class: "spacer" }), iconButton("close", t("common.close"), () => close(), { cls: "flat", key: "Esc" })),
    h("div", { class: "body" }, h("div", { class: "rf-left" }, stage), h("div", { class: "rf-right" }, mini, controls)),
    h(
      "footer",
      {},
      h("span", { class: "spacer" }),
      h("button", { type: "button", class: "btn", onclick: () => close() }, t("common.cancel")),
      ...(o.many ? [h("button", { type: "button", class: "btn", "data-act": "frame-apply-all", "data-tip": t("journey.framing.applyAllTip"), onclick: () => apply(true) }, t("journey.framing.applyAll"))] : []),
      h("button", { type: "button", class: "btn primary", "data-act": "frame-apply", onclick: () => apply(false) }, t("journey.framing.apply")),
    ),
  );
  // Its keys are its own: the journey's Ctrl+Enter and Ctrl+Z wait behind it.
  dlg.addEventListener("keydown", (e) => e.stopPropagation());
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  let gone = false;
  function close(): void {
    if (gone) return;
    gone = true;
    if (dlg.open) dlg.close();
    dlg.remove();
  }
  document.body.append(dlg);
  paint();
  dlg.showModal();
  if (box) grip.focus();
  return close;
}
