# Libraries that come with ChrisCut

Five libraries ship with the editor for HyperFrames animations. They are plain browser scripts that define one global, copied into the animation's folder: no CDN, no internet at render time, the same file in the preview and in the render.

| id | global | version | use it for |
| --- | --- | --- | --- |
| `three` | `THREE` | see `list_animation_libs` | 3D scenes: meshes, lights, cameras, materials, shaders. Also on `THREE`: `GLTFLoader`, `RoundedBoxGeometry`, `EffectComposer`, `RenderPass`, `UnrealBloomPass`, `ShaderPass`, `OutputPass`, `RoomEnvironment`, `GTAOPass`, `BokehPass`, `SMAAPass`, `FXAAPass`, `SimplexNoise`, `BufferGeometryUtils`, `SkeletonUtils` |
| `matter` | `Matter` | | 2D physics: things that fall, collide, stack, bounce, hang |
| `cannon` | `CANNON` | | 3D physics, to pair with three.js |
| `d3` | `d3` | | data graphics as SVG: scales, axes, shapes, layouts |
| `toy3d` | `TOY` | | ChrisCut's "toy 3D" kit on three.js (`add_animation_libs` copies `three` with it): characters, sets, props, a handheld camera, `TOY.film(beats)`. A scene with characters told by the narration: read the `chriscut-3d` skill, not this file |

Not included (do not try to load them from a CDN: the user may be offline): PixiJS, p5.js, Rapier, troika-three-text, Lottie.

## Getting them into an animation

