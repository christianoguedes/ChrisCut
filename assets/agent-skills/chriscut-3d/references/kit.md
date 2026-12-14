# The TOY API (beyond `film`)

`TOY.film()` covers most scenes. When a scene needs something it does not have (another set, a special prop, a move written by hand), write the page with the pieces below instead. The rules of the seek protocol stay: everything from `t`, no clock, no `Math.random` (use `TOY.rng(seed)`), register `window.__timelines["main"]`, render in `hf-seek`, and finish the setup inside a `window.__hf.buildReady` promise.

```js
const S = TOY.stage({ quality: "auto", width: 1080, height: 1920, background: 0xf1efea }); // renderer, scene, camera, lights, post
const shop = TOY.sets.pharmacy({ sign: "FARMÁCIA" }); S.scene.add(shop.group);           // { group, anchors, bg, size, view, span, update? }
const ana = TOY.character({ shirt: 0x58b98f, hair: "bun", seed: 3 }); S.scene.add(ana.root);
ana.root.position.set(...shop.anchors.counterLeft.pos); ana.root.rotation.y = shop.anchors.counterLeft.yaw;
const perf = TOY.timeline([{ t: 0, action: "talk", expr: "happy" }, { t: 2, action: "shock", expr: "shock" }], { seed: 4 });
const rig = TOY.cameraRig([
  { t0: 0, t1: 2, from: { pos: [0, 1.6, 6], look: [0, 1, 0], fov: 36 }, to: { pos: [0, 1.5, 4.8], look: [0, 1, 0] }, shake: { amp: 1 }, dutch: [2, -1] },
  { t0: 2, t1: 4, ...TOY.shot({ size: "close", move: "pushIn" }, { point: new THREE.Vector3(-0.6, 1.36, 0.05), yaw: 0.8 }, 2), punch: 1 },
]);
function renderAt(t) {
  const r = perf(t); ana.setPose(r.pose); ana.setExpression(r.expr);
  shop.update?.(t); rig(S, t); S.render();
}
window.__hf = window.__hf || {}; window.__hf.buildReady = window.__hf.buildReady || {};
window.__hf.buildReady.scene = (async () => { renderAt(0); await S.renderer.compileAsync(S.scene, S.camera); })();
window.addEventListener("hf-seek", (e) => renderAt(e.detail.time));
```

| piece | what it gives |
| --- | --- |
| `TOY.stage(o)` | `{ renderer, scene, camera, key, quality, render(), setFocus(dist, aperture), fitShadow(center, size) }`; `o.quality`: `auto`/`draft`/`standard`/`high` |
| `TOY.character(o)` | `{ root, joints, setPose(pose), setExpression(expr), reach("L" \| "R", worldPoint, pole?), handWorld(side) }`; `joints`: body, hips, spine, neck, head, armL/R, elbowL/R, handL/R, legL/R, kneeL/R |
| `TOY.actions.<name>(u, opts)` | a pose at local time `u`: `{ joint: [x, y, z] radians, bodyPos: [x, y, z] }`; `TOY.blendPose(a, b, k)` mixes two |
| `TOY.expressions.<name>` | face presets; `setExpression({ mouth, eyes, brows, browTilt, blink })`, mouths: smile, grin, grit, open, o, frown, flat, shout |
| `TOY.timeline(keys, { seed })` | `t → { pose, expr }` with cross-fades (`blend`, default 0.18 s) and automatic blinks |
| `TOY.props.*` | `sign(text, o)`, `medBox(label, o)`, `counter`, `shelf`, `window`, `clock` (`userData.update(t)`), `floor`, `blob(r)` (soft contact shadow), `ladder`, `plant`, `table`, `sofa`, `frame`, `door` — each returns an `Object3D` |
| `TOY.sets.*` | `pharmacy`, `room`, `studio`, `crowd`; `anchors[name] = { pos, yaw, look?, scale? }` |
| `TOY.cameraRig(shots, { seed })` | `(stage, t) => shot`: cuts, easing (`ease`: inOut, out, in, linear, back, elastic), `shake`, `dutch`, `punch`, `focus`, `aperture` |
| `TOY.shot(words, target, seed, aspect)` | `{ from, to, shake, dutch, punch, aperture }` from camera words (references/beats.md) |
| helpers | `TOY.rng(seed)`, `TOY.noise1(seed)`, `TOY.ease`, `TOY.clamp`, `TOY.lerp`, `TOY.smooth`, `TOY.clay(color, { rough, map })`, `TOY.mesh(geo, mat)`, `TOY.canvasTex(w, h, draw)`, `TOY.setFont(family)` |

Mixing both: `TOY.film()` resolves to `{ renderAt, stage, spec }`; to add an object to a film, `const f = await TOY.film({...}); f.stage.scene.add(obj)` and animate it by wrapping `f.renderAt`. Keep additions few: every mesh costs time on software WebGL.
