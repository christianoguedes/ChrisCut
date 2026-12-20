# Making sets, props and characters of your own

The kit's sets and characters are examples, not limits. When the story needs a place, an object or a person the kit does not have (a gym, a farm, a workshop, a chef, a police officer), **build it yourself** in the animation's folder, with the same blocks the kit's own sets are made of. Do not settle for a set that does not fit the narration, and do not ask permission to build one: say in the beat sheet which sets and characters are new ("gym (new set)").

Built this way it looks like the rest of the kit by construction: same materials, colours, measures, light and camera rules. `TOY.film` checks every set and character that is not the kit's own and prints what does not match as `toy3d style:` warnings in the console (`TOY.lint`); fix them before showing the frames.

## The style in rules

- **Shapes**: rounded primitives only — boxes with soft corners (`build.box`, radius ~0.02), cylinders, spheres, capsules, tori, a few extrusions. No imported models, no sharp boxes for furniture, no fine detail that disappears at 1080 px. Simplify an object to its 3–8 most recognisable volumes (a treadmill: base, belt, two posts, a handlebar, a screen).
- **Materials**: matte clay, `TOY.clay(colour)` (what `build.box`/`cylinder`/`sphere` use when given a colour). Metal = a light grey clay (`palette.steel`, `{ rough: 0.2 }`), glass = `build.glass()`, screens and windows = `build.picture` (unlit). Never `MeshPhong`/`Physical`/`Toon`, never metalness, never a photo or a downloaded image as texture: draw it on a canvas (`build.picture`, `TOY.canvasTex`).
- **Colours**: from `TOY.palette` (names below). Walls and floors light and warm (`cream`, `warmWall`, `sand`, `mintWall`, `skyWall`, `oak`…), 2–4 saturated accents per set (`red`, `yellow`, `green`, `blue`, `orange`, `purple`, `teal`…), dark neutrals for small parts (`ink`, `slate`, `charcoal`). One accent dominates the set; the characters' shirts must still stand out from it.
- **Measures** (`TOY.size`): the characters are ~1.45 m with short legs and a big head, so furniture is smaller than real: seat `0.3`, table/desk `0.58`, counter/worktop `0.86`, bed `0.46`, door `2.05`. Anything a character sits on, leans on or holds follows these, or the pose will not fit.
- **Layout of an interior**: `build.room({ wall, floorA, floorB, tile, skirting, right })` gives the floor, the back wall (its face at z = -1.8) and a left wall (x = -3.5); `right: true` closes the right side too. The camera looks from +z: keep the open side toward +z, put the tall things against the back wall, the action between z = -1.5 and z = 1, within x = -2.5…2.5 (a vertical frame shows ~2.6 m across in a wide shot).
- **Exteriors**: `build.sky(time)` (a sky dome by time of day), `build.ground(w, d, build.speckle(...))` for grass, sand or concrete, `build.street({ z })` for a road with sidewalks; `exterior: true` in `build.set` so the light follows the sun.
- **Night**: every set takes `o.time` (`"day"`, `"dusk"`, `"night"`). At night lamps, windows and signs glow (`emissive` on their clay) and a few `build.nightLight(group, on, x, y, z)` (at most ~6 per set) light what is around them. `build.isNight(o)` tells you.
- **Text on things**: short, upper case, from `build.text` on a canvas (it uses the film's font); never a real brand, logo or person's name.
- **Weight**: a set is a few hundred meshes at most. Many equal things (books, cans, seats in a stadium) are one `THREE.InstancedMesh` (see the kit's `props.shelf`); lower `{ seg }` on small round things.
- **Everything is a function of time**: no `Math.random` (`TOY.rng(seed)`), no clock. Something that moves in the set (a belt, a fan, water) goes in the set's `update(t)`.

## Palette (`TOY.palette`)

| group | names |
| --- | --- |
| walls, floors | `cream`, `warmWall`, `sand`, `peach`, `mintWall`, `skyWall`, `grey`, `oak`, `wood`, `darkWood`, `tile`, `concrete`, `asphalt`, `grass` |
| accents | `red`, `deepRed`, `coral`, `orange`, `yellow`, `green`, `leaf`, `teal`, `mint`, `sky`, `blue`, `royal`, `purple` |
| neutrals | `white`, `steel`, `slate`, `ink`, `charcoal` |
| skin, hair | `skin1` … `skin5`, `hairBlack`, `hairDark`, `hairBrown`, `hairBlond`, `hairGrey` |

## Building blocks (`TOY.build`)

| block | what it does |
| --- | --- |
| `box(w, h, d, colour, { r, seg, rough, emissive, cast })` | a rounded box (the main brick); centred: put it at `y = h / 2` to stand on the floor |
| `cylinder(rTop, rBottom, h, colour, { seg })`, `sphere(r, colour, { seg })` | round parts |
| `put(group, obj, x, y, z, yaw)` | places and adds `obj`, returns it |
| `picture(w, h, draw, { lit, px })` | a plane with a canvas drawing `(ctx, W, H) => {}`: screens, posters, labels; `lit: true` for paper and boards (shaded), default unlit (screens) |
| `text(ctx, string, x, y, size, { color, align, weight })` | text on a canvas, in the film's font |
| `glass({ color, opacity })` | a glass material (windows, cases, screens of shops) |
| `speckle(base, dots, { repeat, n, seed })` | a speckled texture (asphalt, sand, concrete, carpet) for `ground` or a `box` (`TOY.clay(0xffffff, { map })`) |
| `ground(w, d, texture)` | a flat floor piece |
| `room(o)` | the interior shell (floor + back and side walls); `street({ z })` the exterior road; `sky(time)` the sky dome |
| `nightLight(group, on, x, y, z, { intensity, distance, color })` | a warm light that exists only when `on` |
| `moving(w, h, { speed, time })` | a landscape that slides (a window of a vehicle); call its `userData.update(t)` |
| `updates(f1, f2, …)` | one `update(t)` from several |
| `set(o, { group, bg, anchors, exterior, size, update })` | finishes a set: mood from `o.time`, defaults for the camera |
| `posters.chart/body/map/menu/price`, `screen(bg, dark)`, `board(kind)` | the kit's drawings, to reuse on your own screens and walls |

All the kit's props (`TOY.props.*`, references/kit.md) are bricks too: a gym can use the kit's `mirror`, `waterCooler`, `clock`, `plant`, `sign`.

## Where the code goes

A file per set or character in the animation's folder, loaded after the kit and before `beats.json` is read:

```html
<script src="lib/three.min.js"></script>
<script src="lib/toy3d.min.js"></script>
<script src="sets/gym.js"></script>
```

Then `"type": "gym"` works in `beats.json` like a kit set, and `"type": "chef"` in `cast` for a character. To reuse one in another animation, copy its file. To change a kit set, write a variation (recipe 3) instead of copying its code.

## Recipe 1 — a new set (with a prop of its own)

```js
// sets/gym.js — a gym: mirror wall, treadmills, a dumbbell rack, mats, a weight bench.
(() => {
  const { box, cylinder, sphere, put, picture, text, room, nightLight, isNight, deg } = TOY.build;
  const P = TOY.palette, S = TOY.size;

  /** A treadmill (faces +z): base, belt, two posts, handlebar, a small screen. */
  TOY.props.treadmill = (o = {}) => {
    const g = new THREE.Group();
    put(g, box(0.75, 0.14, 1.7, P.ink, { r: 0.04 }), 0, 0.07, 0);
    put(g, box(0.6, 0.02, 1.5, P.charcoal), 0, 0.15, 0.05);
    for (const s of [-1, 1]) put(g, box(0.06, 1.0, 0.06, P.slate), s * 0.34, 0.6, -0.72);
    put(g, box(0.8, 0.06, 0.3, P.slate, { r: 0.025 }), 0, 1.1, -0.66);
    const scr = put(g, picture(0.32, 0.15, (c, W, H) => { c.fillStyle = "#0e2a1f"; c.fillRect(0, 0, W, H); text(c, o.speed ?? "8 KM/H", W / 2, H / 2, H * 0.45, { color: "#53f29a" }); }, { px: 256 }), 0, 1.15, -0.5);
    scr.rotation.x = -0.6;
    return g;
  };

  /** A dumbbell lying along x. */
  const dumbbell = (colour, k = 1) => {
    const g = new THREE.Group();
    put(g, cylinder(0.018, 0.018, 0.3, P.steel, { seg: 10, rough: 0.2 }), 0, 0, 0).rotation.z = Math.PI / 2;
    for (const s of [-1, 1]) put(g, cylinder(0.06 * k, 0.06 * k, 0.07, colour, { seg: 16 }), s * 0.13, 0, 0).rotation.z = Math.PI / 2;
    return g;
  };

  TOY.sets.gym = (o = {}) => {
    const night = isNight(o);
    const g = room({ wall: o.wall ?? P.skyWall, skirting: P.steel, floorA: "#4a5160", floorB: "#444b59", tile: 0.6 });
    put(g, TOY.props.mirror({ w: 3.4, h: 1.5, frame: P.slate }), -0.6, 1.55, -1.78);
    put(g, TOY.props.sign(o.sign ?? "ACADEMIA", { w: 1.6, h: 0.36, bg: "#2f6fb8" }), -0.6, 2.75, -1.76);
    put(g, TOY.props.treadmill(), -2.0, 0, -0.9);
    put(g, TOY.props.treadmill(), -1.0, 0, -0.9);
    // Rack with three pairs of dumbbells.
    put(g, box(1.2, 0.05, 0.4, P.ink), 1.3, 0.55, -1.45);
    put(g, box(1.2, 0.05, 0.4, P.ink), 1.3, 0.3, -1.45);
    for (const s of [-1, 1]) put(g, box(0.05, 0.6, 0.4, P.slate), 1.3 + s * 0.58, 0.3, -1.45);
    [P.red, P.yellow, P.blue].forEach((c, i) => { put(g, dumbbell(c, 0.8 + i * 0.15), 0.95 + i * 0.35, 0.62, -1.4, Math.PI / 2); put(g, dumbbell(c, 0.8 + i * 0.15), 0.95 + i * 0.35, 0.37, -1.4, Math.PI / 2); });
    // Mats, an exercise ball, a weight bench.
    put(g, box(1.6, 0.03, 0.9, P.green, { r: 0.01 }), 1.2, 0.015, 0.1);
    put(g, sphere(0.3, P.purple), 2.3, 0.3, -0.6);
    put(g, box(0.36, 0.08, 1.1, P.red, { r: 0.04 }), 0.1, 0.32, 0.3);
    for (const z of [-0.4, 0.4]) put(g, box(0.06, 0.3, 0.3, P.slate), 0.1, 0.15, 0.3 + z);
    put(g, TOY.props.waterCooler(), 2.8, 0, -1.4);
    put(g, TOY.props.clock({ r: 0.18 }), 1.3, 2.7, -1.77);
    for (const x of [-1.5, 1.2]) put(g, TOY.props.pendant({ on: night, color: P.yellow }), x, 3.0, -0.2);
    nightLight(g, night, 0, 2.4, 0.8, { intensity: 4, distance: 5 });
    return TOY.build.set(o, { group: g, bg: o.background ?? P.skyWall,
      anchors: {
        center: { pos: [0, 0, 0.6], yaw: 0, look: [-0.3, 1.1, -0.6] },
        treadmill: { pos: [-1.0, 0.16, -0.8], yaw: 0, look: [-1.0, 1.3, -0.8] },
        treadmill2: { pos: [-2.0, 0.16, -0.8], yaw: 0 },
        mat: { pos: [1.2, 0.03, 0.1], yaw: deg(-20) },
        bench: { pos: [0.1, 0.06, 0.6], yaw: 0, sit: true },
        rack: { pos: [1.3, 0, -0.9], yaw: Math.PI, look: [1.3, 0.6, -1.4] },
        front: { pos: [0, 0, 1.4], yaw: 0 },
      } });
  };
})();
```

- A character on the treadmill: `{ "at": "treadmill", "action": "walk" }`; anchors with a `y` above 0 put the feet on that surface.
- Name anchors for what happens there, add `look` where the camera should aim, mark seats with `sit: true` (the character sits by itself, `action: "sit"`).

## Recipe 2 — a new character

Most people are options (references/beats.md › Characters: hair `tuft`, `short`, `long`, `curly`, `bun`, `bald`; `beard`, `mustache`, `glasses`; `hat`: `cap`, `beanie`, `hardhat`; `build`: `slim`, `heavy`; `skirt`; `coat`; colours from the palette). The ready-made ones are `TOY.characters.kid`, `elder`, `doctor`, `worker`, `student`, `presenter`: `"cast": { "ana": { "type": "student", "shirt": 15241295 } }`. Something no option gives — a chef's hat, a backpack, a badge — is built with the same blocks and attached to a joint (`head`, `spine`, `handL`/`handR`, `hips`), so it follows every pose:

```js
// sets/chef.js — a chef: white coat, a tall hat of soft puffs, a moustache.
(() => {
  const { cylinder, sphere, put } = TOY.build;
  const P = TOY.palette;
  TOY.characters.chef = (o = {}) => {
    const c = TOY.character(Object.assign({ coat: true, hair: "short", hairColor: P.hairDark, mustache: true, build: "heavy", pants: P.ink }, o));
    const hat = new THREE.Group();
    put(hat, cylinder(0.2, 0.19, 0.2, P.white, { seg: 28 }), 0, 0, 0);
    for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; put(hat, sphere(0.1, P.white, { seg: 16 }), Math.cos(a) * 0.12, 0.14, Math.sin(a) * 0.12); }
    put(hat, sphere(0.12, P.white, { seg: 16 }), 0, 0.17, 0);
    hat.position.set(0, 0.3, -0.03); hat.rotation.x = -0.15;
    c.joints.head.add(hat);
    return c;
  };
})();
```

- Head space: the skull is a sphere of radius 0.3 at the head's origin, the face toward +z. Spine space: the chest is at y ≈ 0.2–0.4, the front at z ≈ 0.2. A held object goes in a hand (`c.joints.handR.add(obj)`) or uses the prop modes of beats.json.
- Different people should differ in silhouette first (build, hair, hat), then in colour.

## Recipe 3 — a variation of a kit set

```js
// sets/jazz-cafe.js — the kit's café at night, with a small stage and a sign.
(() => {
  const { box, put, deg } = TOY.build;
  const P = TOY.palette;
  TOY.sets.jazzCafe = (o = {}) => {
    const s = TOY.sets.cafe(Object.assign({ time: "night", wall: P.darkWood }, o));
    put(s.group, box(1.6, 0.18, 1.0, P.deepRed, { r: 0.03 }), 2.2, 0.09, -1.2);
    put(s.group, TOY.props.sign(o.sign ?? "JAZZ", { w: 0.9, h: 0.3, bg: "#16171b", fg: "#ffd83a" }), 2.2, 2.3, -1.76);
    TOY.build.nightLight(s.group, true, 2.2, 1.8, -0.6, { intensity: 5, distance: 4, color: 0xffb070 });
    s.anchors.stage = { pos: [2.2, 0.18, -1.2], yaw: deg(-15), look: [2.2, 1.2, -1.2] };
    return s;
  };
})();
```

## Before showing it

1. `hyperframes snapshot` a beat in the new set (wide, and the closest shot you use) and look: does it read as the place at first glance, at phone size? Is anything floating, cut, or inside a wall? Do the characters stand out from the set?
2. No `toy3d style:` warning in the console; no error.
3. The same checks as any scene (references/review.md).