1. Create the animation folder and write its `index.html` as usual.
2. Call the editor tool `add_animation_libs` with `folder` (the animation's folder) and `libs` (`["three"]`, `["matter", "d3"]`…). It copies the files to `<folder>/lib/` and returns the tags. `list_animation_libs` lists what is available. Safe to repeat.
3. Put the tags in `<head>`, before your own script, with the path relative to the HTML:

```html
<script src="lib/three.min.js"></script>
<script src="lib/matter.min.js"></script>
<script src="lib/cannon-es.min.js"></script>
<script src="lib/d3.min.js"></script>
```

Never reference a library by a CDN URL, and never copy files out of `node_modules`: `add_animation_libs` is the way. The `lib/` folder belongs to the animation (it travels with it); do not edit its files.

## The one rule: time is the only input

The render asks for frames in any order and the preview scrubs, so a frame must be a pure function of the time `t`. HyperFrames announces each seek with an `hf-seek` event (`e.detail.time`, seconds, composition time); draw from it, and call `renderAt(0)` once at load.

```js
function renderAt(t) { /* draw the frame for t from state derived from t alone */ }
window.addEventListener("hf-seek", (e) => renderAt(e.detail.time));
renderAt(0);
```

- No `requestAnimationFrame`, `setTimeout`/`setInterval`, `Clock`, `performance.now()`, `Date.now()`, `Matter.Runner`, `world.fixedStep()`, `d3.timer` or `d3.transition` as the clock.
- No `Math.random()`: seed a small PRNG (mulberry32) so every render is the same.
- Put `data-duration` on the root element (there may be no GSAP timeline to give the length).
- A `<canvas>` is drawn in composition pixels: its `width`/`height` attributes are its size on screen (no CSS size that differs from them, no `devicePixelRatio`, `renderer.setPixelRatio(1)`). The render has a pixel ratio of 1, and the editor's live preview draws a canvas whose inner size is not its CSS size at the wrong scale until its video is made.
- Slow setup (a model, a simulation): do it once at load. If it is asynchronous, register a promise so the render waits: `window.__hf = window.__hf || {}; window.__hf.buildReady = window.__hf.buildReady || {}; window.__hf.buildReady.scene = loadSomething();`
- Official reference for the protocol: `../hyperframes/references/runtimes.md` ("The seek protocol") and `../hyperframes/references/types/3d.md`.

## three.js

Transparent background so the animation overlays the video: `alpha: true`, clear color alpha 0, and keep the page and the canvas without a background. `preserveDrawingBuffer: true` makes the frame stay readable for the capture.

```html
<canvas id="gl" width="1080" height="1920"></canvas>
<script>
  const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("gl"), alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(1080, 1920, false);
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1080 / 1920, 0.1, 100);
  camera.position.set(0, 0, 8);
  scene.add(new THREE.AmbientLight(0xffffff, 0.6));
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(3, 4, 5); scene.add(key);
  const cube = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial({ color: 0xfc831e, roughness: 0.45 }));
  scene.add(cube);

  function renderAt(t) {
    cube.rotation.set(t * 0.9, t * 1.4, 0);          // everything from t
    cube.position.y = Math.sin(t * 2) * 0.4;
    renderer.render(scene, camera);
  }
  window.addEventListener("hf-seek", (e) => renderAt(e.detail.time));
  renderAt(0);
</script>
```

- Lights and PBR materials (`MeshStandardMaterial`) look best; roughness about 0.45 or more avoids white streaks.
- Soft studio light at no per-frame cost, the biggest quality jump: `scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new THREE.RoomEnvironment(), 0.04).texture;` once at load, then fewer and weaker lamps.
- Contact shadows and depth: `GTAOPass` (ambient occlusion) and `BokehPass` (depth of field) go in an `EffectComposer` before the `OutputPass`. They cost seconds per frame without a graphics card: use them only on a quality variable that the draft leaves off (the `chriscut-3d` skill's tiers do exactly that).
- A glTF model: `new THREE.GLTFLoader().loadAsync("assets/model.glb")` inside a `window.__hf.buildReady` promise; the file stays inside the animation's folder.
- Bloom (`EffectComposer` + `RenderPass` + `UnrealBloomPass` + `OutputPass`): call `composer.render()` instead of `renderer.render`. Post-processing can flatten transparency: check a frame over the video with `screenshot`.
- The render may run on software WebGL (no graphics card, or acceleration set to CPU in Settings): keep scenes light (a few thousand triangles, few lights, one shadow map of 1024 at most), and check the heaviest moment once with `hyperframes snapshot`.
- Ease and choreography: compute them from `t` (`THREE.MathUtils.smoothstep`, `gsap.parseEase("power3.out")(p)` when GSAP is loaded).

## Matter.js and cannon-es: simulate once, look up by time

A physics engine advances step by step, so the state at 2.5 s depends on every step before it. The render may ask for 2.5 s first: simulate the whole animation once at load, in fixed steps, store the poses and read them by time. Same recipe for both engines.

```js
const FPS = 60, DURATION = 3;
const engine = Matter.Engine.create({ gravity: { x: 0, y: 1 } });
const ground = Matter.Bodies.rectangle(540, 1900, 1200, 40, { isStatic: true });
const balls = [];
const rand = (s => () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)(7);   // seeded
for (let i = 0; i < 12; i++) balls.push(Matter.Bodies.circle(200 + rand() * 680, -100 - i * 160, 40, { restitution: 0.55 }));
Matter.Composite.add(engine.world, [ground, ...balls]);

const frames = [];                                     // frames[k][i] = { x, y, a } of ball i
for (let k = 0; k <= DURATION * FPS; k++) {
  frames.push(balls.map((b) => ({ x: b.position.x, y: b.position.y, a: b.angle })));
  Matter.Engine.update(engine, 1000 / FPS);            // fixed step, never the real clock
}

function renderAt(t) {
  const f = frames[Math.min(frames.length - 1, Math.round(t * FPS))];
  balls.forEach((_, i) => { const el = document.getElementById("ball" + i); el.style.transform = `translate(${f[i].x}px, ${f[i].y}px) rotate(${f[i].a}rad)`; });
}
```

- Draw the bodies as DOM/SVG elements positioned from the table, or into a 2D canvas. Use `Matter.Engine`, `Matter.Bodies`, `Matter.Composite`, `Matter.Constraint`; never `Matter.Runner` or `Matter.Render`.
- cannon-es: `const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) });` then `world.step(1 / FPS)` in the same loop (exactly one fixed step per call; **never `world.fixedStep()`: it reads the real clock** and in a fast loop it skips steps, so every render would differ), storing `body.position` and `body.quaternion` per frame; in `renderAt`, copy them to the three.js meshes (`mesh.position.copy(p)`, `mesh.quaternion.copy(q)`; the values are `CANNON.Vec3`/`CANNON.Quaternion`, so copy `x,y,z(,w)`).
- Use `Math.round(t * FPS)` (or interpolate between two stored frames for smooth slow motion). Pick `DURATION` from the root's `data-duration`.
- Anything random (positions, impulses) comes from the seeded PRNG above.

## D3

D3 builds SVG from data. Build the elements once, then update their attributes from `t` in `renderAt`; D3's own `transition()` and `timer` run on the real clock, which the render does not have.

```html
<svg id="chart" width="1080" height="800"></svg>
<script>
  const data = [{ name: "A", v: 42 }, { name: "B", v: 76 }, { name: "C", v: 58 }];
  const x = d3.scaleBand().domain(data.map((d) => d.name)).range([80, 1000]).padding(0.25);
  const y = d3.scaleLinear().domain([0, 100]).range([700, 100]);
  const bars = d3.select("#chart").selectAll("rect").data(data).join("rect")
    .attr("x", (d) => x(d.name)).attr("width", x.bandwidth()).attr("fill", "#fc831e");
  const grow = (t, i) => d3.easeCubicOut(Math.min(1, Math.max(0, (t - 0.3 - i * 0.15) / 0.8)));   // per-bar progress from t
  function renderAt(t) {
    bars.attr("y", (d, i) => y(d.v * grow(t, i))).attr("height", (d, i) => 700 - y(d.v * grow(t, i)));
  }
  window.addEventListener("hf-seek", (e) => renderAt(e.detail.time));
  renderAt(0);
</script>
```

- `d3.interpolate*`, `d3.ease*`, scales, `d3.line`/`d3.arc`/`d3.pie`, `d3.treemap`/`d3.pack` all work: they are pure functions.
- Force layouts: `sim.stop()` then `sim.tick(300)` at load (or step per frame into a table, like the physics engines); never let the simulation run on its own timer.
- The SVG is real DOM, so the sequence editor can still treat the `<svg>`'s container as an element.

## Keep the animation editable

Canvas and WebGL content is drawn by code, so the sequence editor cannot edit what is inside (see "What stays locked" in `chriscut-hyperframes`). Wrap each canvas or SVG block in its own element with an `id`, `class="clip"`, `data-start`, `data-duration`, `data-track-index` and a `data-label` ("3D logo", "Bars"), and give that wrapper its entrance and exit as literal GSAP tweens, so the user can still move, time, fade, crop and hide it. Texts the user may change go in HTML elements bound to variables, not drawn into the canvas. Say in your reply that the inside of the scene is changed by asking you.

## Checklist before `add_hyperframes`

1. Tags in `<head>` point to `lib/…`; the files exist in the folder.
2. Everything is drawn from `hf-seek` time; no clock, no `Math.random`.
3. `hyperframes snapshot` at two or three instants: the frames differ and match what you meant.
4. After `add_hyperframes`, `hyperframes_status` says `ready` and `screenshot` shows it over the video.

Licenses: three.js, Matter.js, cannon-es and toy3d are MIT, D3 is ISC; the notices stay inside the copied files.
