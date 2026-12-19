/*!
 * toy3d.js 0.3.0 — ChrisCut's "toy 3D" kit for HyperFrames animations (docs/PLAN-3D.md).
 * Copyright (c) 2026 ChrisCut. MIT License.
 *
 * One global, TOY, on top of THREE (the editor's bundled three.min.js, which
 * must load first). Everything that moves is a pure function of time t (the
 * HyperFrames seek protocol): no Math.random, no clock, no requestAnimationFrame.
 *
 *   TOY.film(spec)        a whole animation from a beat sheet (beats.json): sets, cast, props,
 *                         labels and camera per beat; registers the timeline, waits for fonts,
 *                         compiles and answers hf-seek. Most animations need only this.
 *   TOY.stage(o)          renderer, scene, camera, lights and post-processing by quality tier
 *   TOY.character(o)      rigged primitive character with a face; reach() for IK hands
 *   TOY.characters.*      ready-made people (kid, elder, doctor, worker, student, presenter); add your own
 *   TOY.palette, TOY.size the house colours and measures; TOY.build.* the blocks the kit's sets are made of;
 *   TOY.lint(set)         what would not look like the kit (film() prints it as "toy3d style:" warnings)
 *   TOY.actions.*         pose generators: idle, talk, tug, shock, point, fall, cheer, walk, wave, think, jump, hold, sit
 *   TOY.expressions.*     named faces: neutral, happy, grin, grit, shout, shock, sad, angry, think, worried
 *   TOY.timeline(keys)    action/expression keys → pose at t, with cross-fades and blinks
 *   TOY.props.*           sign, medBox, counter, shelf, window, clock, floor, blob, ladder, plant, table, sofa, frame, door,
 *                         and everyday things (chair, desk, laptop, fridge, car, tree, house, shopFront, gasPump… see props)
 *   TOY.sets.*            a group plus named anchors (sit: true = a seat), o.time "day" | "dusk" | "night":
 *                         pharmacy, room, studio, crowd, kitchen, bedroom, bathroom, homeOffice, houseFront, office,
 *                         meeting, bank, clinic, classroom, supermarket, shop, cafe, gasStation, shopStreet, park,
 *                         carInterior, bus, stage, desk
 *   TOY.cameraRig(shots)  explicit shots with easing, handheld shake, dutch roll, punch, focus
 *   TOY.shot(spec, tgt)   a shot from words ("close" on a character, "wide" on an anchor, "pushIn")
 */
(function () {
  "use strict";
  const T = THREE;
  const TAU = Math.PI * 2;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const lerp = (a, b, k) => a + (b - a) * k;
  const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
  const ease = {
    linear: (x) => x,
    inOut: (x) => { x = clamp(x, 0, 1); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; },
    out: (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3),
    in: (x) => Math.pow(clamp(x, 0, 1), 3),
    back: (x) => { x = clamp(x, 0, 1); const c = 1.70158; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); },
    elastic: (x) => { x = clamp(x, 0, 1); return x === 0 || x === 1 ? x : Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * (TAU / 3)) + 1; },
  };

  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let r = Math.imul(s ^ (s >>> 15), 1 | s);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Smooth deterministic noise in [-1, 1]: a few seeded sines (cheap, seekable). */
  function noise1(seed) {
    const r = rng(seed);
    const parts = [0, 1, 2, 3].map((i) => ({ f: (0.35 + r() * 0.5) * Math.pow(1.9, i), p: r() * TAU, a: Math.pow(0.55, i) }));
    const norm = parts.reduce((s, p) => s + p.a, 0);
    return (t) => parts.reduce((s, p) => s + p.a * Math.sin(TAU * p.f * t + p.p), 0) / norm;
  }

  // ---------------------------------------------------------------- materials
  const matCache = new Map();
  function clay(color, o = {}) {
    const key = `${color}|${o.rough ?? 0.62}|${o.emissive ?? ""}|${o.map ? o.map.uuid : ""}|${o.transparent ? 1 : 0}`;
    if (!o.map && matCache.has(key)) return matCache.get(key);
    const m = new T.MeshStandardMaterial({
      color, roughness: o.rough ?? 0.62, metalness: 0, map: o.map || null,
      transparent: !!o.transparent, emissive: o.emissive ? new T.Color(o.emissive) : new T.Color(0), emissiveIntensity: o.emissiveIntensity ?? 1,
      envMapIntensity: o.env ?? 0.55,
    });
    if (!o.map) matCache.set(key, m);
    return m;
  }
  function mesh(geo, mat, o = {}) {
    const m = new T.Mesh(geo, mat);
    m.castShadow = o.cast !== false;
    m.receiveShadow = o.receive !== false;
    return m;
  }
  function canvasTex(w, h, draw, o = {}) {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    draw(g, w, h);
    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 4;
    if (o.repeat) { tex.wrapS = tex.wrapT = T.RepeatWrapping; tex.repeat.set(o.repeat[0], o.repeat[1]); }
    tex.userData = { canvas: c, ctx: g };
    return tex;
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  // Canvas texts use this family list; film({ font }) or TOY.setFont() puts a loaded font first.
  let FONT = '"Work Sans","Poppins","Montserrat","Arial Black","Helvetica Neue",Arial,sans-serif';
  function setFont(family) { if (family) FONT = `"${family}",` + FONT; }

  // ---------------------------------------------------------------- stage
  /**
   * quality: "draft" (no shadow maps, no AO: today's software-WebGL budget),
   *          "standard" (soft shadow maps + environment light),
   *          "high" (standard + GTAO ambient occlusion + depth of field + SMAA).
   */
  /** The WebGL renderer's name ("" when unknown): tells a graphics card from software (SwiftShader). */
  function glRenderer() {
    try {
      const gl = document.createElement("canvas").getContext("webgl2") || document.createElement("canvas").getContext("webgl");
      const e = gl && gl.getExtension("WEBGL_debug_renderer_info");
      return e ? String(gl.getParameter(e.UNMASKED_RENDERER_WEBGL)) : "";
    } catch (err) { return ""; }
  }
  /**
   * "auto" → "draft" in ChrisCut's live preview (served under /hf/), "high" when the
   * page draws on a graphics card, "standard" in software WebGL (docs/PLAN-3D.md, 6.2).
   */
  function resolveQuality(q) {
    if (q === "draft" || q === "standard" || q === "high") return q;
    if (/^\/hf\//.test(location.pathname)) return "draft";
    return /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i.test(glRenderer()) ? "standard" : "high";
  }

  function stage(o = {}) {
    const W = o.width || 1080, H = o.height || 1920;
    const q = resolveQuality(o.quality || "auto");
    const canvas = o.canvas || document.getElementById("gl");
    const renderer = new T.WebGLRenderer({ canvas, antialias: q === "draft", alpha: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.toneMapping = T.NeutralToneMapping;
    renderer.toneMappingExposure = o.exposure ?? 1.0;
    renderer.shadowMap.enabled = q !== "draft";
    renderer.shadowMap.type = T.VSMShadowMap;

    const scene = new T.Scene();
    scene.background = new T.Color(o.background ?? 0xf3f1ec);
    const camera = new T.PerspectiveCamera(o.fov ?? 38, W / H, 0.05, 200);

    // Environment light: soft, from every side, the "clay" look.
    const pmrem = new T.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new T.RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = o.envIntensity ?? 0.75;

    const hemi = new T.HemisphereLight(0xffffff, 0xd8cfc2, 0.9);
    scene.add(hemi);
    const key = new T.DirectionalLight(0xfff4e6, 2.1);
    key.position.set(-3.5, 7, 5.5);
    key.castShadow = q !== "draft";
    const sm = q === "high" ? 2048 : 1024;
    key.shadow.mapSize.set(sm, sm);
    key.shadow.radius = q === "high" ? 10 : 6;
    key.shadow.blurSamples = q === "high" ? 16 : 10;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    const sc = key.shadow.camera;
    sc.left = -6; sc.right = 6; sc.top = 6; sc.bottom = -6; sc.near = 0.5; sc.far = 30;
    scene.add(key); scene.add(key.target);
    const fill = new T.DirectionalLight(0xdfe8ff, 0.55);
    fill.position.set(5, 3, 2);
    scene.add(fill);

    let composer = null, gtao = null, bokeh = null;
    if (q !== "draft") {
      const rt = new T.WebGLRenderTarget(W, H, { type: T.HalfFloatType, samples: q === "high" ? 4 : 4 });
      composer = new T.EffectComposer(renderer, rt);
      composer.setPixelRatio(1);
      composer.setSize(W, H);
      composer.addPass(new T.RenderPass(scene, camera));
      if (q === "high") {
        gtao = new T.GTAOPass(scene, camera, W, H);
        gtao.output = T.GTAOPass.OUTPUT.Default;
        gtao.blendIntensity = 1.0;
        gtao.updateGtaoMaterial({ radius: 0.35, distanceExponent: 1.4, thickness: 1.2, scale: 1.0, samples: 12 });
        gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
        composer.addPass(gtao);
        bokeh = new T.BokehPass(scene, camera, { focus: 4, aperture: 0.0, maxblur: 0.008 });
        composer.addPass(bokeh);
      }
      composer.addPass(new T.OutputPass());
    }

    function setFocus(dist, aperture) {
      if (!bokeh) return;
      bokeh.uniforms.focus.value = dist;
      bokeh.uniforms.aperture.value = aperture;
      bokeh.enabled = aperture > 0;
    }
    function render() {
      if (composer) composer.render(); else renderer.render(scene, camera);
    }
    function fitShadow(center, size) {
      key.target.position.copy(center);
      key.position.copy(center).add(new T.Vector3(-3.5, 7, 5.5));
      sc.left = -size; sc.right = size; sc.top = size; sc.bottom = -size; sc.updateProjectionMatrix();
    }
    // Light per set (a set's mood: day, dusk, night, indoorNight, stage; none = these defaults).
    const base = { hemi: [hemi.color.getHex(), hemi.groundColor.getHex(), hemi.intensity], key: [key.color.getHex(), key.intensity], fill: [fill.color.getHex(), fill.intensity], env: scene.environmentIntensity, exposure: renderer.toneMappingExposure };
    let moodNow = null;
    function setMood(m) {
      if (m === moodNow) return;
      moodNow = m;
      const x = Object.assign({}, base, m || {});
      hemi.color.setHex(x.hemi[0]); hemi.groundColor.setHex(x.hemi[1]); hemi.intensity = x.hemi[2];
      key.color.setHex(x.key[0]); key.intensity = x.key[1]; fill.color.setHex(x.fill[0]); fill.intensity = x.fill[1];
      scene.environmentIntensity = x.env; renderer.toneMappingExposure = x.exposure;
    }
    return { renderer, scene, camera, key, fill, hemi, composer, gtao, bokeh, quality: q, W, H, render, setFocus, fitShadow, setMood };
  }

  // ---------------------------------------------------------------- character
  const MOUTHS = ["smile", "grin", "grit", "open", "o", "frown", "flat", "shout"];
  /**
   * A rigged character made of primitives. Facing +Z, feet at y = 0.
   * opts: skin, shirt, pants, shoes, hair ("tuft" | "short" | "long" | "curly" | "bun" | "bald" | "none"), hairColor,
   *       mustache, beard, glasses, bowtie, coat (lab coat over the shirt), skirt (+ skirtColor),
   *       hat ("cap" | "beanie" | "hardhat") + hatColor, build ("slim" | "regular" | "heavy"), scale, seed.
   */
  function character(opts = {}) {
    const o = Object.assign({ skin: 0xf1d3b3, shirt: 0xf2c933, pants: 0x2a5f9e, shoes: 0x222222, hair: "tuft", hairColor: 0x6b3f22, scale: 1, seed: 1 }, opts);
    const root = new T.Group();
    const body = new T.Group(); // everything that leans/jumps
    root.add(body);
    const skin = clay(o.skin, { rough: 0.7 });
    const shirt = clay(o.coat ? 0xf7f7f4 : o.shirt);
    const pants = clay(o.pants);
    const shoes = clay(o.shoes, { rough: 0.5 });
    const dark = clay(0x1b1b1f, { rough: 0.35 });

    const BW = { slim: 0.86, heavy: 1.24 }[o.build] ?? 1; // body width
    const hips = new T.Group(); hips.position.y = 0.62; body.add(hips);
    const pelvis = mesh(new T.CylinderGeometry(0.205, 0.2, 0.14, 32), pants); pelvis.position.y = 0.03; pelvis.scale.set(BW, 1, BW); hips.add(pelvis);
    const spine = new T.Group(); spine.position.y = 0.06; hips.add(spine);
    const torso = mesh(new T.CapsuleGeometry(0.2, 0.26, 8, 32), shirt); torso.position.y = 0.2; torso.scale.set(BW, 1, BW * (BW > 1 ? 1.08 : 1)); spine.add(torso);
    if (o.skirt) {
      const sk = mesh(new T.CylinderGeometry(0.2 * BW, 0.34 * BW, 0.4, 32, 1, true), new T.MeshStandardMaterial({ color: o.skirtColor ?? o.pants, roughness: 0.62, side: T.DoubleSide, envMapIntensity: 0.55 }));
      sk.position.y = -0.12; hips.add(sk);
    }
    if (o.coat) {
      const coatLow = mesh(new T.CylinderGeometry(0.215, 0.23, 0.22, 32), shirt); coatLow.position.y = -0.02; spine.add(coatLow);
      for (let i = 0; i < 3; i++) { const b = mesh(new T.SphereGeometry(0.014, 12, 8), clay(0xcfd3d8)); b.position.set(0, 0.06 + i * 0.09, 0.205); spine.add(b); }
    }
    if (o.bowtie) {
      const red = clay(0xd2232a, { rough: 0.45 });
      for (const s of [-1, 1]) { const c = mesh(new T.ConeGeometry(0.045, 0.08, 16), red); c.rotation.z = s * Math.PI / 2; c.position.set(s * 0.04, 0.37, 0.17); spine.add(c); }
      const k = mesh(new T.SphereGeometry(0.022, 12, 8), red); k.position.set(0, 0.37, 0.18); spine.add(k);
    }

    // Limbs: shoulder → elbow → hand; hip → knee → foot. Rest pose hangs down.
    function limb(parent, x, y, r, l1, l2, mat1, mat2, end) {
      const j1 = new T.Group(); j1.position.set(x, y, 0); parent.add(j1);
      const a = mesh(new T.CapsuleGeometry(r, l1, 6, 20), mat1); a.position.y = -l1 / 2; j1.add(a);
      const j2 = new T.Group(); j2.position.y = -l1; j1.add(j2);
      const b = mesh(new T.CapsuleGeometry(r * 0.95, l2, 6, 20), mat2); b.position.y = -l2 / 2; j2.add(b);
      const e = end(); e.position.y = -l2 - r * 0.4; j2.add(e);
      return { j1, j2, end: e };
    }
    const armMat = shirt;
    const arms = [-1, 1].map((s) => limb(spine, s * 0.235 * BW, 0.34, 0.058, 0.17, 0.15, armMat, armMat, () => {
      const h = mesh(new T.SphereGeometry(0.068, 20, 14), skin); return h;
    }));
    const legs = [-1, 1].map((s) => limb(hips, s * 0.105, 0, 0.072, 0.24, 0.22, pants, pants, () => {
      const g = new T.Group();
      const f = mesh(new T.SphereGeometry(0.085, 20, 14), shoes); f.scale.set(1, 0.55, 1.5); f.position.set(0, -0.01, 0.05); g.add(f);
      return g;
    }));

    // Head.
    const R = 0.3;
    const neck = new T.Group(); neck.position.y = 0.44; spine.add(neck);
    const head = new T.Group(); head.position.y = R * 0.92; neck.add(head);
    const skull = mesh(new T.SphereGeometry(R, 48, 32), skin); head.add(skull);
    const sph = (theta, az, r = R) => new T.Vector3(r * Math.sin(theta) * Math.sin(az), r * Math.cos(theta), r * Math.sin(theta) * Math.cos(az));
    const nose = mesh(new T.SphereGeometry(0.03, 14, 10), skin); nose.position.copy(sph(1.66, 0, R * 1.0)); head.add(nose);
    for (const s of [-1, 1]) { const e = mesh(new T.SphereGeometry(0.05, 14, 10), skin); e.scale.set(0.5, 1, 0.8); e.position.copy(sph(1.62, s * 1.55, R * 0.97)); head.add(e); }

    const eyes = [-1, 1].map((s) => {
      const g = new T.Group();
      const ball = mesh(new T.SphereGeometry(0.042, 20, 14), dark, { cast: false });
      ball.scale.z = 0.6;
      const hl = mesh(new T.SphereGeometry(0.012, 10, 8), clay(0xffffff, { rough: 0.2, emissive: 0xffffff, emissiveIntensity: 0.6 }), { cast: false });
      hl.position.set(0.012, 0.014, 0.022);
      g.add(ball, hl);
      g.position.copy(sph(1.43, s * 0.3, R * 0.985));
      g.lookAt(g.position.clone().multiplyScalar(2));
      head.add(g);
      return g;
    });
    const brows = [-1, 1].map((s) => {
      const piv = new T.Group();
      piv.position.copy(sph(1.2, s * 0.32, R * 1.0));
      piv.lookAt(piv.position.clone().multiplyScalar(2));
      const b = mesh(new T.CapsuleGeometry(0.014, 0.06, 4, 10), clay(o.browColor ?? (o.hair === "bald" ? 0x8a8a8a : 0x4a2a16)), { cast: false });
      b.rotation.z = Math.PI / 2;
      piv.add(b);
      head.add(piv);
      return { piv, b, s, base: piv.quaternion.clone() };
    });

    // Face shell: mouth + blush drawn on a canvas mapped on a sphere cap.
    const FW = 0.95 * Math.PI, TH0 = 0.42 * Math.PI, THL = 0.42 * Math.PI;
    const faceTex = canvasTex(512, 384, () => {});
    const shell = mesh(new T.SphereGeometry(R * 1.004, 48, 24, Math.PI / 2 - FW / 2, FW, TH0, THL),
      new T.MeshStandardMaterial({ map: faceTex, transparent: true, roughness: 0.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, envMapIntensity: 0.5 }), { cast: false });
    // three's SphereGeometry puts phi=0 at -X; we want the cap centred on +Z.
    shell.rotation.y = 0; head.add(shell);
    const uvOf = (theta, az) => [((az + FW / 2) / FW) * 512, ((theta - TH0) / THL) * 384];

    function drawFace(expr) {
      const g = faceTex.userData.ctx;
      g.clearRect(0, 0, 512, 384);
      // blush
      for (const s of [-1, 1]) {
        const [x, y] = uvOf(1.72, s * 0.62);
        const gr = g.createRadialGradient(x, y, 2, x, y, 34);
        gr.addColorStop(0, "rgba(240,120,130,0.55)"); gr.addColorStop(1, "rgba(240,120,130,0)");
        g.fillStyle = gr; g.beginPath(); g.ellipse(x, y, 40, 30, 0, 0, TAU); g.fill();
      }
      if (o.beard) {
        // A painted beard around the jaw, with the skin left around the mouth (the mouth stays readable).
        const hc = "#" + new T.Color(o.hairColor).getHexString(), sc = "#" + new T.Color(o.skin).getHexString();
        const [bx, by] = uvOf(1.98, 0);
        g.fillStyle = hc; g.beginPath(); g.ellipse(bx, by - 6, 150, 92, 0, 0.02 * Math.PI, 0.98 * Math.PI); g.lineTo(bx - 150, by - 40); g.quadraticCurveTo(bx, by - 60, bx + 150, by - 40); g.fill();
        g.fillStyle = sc; g.beginPath(); g.ellipse(bx, by - 8, 52, 30, 0, 0, TAU); g.fill();
      }
      const [mx, my] = uvOf(1.93, 0);
      g.lineCap = "round"; g.lineJoin = "round";
      const m = expr.mouth || "smile";
      g.strokeStyle = "#3a1a14"; g.fillStyle = "#3a1a14"; g.lineWidth = 7;
      if (m === "smile") { g.beginPath(); g.arc(mx, my - 22, 30, 0.2 * Math.PI, 0.8 * Math.PI); g.stroke(); }
      else if (m === "frown") { g.beginPath(); g.arc(mx, my + 28, 26, 1.2 * Math.PI, 1.8 * Math.PI); g.stroke(); }
      else if (m === "flat") { g.beginPath(); g.moveTo(mx - 20, my); g.lineTo(mx + 20, my); g.stroke(); }
      else if (m === "o") { g.beginPath(); g.ellipse(mx, my, 13, 17, 0, 0, TAU); g.fill(); }
      else if (m === "grit") {
        roundRect(g, mx - 44, my - 20, 88, 42, 12); g.fillStyle = "#fff"; g.fill(); g.lineWidth = 6; g.strokeStyle = "#7a1d1d"; g.stroke();
        g.lineWidth = 3; g.strokeStyle = "#9a9a9a";
        for (let i = 1; i < 5; i++) { g.beginPath(); g.moveTo(mx - 44 + i * 17.6, my - 18); g.lineTo(mx - 44 + i * 17.6, my + 20); g.stroke(); }
        g.beginPath(); g.moveTo(mx - 42, my + 1); g.lineTo(mx + 42, my + 1); g.stroke();
      } else if (m === "open" || m === "shout" || m === "grin") {
        const h = m === "shout" ? 46 : m === "grin" ? 22 : 34;
        g.beginPath(); g.moveTo(mx - 34, my - 12);
        g.quadraticCurveTo(mx, my - 18 + (m === "grin" ? 8 : 0), mx + 34, my - 12);
        g.quadraticCurveTo(mx + 26, my - 12 + h * 1.4, mx, my - 12 + h * 1.4);
        g.quadraticCurveTo(mx - 26, my - 12 + h * 1.4, mx - 34, my - 12);
        g.fillStyle = "#4a1414"; g.fill();
        g.save(); g.clip();
        g.fillStyle = "#e26a6a"; g.beginPath(); g.ellipse(mx, my - 12 + h * 1.45, 24, 16, 0, 0, TAU); g.fill();
        g.fillStyle = "#fff"; g.fillRect(mx - 34, my - 16, 68, 9);
        g.restore();
      }
      faceTex.needsUpdate = true;
    }

    // Hair.
    const hairMat = clay(o.hair === "bald" ? 0xb9bcc2 : o.hairColor, { rough: 0.75 });
    if (o.hair !== "none") {
      const cap = mesh(new T.SphereGeometry(R * 1.035, 40, 20, 0, TAU, 0, o.hair === "bald" ? 0.62 * Math.PI : 0.42 * Math.PI), hairMat);
      cap.rotation.x = o.hair === "bald" ? -0.5 : -0.38;
      head.add(cap);
      if (o.hair === "tuft" && !o.hat) {
        const r = rng(o.seed * 31 + 7);
        for (let i = 0; i < 5; i++) {
          const t = mesh(new T.CapsuleGeometry(0.045, 0.12, 4, 12), hairMat);
          const a = (i - 2) * 0.22;
          t.position.copy(sph(0.32, a, R * 1.02));
          t.rotation.set(-0.5 - r() * 0.3, 0, a * 1.4 + (r() - 0.5) * 0.3);
          head.add(t);
        }
      } else if (o.hair === "bun") {
        const bun = mesh(new T.SphereGeometry(0.11, 20, 14), hairMat); bun.position.copy(sph(0.5, Math.PI, R * 1.05)); head.add(bun);
      } else if (o.hair === "long") {
        const back = mesh(new T.CapsuleGeometry(0.19, 0.22, 6, 20), hairMat); back.position.set(0, -0.08, -0.13); back.scale.set(1.4, 1, 0.75); head.add(back);
        for (const sd of [-1, 1]) { const lock = mesh(new T.CapsuleGeometry(0.06, 0.24, 4, 12), hairMat); lock.position.set(sd * R * 0.93, -0.1, -0.02); head.add(lock); }
      } else if (o.hair === "curly" && !o.hat) {
        const r = rng(o.seed * 17 + 3);
        for (let i = 0; i < 22; i++) { const th = 0.15 + r() * 0.95, az = Math.PI * (r() * 2 - 1); if (Math.abs(az) < 0.6 && th > 0.7) continue; const c = mesh(new T.SphereGeometry(0.075 + r() * 0.025, 14, 10), hairMat); c.position.copy(sph(th, az, R * 1.02)); head.add(c); }
      }
    }
    if (o.beard) { const chin = mesh(new T.SphereGeometry(0.12, 20, 14), clay(o.hairColor, { rough: 0.8 })); chin.scale.set(1.5, 0.75, 0.9); chin.position.copy(sph(2.25, 0, R * 0.82)); head.add(chin); }
    if (o.hat) {
      const hm = clay(o.hatColor ?? 0xd2232a, { rough: o.hat === "hardhat" ? 0.35 : 0.7 });
      const dome = mesh(new T.SphereGeometry(R * (o.hat === "beanie" ? 1.07 : 1.06), 40, 20, 0, TAU, 0, (o.hat === "beanie" ? 0.48 : 0.42) * Math.PI), hm);
      dome.rotation.x = -0.32; if (o.hat === "beanie") dome.scale.y = 1.12; head.add(dome);
      if (o.hat === "cap" || o.hat === "hardhat") {
        const brim = mesh(new T.CylinderGeometry(o.hat === "cap" ? 0.17 : R * 1.2, o.hat === "cap" ? 0.17 : R * 1.2, 0.02, 32), hm);
        if (o.hat === "cap") { brim.scale.z = 1.2; brim.position.copy(sph(1.02, 0, R * 1.02)).add(new T.Vector3(0, 0.0, 0.1)); brim.rotation.x = 0.25; }
        else { brim.position.set(0, 0.11, -0.02); brim.rotation.x = -0.32; }
        head.add(brim);
      } else { const band = mesh(new T.TorusGeometry(R * 1.02, 0.035, 10, 40), hm); band.rotation.x = Math.PI / 2 - 0.32; band.position.set(0, 0.1, -0.03); head.add(band); }
    }
    if (o.mustache) {
      const mm = clay(0x9a9a9a, { rough: 0.8 });
      for (const s of [-1, 1]) { const m = mesh(new T.CapsuleGeometry(0.03, 0.07, 4, 12), mm); m.position.copy(sph(1.8, s * 0.12, R * 1.0)); m.rotation.set(0, 0, s * (Math.PI / 2 + 0.35)); head.add(m); }
    }
    if (o.glasses) {
      const gm = clay(0x1d1d1d, { rough: 0.4 });
      for (const s of [-1, 1]) { const ring = mesh(new T.TorusGeometry(0.07, 0.012, 8, 24), gm); ring.position.copy(sph(1.43, s * 0.3, R * 1.08)); ring.lookAt(ring.position.clone().multiplyScalar(2)); head.add(ring); }
    }

    root.scale.setScalar(o.scale);

    let lastExprKey = "";
    function setExpression(e) {
      const ex = Object.assign({ mouth: "smile", brows: 0, browTilt: 0, eyes: 1, blink: 0 }, e);
      const k = `${ex.mouth}`;
      if (k !== lastExprKey) { drawFace(ex); lastExprKey = k; }
      const lid = clamp(ex.eyes * (1 - ex.blink), 0.08, 1.4);
      for (const eye of eyes) eye.scale.set(ex.eyes > 1 ? ex.eyes : 1, lid, 1);
      for (const b of brows) {
        b.piv.quaternion.copy(b.base);
        b.b.position.y = ex.brows * 0.03;
        b.b.rotation.z = Math.PI / 2 + b.s * ex.browTilt;
      }
    }
    setExpression({});

    const J = {
      body, hips, spine, neck, head,
      armL: arms[0].j1, elbowL: arms[0].j2, handL: arms[0].end,
      armR: arms[1].j1, elbowR: arms[1].j2, handR: arms[1].end,
      legL: legs[0].j1, kneeL: legs[0].j2, legR: legs[1].j1, kneeR: legs[1].j2,
    };
    /** Apply a pose: { joint: [x, y, z] } angles in radians; body also takes pos: [x, y, z]. */
    function setPose(p) {
      for (const [name, g] of Object.entries(J)) {
        const a = p[name] || [0, 0, 0];
        g.rotation.set(a[0] || 0, a[1] || 0, a[2] || 0);
      }
      const bp = p.bodyPos || [0, 0, 0];
      body.position.set(bp[0], bp[1], bp[2]);
    }
    // Two-bone IK: the hand (L or R) reaches a world point; the elbow bends toward `pole`
    // (spine space, default down, out and back). Call after setPose; unreachable points are
    // approached as far as the arm goes.
    const L1 = 0.17, L2 = 0.15 + 0.058 * 0.4, DOWN = new T.Vector3(0, -1, 0);
    function reach(side, target, pole) {
      const arm = side === "L" ? arms[0] : arms[1];
      root.updateMatrixWorld(true);
      const tl = spine.worldToLocal(target.clone());
      const s0 = arm.j1.position;
      const d = tl.clone().sub(s0);
      const D = clamp(d.length(), Math.abs(L1 - L2) + 1e-3, (L1 + L2) * 0.999);
      const dir = d.normalize();
      const p = (pole ? pole.clone() : new T.Vector3(side === "L" ? -0.55 : 0.55, -1, -0.45)).normalize();
      const n = new T.Vector3().crossVectors(dir, p);
      if (n.lengthSq() < 1e-8) n.set(1, 0, 0);
      n.normalize();
      const a = Math.acos(clamp((L1 * L1 + D * D - L2 * L2) / (2 * L1 * D), -1, 1));
      const u = dir.clone().applyAxisAngle(n, a);
      arm.j1.quaternion.setFromUnitVectors(DOWN, u);
      const elbow = s0.clone().addScaledVector(u, L1);
      const f = tl.clone().sub(elbow).normalize().applyQuaternion(arm.j1.quaternion.clone().invert());
      arm.j2.quaternion.setFromUnitVectors(DOWN, f);
      root.updateMatrixWorld(true);
    }
    return { root, joints: J, setPose, setExpression, reach, opts: o, handWorld: (side, v = new T.Vector3()) => (side === "L" ? J.handL : J.handR).getWorldPosition(v) };
  }

  // ---------------------------------------------------------------- actions (pose generators)
  // Each takes local time u (s) and returns a pose object; blend() mixes two.
  const Z = [0, 0, 0];
  const actions = {
    idle: (u, o = {}) => {
      const b = Math.sin(TAU * 0.5 * u);
      return { spine: [0.03 * b, 0, 0], head: [0.04 * Math.sin(TAU * 0.35 * u + 1), 0.06 * Math.sin(TAU * 0.2 * u), 0],
        armL: [0.05 * b, 0, -0.12], armR: [-0.05 * b, 0, 0.12], elbowL: [-0.15, 0, 0], elbowR: [-0.15, 0, 0], kneeL: Z, kneeR: Z };
    },
    /** Tug of war: lean back, both arms forward, rhythmic yanks. phase shifts the rhythm. */
    tug: (u, o = {}) => {
      const f = o.rate ?? 1.7, ph = o.phase ?? 0;
      const y = Math.sin(TAU * f * u + ph);
      const lean = -0.42 - 0.13 * y;
      return {
        bodyPos: [0, 0.02 * Math.abs(y), -0.04 * y],
        hips: [lean * 0.35, 0, 0],
        spine: [lean * 0.75, 0.05 * y, 0.04 * y],
        head: [0.35 + 0.08 * y, -0.06 * y, 0.08 * y],
        armL: [-1.45 - 0.5 * lean - 0.1 * y, 0, 0.18], armR: [-1.45 - 0.5 * lean + 0.1 * y, 0, -0.18],
        elbowL: [-0.15, 0, 0], elbowR: [-0.15, 0, 0],
        legL: [-0.55, 0, 0.04], kneeL: [0.25, 0, 0],
        legR: [0.45 - lean * 0.6, 0, -0.04], kneeR: [0.15, 0, 0],
      };
    },
    shock: (u, o = {}) => {
      const j = Math.max(0, Math.sin(Math.PI * clamp(u / 0.45, 0, 1)));
      const w = Math.sin(TAU * 3 * u) * 0.12;
      return { bodyPos: [0, 0.22 * j, 0], spine: [-0.12, 0, 0], head: [-0.15, 0, 0],
        armL: [0, 0, -2.5 + w], armR: [0, 0, 2.5 - w], elbowL: [-0.3, 0, 0], elbowR: [-0.3, 0, 0],
        legL: [0, 0, -0.15 * j], legR: [0, 0, 0.15 * j], kneeL: [0.3 * j, 0, 0], kneeR: [0.3 * j, 0, 0] };
    },
    point: (u, o = {}) => {
      const b = 0.06 * Math.sin(TAU * 1.2 * u);
      return { spine: [0.05, -0.15, 0], head: [0.05, 0.25, 0.05], armR: [-2.5 + b, 0.2, 0.3], elbowR: [-0.1, 0, 0],
        armL: [0.15, 0, -0.15], elbowL: [-0.6, 0, 0], kneeL: Z, kneeR: Z };
    },
    /** Falls backwards and lies down with a bounce; o.dir = 1 (back) or -1 (front). */
    fall: (u, o = {}) => {
      const k = ease.back(clamp(u / 0.55, 0, 1));
      const d = o.dir ?? 1;
      const kick = Math.sin(TAU * 2.2 * u) * Math.exp(-u * 2) * 0.3;
      return { bodyPos: [0, lerp(0, 0.05, k), lerp(0, -0.55 * d, k)], hips: [lerp(0, -1.35 * d, k), 0, 0], spine: [-0.1 * d, 0, 0], head: [0.4 * k * d, 0, 0],
        armL: [lerp(0, -0.4, k), 0, lerp(-0.1, -2.2, k)], armR: [lerp(0, -0.4, k), 0, lerp(0.1, 2.2, k)],
        legL: [lerp(0, -1.0, k) + kick, 0, -0.1], legR: [lerp(0, -0.7, k) - kick, 0, 0.1], kneeL: [0.4 * k, 0, 0], kneeR: [0.2 * k, 0, 0] };
    },
    cheer: (u, o = {}) => {
      const hop = Math.abs(Math.sin(TAU * 1.6 * u));
      return { bodyPos: [0, 0.16 * hop, 0], armL: [0, 0, -2.6 + 0.3 * hop], armR: [0, 0, 2.6 - 0.3 * hop], elbowL: [-0.2, 0, 0], elbowR: [-0.2, 0, 0],
        head: [-0.1, 0, 0.1 * Math.sin(TAU * 0.8 * u)], kneeL: [0.4 * (1 - hop), 0, 0], kneeR: [0.4 * (1 - hop), 0, 0], legL: [-0.2 * (1 - hop), 0, 0], legR: [-0.2 * (1 - hop), 0, 0] };
    },
    walk: (u, o = {}) => {
      const s = Math.sin(TAU * (o.rate ?? 1.6) * u);
      return { bodyPos: [0, 0.03 * Math.abs(s), 0], legL: [0.55 * s, 0, 0], legR: [-0.55 * s, 0, 0], kneeL: [0.3 * Math.max(0, -s), 0, 0], kneeR: [0.3 * Math.max(0, s), 0, 0],
        armL: [-0.45 * s, 0, -0.1], armR: [0.45 * s, 0, 0.1], elbowL: [-0.3, 0, 0], elbowR: [-0.3, 0, 0], spine: [0.06, 0, 0] };
    },
  };
  Object.assign(actions, {
    /** Talking with the hands: small beats of the arms and head (the mouth comes from the expression). */
    talk: (u, o = {}) => {
      const a = Math.sin(TAU * 1.1 * u), b = Math.sin(TAU * 0.7 * u + 1.3);
      return { spine: [0.03 * a, 0.05 * b, 0], head: [0.05 * Math.sin(TAU * 1.7 * u), 0.08 * b, 0.04 * a],
        armL: [-0.55 - 0.2 * a, 0, -0.25], elbowL: [-1.1 - 0.2 * b, 0, 0], armR: [-0.5 + 0.2 * b, 0, 0.25], elbowR: [-1.2 + 0.2 * a, 0, 0] };
    },
    wave: (u, o = {}) => {
      const w = Math.sin(TAU * 2.2 * u);
      return { head: [0, 0, 0.08], armR: [0, 0, 2.5], elbowR: [0, 0, 0.45 * w], armL: [0.05, 0, -0.12], elbowL: [-0.15, 0, 0], spine: [0, 0, -0.04] };
    },
    think: (u, o = {}) => {
      const b = Math.sin(TAU * 0.4 * u);
      return { head: [-0.18, 0.12, 0.1 + 0.03 * b], spine: [0.03, 0, 0], armR: [-1.0, 0, 0.35], elbowR: [-2.2, 0, 0], armL: [-0.5, 0, -0.3], elbowL: [-1.4, 0, 0] };
    },
    jump: (u, o = {}) => {
      const p = (u * (o.rate ?? 1.4)) % 1, h = Math.sin(Math.PI * p);
      return { bodyPos: [0, 0.35 * h, 0], armL: [0, 0, -1.2 - 1.2 * h], armR: [0, 0, 1.2 + 1.2 * h], legL: [-0.3 * h, 0, 0], legR: [-0.3 * h, 0, 0], kneeL: [0.6 * (1 - h), 0, 0], kneeR: [0.6 * (1 - h), 0, 0] };
    },
    /** Arms forward at chest height: the start pose for holding something (reach() then puts the hands on it). */
    hold: (u, o = {}) => ({ spine: [0.04 * Math.sin(TAU * 0.5 * u), 0, 0], armL: [-1.2, 0, 0.1], armR: [-1.2, 0, -0.1], elbowL: [-0.5, 0, 0], elbowR: [-0.5, 0, 0] }),
    /**
     * Seated (on a chair, bench or car seat at ~0.3 m: the anchors marked sit). o.arms: "lap" (default),
     * "talk" (gestures), "type" (hands forward on a desk), "wheel" (driving).
     */
    sit: (u, o = {}) => {
      const b = Math.sin(TAU * 0.4 * u), arms = o.arms || "lap";
      const p = { bodyPos: [0, -0.25, 0], hips: [0, 0, 0], spine: [0.04 + 0.02 * b, 0, 0], head: [0.03 * Math.sin(TAU * 0.3 * u), 0.06 * Math.sin(TAU * 0.17 * u), 0],
        legL: [-1.45, 0, -0.06], legR: [-1.45, 0, 0.06], kneeL: [1.65, 0, 0], kneeR: [1.65, 0, 0],
        armL: [-0.55, 0, -0.1], armR: [-0.55, 0, 0.1], elbowL: [-0.7, 0, 0], elbowR: [-0.7, 0, 0] };
      if (arms === "talk") Object.assign(p, (({ armL, armR, elbowL, elbowR, head }) => ({ armL, armR, elbowL, elbowR, head }))(actions.talk(u)));
      else if (arms === "type") { const k = 0.06 * Math.sin(TAU * 4 * u); Object.assign(p, { armL: [-1.05 + k, 0, 0.18], armR: [-1.05 - k, 0, -0.18], elbowL: [-0.55, 0, 0], elbowR: [-0.55, 0, 0], head: [0.12, 0, 0] }); }
      else if (arms === "wheel") Object.assign(p, { armL: [-1.3, 0, 0.22 + 0.04 * b], armR: [-1.3, 0, -0.22 + 0.04 * b], elbowL: [-0.35, 0, 0], elbowR: [-0.35, 0, 0] });
      return p;
    },
  });

  /** Named faces for beat sheets ("expr": "shout"); an object works too. */
  const expressions = {
    neutral: { mouth: "flat", brows: 0, browTilt: 0, eyes: 1 },
    happy: { mouth: "smile", brows: 0.25, browTilt: -0.1, eyes: 1 },
    grin: { mouth: "grin", brows: 0.2, browTilt: 0, eyes: 1 },
    grit: { mouth: "grit", brows: -0.3, browTilt: 0.4, eyes: 1 },
    shout: { mouth: "shout", brows: 0.45, browTilt: -0.2, eyes: 1.15 },
    shock: { mouth: "o", brows: 0.6, browTilt: -0.3, eyes: 1.25 },
    sad: { mouth: "frown", brows: 0.15, browTilt: -0.45, eyes: 1 },
    angry: { mouth: "frown", brows: -0.4, browTilt: 0.5, eyes: 1 },
    think: { mouth: "flat", brows: 0.3, browTilt: 0.25, eyes: 1 },
    worried: { mouth: "o", brows: 0.35, browTilt: -0.45, eyes: 1 },
  };
  const exprOf = (e) => (typeof e === "string" ? expressions[e] || expressions.neutral : e || {});

  function blendPose(a, b, k) {
    const out = {};
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const n of keys) {
      const x = a[n] || Z, y = b[n] || Z;
      out[n] = [lerp(x[0] || 0, y[0] || 0, k), lerp(x[1] || 0, y[1] || 0, k), lerp(x[2] || 0, y[2] || 0, k)];
    }
    return out;
  }

  /**
   * A character's performance: keys [{ t, action, opts, expr, blend }] sorted by t.
   * evaluate(t) → { pose, expr }. Cross-fades over `blend` seconds (default 0.18).
   * Blinks are added automatically from a seeded schedule.
   */
  function timeline(keys, o = {}) {
    keys = keys.slice().sort((a, b) => a.t - b.t);
    const r = rng(o.seed ?? 3);
    const blinks = []; for (let t = 0.6 + r() * 1.5; t < 600; t += 1.8 + r() * 2.6) blinks.push(t);
    const poseOf = (k, t) => actions[k.action || "idle"](t - k.t, k.opts || {});
    return function evaluate(t) {
      let i = 0; while (i + 1 < keys.length && keys[i + 1].t <= t) i++;
      const cur = keys[i];
      let pose = poseOf(cur, t);
      const bl = cur.blend ?? 0.18;
      if (i > 0 && t - cur.t < bl) pose = blendPose(poseOf(keys[i - 1], t), pose, smooth((t - cur.t) / bl));
      let expr = {}; for (let j = 0; j <= i; j++) expr = Object.assign(expr, exprOf(keys[j].expr));
      let blink = 0; for (const b of blinks) { const d = t - b; if (d >= 0 && d < 0.14) blink = Math.sin(Math.PI * d / 0.14); if (b > t) break; }
      return { pose, expr: Object.assign({}, expr, { blink: expr.mouth === "grit" ? 0 : blink }) };
    };
  }

  // ---------------------------------------------------------------- props
  const props = {
    /** Rounded sign with text (canvas). */
    sign(text, o = {}) {
      const w = o.w ?? 1.6, h = o.h ?? 0.36, d = o.d ?? 0.06;
      const tex = canvasTex(1024, Math.round(1024 * h / w), (g, W, H) => {
        g.fillStyle = o.bg ?? "#d2232a"; g.fillRect(0, 0, W, H);
        if (o.border !== false) { g.strokeStyle = o.fg ?? "#fff"; g.lineWidth = H * 0.06; roundRect(g, H * 0.1, H * 0.1, W - H * 0.2, H * 0.8, H * 0.18); g.stroke(); }
        g.fillStyle = o.fg ?? "#fff"; g.font = `900 ${Math.round(H * 0.52)}px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText(text, W / 2, H * 0.54);
      });
      const grp = new T.Group();
      const back = mesh(new T.RoundedBoxGeometry(w, h, d, 4, Math.min(h, d) * 0.45), clay(o.bg ?? 0xd2232a));
      const face = mesh(new T.PlaneGeometry(w * 0.97, h * 0.92), clay(0xffffff, { map: tex, rough: 0.5 }), { cast: false });
      face.position.z = d / 2 + 0.001;
      grp.add(back, face);
      return grp;
    },
    /** Medicine box with a label. */
    medBox(label = "REMÉDIO", o = {}) {
      const w = o.w ?? 0.5, h = o.h ?? 0.34, d = o.d ?? 0.16;
      const accent = o.accent ?? "#25a88f";
      const tex = canvasTex(512, 352, (g, W, H) => {
        g.fillStyle = "#f4f4f1"; g.fillRect(0, 0, W, H);
        g.fillStyle = accent; g.fillRect(0, H * 0.56, W, H * 0.3);
        // pill icon
        g.save(); g.translate(W / 2, H * 0.3); g.rotate(-0.25);
        roundRect(g, -70, -26, 140, 52, 26); g.fillStyle = "#fff"; g.fill(); g.lineWidth = 10; g.strokeStyle = accent; g.stroke();
        g.beginPath(); g.rect(-70, -26, 70, 52); g.clip(); roundRect(g, -70, -26, 140, 52, 26); g.fillStyle = accent; g.fill();
        g.restore();
        g.fillStyle = "#fff"; g.font = `900 ${Math.round(H * 0.17)}px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText(label, W / 2, H * 0.715);
      });
      const grp = new T.Group();
      const box = mesh(new T.RoundedBoxGeometry(w, h, d, 3, 0.02), clay(0xf1f1ee, { rough: 0.5 }));
      const f = mesh(new T.PlaneGeometry(w * 0.96, h * 0.94), clay(0xffffff, { map: tex, rough: 0.45 }), { cast: false });
      f.position.z = d / 2 + 0.001;
      const b2 = f.clone(); b2.rotation.y = Math.PI; b2.position.z = -d / 2 - 0.001;
      grp.add(box, f, b2);
      return grp;
    },
    /** Pharmacy counter: teal body, panel, white top. */
    counter(o = {}) {
      const w = o.w ?? 1.1, h = o.h ?? 1.05, d = o.d ?? 0.7;
      const g = new T.Group();
      const body = mesh(new T.RoundedBoxGeometry(w, h, d, 4, 0.04), clay(o.color ?? 0x2f9c84)); body.position.y = h / 2;
      const panel = mesh(new T.RoundedBoxGeometry(w * 0.7, h * 0.62, 0.02, 2, 0.008), clay(o.panel ?? 0x48b39b)); panel.position.set(0, h * 0.46, d / 2 + 0.006);
      const top = mesh(new T.RoundedBoxGeometry(w + 0.12, 0.06, d + 0.12, 3, 0.025), clay(0xf6f6f3, { rough: 0.35 })); top.position.y = h + 0.03;
      g.add(body, panel, top);
      g.userData.top = h + 0.06;
      return g;
    },
    /** Shelf unit filled with colourful boxes (one InstancedMesh). */
    shelf(o = {}) {
      const cols = o.cols ?? 8, rows = o.rows ?? 5, w = o.w ?? 2.4, h = o.h ?? 2.2, d = o.d ?? 0.4;
      const g = new T.Group();
      const wood = clay(o.frame ?? 0xf3f3f0, { rough: 0.55 });
      const side = new T.BoxGeometry(0.05, h, d);
      for (const s of [-1, 1]) { const m = mesh(side, wood); m.position.set(s * w / 2, h / 2, 0); g.add(m); }
      const back = mesh(new T.BoxGeometry(w, h, 0.03), clay(0xe9e9e6)); back.position.set(0, h / 2, -d / 2); g.add(back);
      const boardG = new T.BoxGeometry(w, 0.035, d);
      for (let i = 0; i <= rows; i++) { const b = mesh(boardG, wood); b.position.set(0, 0.06 + i * (h - 0.1) / rows, 0); g.add(b); }
      const palette = o.palette ?? [0xf7f7f4, 0xf2d04b, 0xe8574f, 0x6fc3df, 0x9b6fd6, 0x58b98f, 0xf29d4b, 0xffffff];
      const r = rng(o.seed ?? 5);
      const n = rows * cols;
      const im = new T.InstancedMesh(new T.RoundedBoxGeometry(1, 1, 1, 2, 0.06), clay(0xffffff, { rough: 0.5 }), n);
      im.castShadow = true; im.receiveShadow = true;
      const m4 = new T.Matrix4(), q = new T.Quaternion(), c = new T.Color();
      let k = 0;
      const cw = (w - 0.12) / cols, rh = (h - 0.1) / rows;
      for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
        const bw = cw * (0.62 + r() * 0.25), bh = rh * (0.45 + r() * 0.35), bd = d * 0.6;
        m4.compose(new T.Vector3(-w / 2 + 0.06 + cw * (j + 0.5), 0.08 + i * rh + bh / 2, 0.02), q, new T.Vector3(bw, bh, bd));
        im.setMatrixAt(k, m4);
        im.setColorAt(k, c.setHex(palette[Math.floor(r() * palette.length)]));
        k++;
      }
      g.add(im);
      return g;
    },
    /** Window with sky, clouds and a small building behind (canvas). */
    window(o = {}) {
      const w = o.w ?? 1.6, h = o.h ?? 1.1;
      const tex = canvasTex(1024, Math.round(1024 * h / w), (g, W, H) => {
        const sky = g.createLinearGradient(0, 0, 0, H); sky.addColorStop(0, "#5fb2ef"); sky.addColorStop(1, "#bfe3fb");
        g.fillStyle = sky; g.fillRect(0, 0, W, H);
        g.fillStyle = "#fff";
        for (const [x, y, s] of [[0.2, 0.2, 1], [0.72, 0.28, 0.8], [0.5, 0.12, 0.6]]) {
          for (const [dx, dy, rr] of [[-0.6, 0.2, 0.5], [0, 0, 0.75], [0.6, 0.15, 0.55]]) { g.beginPath(); g.arc(W * x + dx * 60 * s, H * y + dy * 60 * s, rr * 60 * s, 0, TAU); g.fill(); }
        }
        g.fillStyle = "#eef1f4"; g.fillRect(W * 0.12, H * 0.5, W * 0.36, H * 0.32);
        g.fillStyle = "#9cc0e0"; for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) g.fillRect(W * (0.15 + i * 0.08), H * (0.55 + j * 0.12), W * 0.04, H * 0.07);
        g.fillStyle = "#62b85a"; g.fillRect(0, H * 0.8, W, H * 0.2);
        g.fillStyle = "#4fa64a"; for (let i = 0; i < 9; i++) { g.beginPath(); g.arc(W * (0.05 + i * 0.12), H * 0.82, H * 0.06, 0, TAU); g.fill(); }
      });
      const grp = new T.Group();
      const glass = mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ map: tex, toneMapped: false }), { cast: false });
      const fm = clay(0xf2f2ef, { rough: 0.45 });
      const t = 0.07;
      for (const [x, y, ww, hh] of [[0, h / 2, w + t, t], [0, -h / 2, w + t, t], [-w / 2, 0, t, h + t], [w / 2, 0, t, h + t], [0, 0, t * 0.6, h]]) {
        const b = mesh(new T.RoundedBoxGeometry(ww, hh, 0.08, 2, 0.02), fm); b.position.set(x, y, 0.03); grp.add(b);
      }
      grp.add(glass);
      return grp;
    },
    /** Wall clock; hands follow time t (call update(t)). */
    clock(o = {}) {
      const r = o.r ?? 0.2;
      const g = new T.Group();
      const rim = mesh(new T.CylinderGeometry(r, r, 0.06, 40), clay(0xd2232a)); rim.rotation.x = Math.PI / 2; g.add(rim);
      const face = mesh(new T.CylinderGeometry(r * 0.85, r * 0.85, 0.065, 40), clay(0xffffff)); face.rotation.x = Math.PI / 2; g.add(face);
      const hm = clay(0x222222);
      const hand = (len, wid) => { const p = new T.Group(); const m = mesh(new T.BoxGeometry(wid, len, 0.01), hm, { cast: false }); m.position.y = len / 2; p.add(m); p.position.z = 0.04; g.add(p); return p; };
      const hh = hand(r * 0.45, 0.025), mh = hand(r * 0.7, 0.018);
      g.userData.update = (t) => { mh.rotation.z = -t * 0.8; hh.rotation.z = -t * 0.8 / 12 - 1; };
      return g;
    },
    /** Floor with tiles (canvas texture). */
    floor(o = {}) {
      const s = o.size ?? 30;
      const tex = canvasTex(256, 256, (g, W, H) => {
        g.fillStyle = o.a ?? "#ece6dc"; g.fillRect(0, 0, W, H);
        g.fillStyle = o.b ?? "#ded6c9"; g.fillRect(0, 0, W / 2, H / 2); g.fillRect(W / 2, H / 2, W / 2, H / 2);
        g.strokeStyle = "rgba(0,0,0,0.06)"; g.lineWidth = 2; g.strokeRect(0, 0, W, H); g.strokeRect(0, 0, W / 2, H / 2);
      }, { repeat: [s / (o.tile ?? 1.2), s / (o.tile ?? 1.2)] });
      const m = mesh(new T.PlaneGeometry(s, s), clay(0xffffff, { map: tex, rough: 0.7 }), { cast: false });
      m.rotation.x = -Math.PI / 2;
      return m;
    },
    /** Soft blob shadow (works in every quality tier, also without shadow maps). */
    blob(r = 0.4, opacity = 0.35) {
      const tex = canvasTex(128, 128, (g) => { const gr = g.createRadialGradient(64, 64, 4, 64, 64, 62); gr.addColorStop(0, `rgba(40,30,20,${opacity})`); gr.addColorStop(1, "rgba(40,30,20,0)"); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); });
      const m = new T.Mesh(new T.PlaneGeometry(r * 2, r * 2), new T.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }));
      m.rotation.x = -Math.PI / 2; m.position.y = 0.004; m.renderOrder = 1;
      return m;
    },
    /** Simple ladder. */
    ladder(o = {}) {
      const h = o.h ?? 2.6, w = o.w ?? 0.5;
      const g = new T.Group(); const wood = clay(0xc98a3c, { rough: 0.6 });
      for (const s of [-1, 1]) { const r = mesh(new T.CylinderGeometry(0.025, 0.025, h, 10), wood); r.position.set(s * w / 2, h / 2, 0); g.add(r); }
      for (let i = 1; i < 9; i++) { const r = mesh(new T.CylinderGeometry(0.018, 0.018, w, 8), wood); r.rotation.z = Math.PI / 2; r.position.set(0, i * h / 9, 0); g.add(r); }
      g.rotation.x = -0.12;
      return g;
    },
    plant(o = {}) {
      const g = new T.Group();
      const pot = mesh(new T.CylinderGeometry(0.16, 0.12, 0.26, 24), clay(0xc8553d)); pot.position.y = 0.13; g.add(pot);
      const leaf = clay(0x3f9f55);
      for (let i = 0; i < 6; i++) { const l = mesh(new T.ConeGeometry(0.07, 0.42, 10), leaf); const a = i / 6 * TAU; l.position.set(Math.cos(a) * 0.06, 0.42, Math.sin(a) * 0.06); l.rotation.set(Math.sin(a) * 0.35, 0, -Math.cos(a) * 0.35); g.add(l); }
      return g;
    },
  };

  // ---------------------------------------------------------------- camera rig
  /**
   * shots: [{ t0, t1, from: { pos, look, fov }, to: { pos, look, fov }, ease, shake, dutch, focus, aperture }]
   * A shot starts with a hard cut. shake: { amp (1 = handheld), freq }. dutch: roll in degrees
   * (number, or [from, to]). focus: distance (or "look" = the look-at point), aperture for DOF.
   */
  function cameraRig(shots, o = {}) {
    const nx = noise1((o.seed ?? 11) * 3 + 1), ny = noise1((o.seed ?? 11) * 3 + 2), nr = noise1((o.seed ?? 11) * 3 + 3), np = noise1((o.seed ?? 11) * 3 + 4);
    const v = (a) => new T.Vector3(a[0], a[1], a[2]);
    return function apply(stage, t) {
      const cam = stage.camera;
      let s = shots[0];
      for (const sh of shots) if (t >= sh.t0) s = sh;
      const k = (ease[s.ease || "inOut"])(clamp((t - s.t0) / (s.t1 - s.t0), 0, 1));
      const to = s.to || s.from;
      const pos = v(s.from.pos).lerp(v(to.pos), k);
      const look = v(s.from.look).lerp(v(to.look), k);
      const fov = lerp(s.from.fov ?? 38, to.fov ?? s.from.fov ?? 38, k);
      // A short "settle" right after a cut: the operator catches the frame.
      const settle = s.punch ? Math.exp(-(t - s.t0) * 9) * s.punch : 0;
      cam.fov = fov * (1 - settle * 0.12);
      cam.position.copy(pos);
      cam.lookAt(look);
      const amp = (s.shake?.amp ?? 0) , f = s.shake?.freq ?? 1;
      const tt = t * f;
      cam.rotateY(amp * 0.012 * nx(tt));
      cam.rotateX(amp * 0.010 * ny(tt) + settle * 0.03);
      const dutch = Array.isArray(s.dutch) ? lerp(s.dutch[0], s.dutch[1], k) : (s.dutch ?? 0);
      cam.rotateZ((dutch * Math.PI / 180) + amp * 0.02 * nr(tt * 0.8));
      cam.translateX(amp * 0.015 * np(tt * 0.7));
      cam.updateProjectionMatrix();
      if (stage.bokeh) {
        const fd = s.focus === "look" || s.focus === undefined ? pos.distanceTo(look) : s.focus;
        stage.setFocus(fd, s.aperture ?? 0);
      }
      return s;
    };
  }

  // ---------------------------------------------------------------- more props (rooms)
  Object.assign(props, {
    table(o = {}) {
      const g = new T.Group(), wood = clay(o.color ?? 0xc98a5a, { rough: 0.6 });
      const top = mesh(new T.RoundedBoxGeometry(o.w ?? 1.2, 0.06, o.d ?? 0.7, 3, 0.02), wood); top.position.y = (o.h ?? 0.75);
      g.add(top);
      for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const l = mesh(new T.CylinderGeometry(0.03, 0.03, o.h ?? 0.75, 10), wood); l.position.set(x * ((o.w ?? 1.2) / 2 - 0.08), (o.h ?? 0.75) / 2, z * ((o.d ?? 0.7) / 2 - 0.08)); g.add(l); }
      g.userData.top = (o.h ?? 0.75) + 0.03;
      return g;
    },
    sofa(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0x3f9c8a, { rough: 0.8 }), w = o.w ?? 1.8;
      const seat = mesh(new T.RoundedBoxGeometry(w, 0.42, 0.8, 4, 0.1), c); seat.position.y = 0.21;
      const back = mesh(new T.RoundedBoxGeometry(w, 0.6, 0.22, 4, 0.1), c); back.position.set(0, 0.6, -0.3);
      g.add(seat, back);
      for (const s of [-1, 1]) { const a = mesh(new T.RoundedBoxGeometry(0.22, 0.55, 0.8, 4, 0.09), c); a.position.set(s * (w / 2 - 0.05), 0.33, 0); g.add(a); }
      for (const s of [-1, 1]) { const cu = mesh(new T.RoundedBoxGeometry(w / 2 - 0.2, 0.14, 0.6, 3, 0.06), clay(o.cushion ?? 0xf2d04b, { rough: 0.85 })); cu.position.set(s * (w / 4 - 0.02), 0.48, 0.04); g.add(cu); }
      return g;
    },
    /** A picture on the wall: a simple landscape (or `draw(g, W, H)`). */
    frame(o = {}) {
      const w = o.w ?? 0.8, h = o.h ?? 0.6;
      const tex = canvasTex(512, Math.round(512 * h / w), o.draw || ((g, W, H) => {
        g.fillStyle = "#f7d9a8"; g.fillRect(0, 0, W, H); g.fillStyle = "#f29d4b"; g.beginPath(); g.arc(W * 0.72, H * 0.35, H * 0.14, 0, TAU); g.fill();
        g.fillStyle = "#58b98f"; g.beginPath(); g.moveTo(0, H); g.lineTo(W * 0.35, H * 0.45); g.lineTo(W * 0.7, H); g.fill();
        g.fillStyle = "#3f9f55"; g.beginPath(); g.moveTo(W * 0.35, H); g.lineTo(W * 0.7, H * 0.55); g.lineTo(W, H); g.fill();
      }));
      const g = new T.Group();
      const b = mesh(new T.RoundedBoxGeometry(w + 0.08, h + 0.08, 0.04, 2, 0.015), clay(o.color ?? 0x2b2b33)); g.add(b);
      const f = mesh(new T.PlaneGeometry(w, h), clay(0xffffff, { map: tex, rough: 0.7 }), { cast: false }); f.position.z = 0.021; g.add(f);
      return g;
    },
    door(o = {}) {
      const g = new T.Group();
      const fr = clay(o.frame ?? 0xf2f2ef), d = clay(o.color ?? 0xb07a4f, { rough: 0.6 });
      const leaf = mesh(new T.RoundedBoxGeometry(0.9, 2.05, 0.06, 2, 0.02), d); leaf.position.y = 1.03; g.add(leaf);
      for (const [x, y, w, h] of [[0, 2.1, 1.06, 0.08], [-0.49, 1.05, 0.08, 2.1], [0.49, 1.05, 0.08, 2.1]]) { const b = mesh(new T.BoxGeometry(w, h, 0.1), fr); b.position.set(x, y, 0.01); g.add(b); }
      const k = mesh(new T.SphereGeometry(0.035, 12, 8), clay(0xe0b23a, { rough: 0.3 })); k.position.set(0.33, 1.0, 0.05); g.add(k);
      return g;
    },
  });

  // ---------------------------------------------------------------- sets
  /** Wall + floor shell for an interior: back wall at z = -d, optional side wall. */
  function shell(o) {
    const g = new T.Group();
    g.add(props.floor({ size: 24, a: o.floorA, b: o.floorB, tile: o.tile }));
    const wm = clay(o.wall, { rough: 0.85 });
    const back = mesh(new T.BoxGeometry(12, 4.4, 0.2), wm); back.position.set(0, 2.2, -1.9); g.add(back);
    const side = mesh(new T.BoxGeometry(0.2, 4.4, 7), wm); side.position.set(-3.6, 2.2, 1.2); g.add(side);
    if (o.skirting) { const sk = mesh(new T.BoxGeometry(12, 0.5, 0.05), clay(o.skirting)); sk.position.set(0, 0.25, -1.79); g.add(sk); }
    return g;
  }
  const deg = (d) => d * Math.PI / 180;
  const sets = {
    /** A pharmacy: counter in the middle, shelves, window, sign, clock, ladder. */
    pharmacy(o = {}) {
      const g = shell({ wall: o.wall ?? 0xdfdfdc, skirting: 0x8fb7a8 });
      const win = props.window({ w: 1.7, h: 1.2 }); win.position.set(-1.45, 1.75, -1.79); g.add(win);
      const sh = props.shelf({ w: 2.3, h: 2.4, rows: 5, cols: 7, seed: 9 }); sh.position.set(1.25, 0, -1.58); g.add(sh);
      const sign = props.sign(o.sign ?? "FARMÁCIA", { w: 1.5, h: 0.34, bg: o.signColor }); sign.position.set(-0.15, 3.0, -1.76); sign.rotation.z = 0.02; g.add(sign);
      const clock = props.clock({ r: 0.2 }); clock.position.set(2.35, 3.1, -1.77); g.add(clock);
      const lad = props.ladder({ h: 2.7 }); lad.position.set(2.75, 0, -1.45); g.add(lad);
      const pl = props.plant(); pl.position.set(-2.7, 0, -1.3); g.add(pl);
      const ct = props.counter({ w: 0.62, h: 0.86, d: 0.95 }); g.add(ct);
      const top = ct.userData.top;
      return { group: g, bg: o.background ?? 0xf1efea, size: 4, view: 0, span: deg(50), update: (t) => clock.userData.update(t),
        anchors: {
          counter: { pos: [0, 0, 0], yaw: 0, look: [0, 1.05, 0] },
          counterLeft: { pos: [-0.6, 0, 0.05], yaw: deg(90) }, counterRight: { pos: [0.6, 0, 0.05], yaw: deg(-90) },
          behindCounter: { pos: [0, 0, -0.75], yaw: 0 }, front: { pos: [0, 0, 1.4], yaw: deg(180) },
          counterTop: { pos: [0, top, 0.15], yaw: 0 }, shelf: { pos: [1.25, 0, -1.0], yaw: 0, look: [1.25, 1.4, -1.5] },
          window: { pos: [-1.45, 0, -1.2], yaw: 0, look: [-1.45, 1.6, -1.7] },
        } };
    },
    /** A living room: sofa, table, picture, window, door, plant. */
    room(o = {}) {
      const g = shell({ wall: o.wall ?? 0xf2e3c6, skirting: 0xd8b98a, floorA: "#d9b48a", floorB: "#cfa77b", tile: 0.6 });
      const win = props.window({ w: 1.4, h: 1.1 }); win.position.set(1.5, 1.75, -1.79); g.add(win);
      const fr = props.frame({ w: 0.9, h: 0.6 }); fr.position.set(-0.7, 2.0, -1.78); g.add(fr);
      const so = props.sofa({ color: o.sofa }); so.position.set(-0.6, 0, -1.2); g.add(so);
      const tb = props.table({ w: 0.9, d: 0.5, h: 0.42 }); tb.position.set(-0.6, 0, -0.1); g.add(tb);
      const dr = props.door(); dr.position.set(-2.6, 0, -1.79); g.add(dr);
      const pl = props.plant(); pl.position.set(2.6, 0, -1.4); g.add(pl);
      return { group: g, bg: o.background ?? 0xf6ead4, size: 4, view: 0, span: deg(60),
        anchors: {
          center: { pos: [0.3, 0, 0.4], yaw: 0, look: [0.3, 1.0, 0.4] }, sofa: { pos: [-0.6, 0, -0.55], yaw: 0 },
          left: { pos: [-0.5, 0, 0.6], yaw: deg(45) }, right: { pos: [0.9, 0, 0.6], yaw: deg(-45) },
          door: { pos: [-2.6, 0, -1.2], yaw: 0 }, window: { pos: [1.5, 0, -1.1], yaw: 0, look: [1.5, 1.6, -1.7] }, table: { pos: [-0.6, 0.45, -0.1], yaw: 0 },
        } };
    },
    /** A seamless colour backdrop (cyclorama): for icons, objects, a character alone. */
    studio(o = {}) {
      const g = new T.Group(), c = new T.Color(o.color ?? 0xf4cf3a);
      const floor = mesh(new T.CircleGeometry(14, 64), clay(c.clone().offsetHSL(0, -0.05, 0.06), { rough: 0.95 }), { cast: false }); floor.rotation.x = -Math.PI / 2; g.add(floor);
      const back = mesh(new T.CylinderGeometry(9, 9, 14, 64, 1, true, Math.PI * 0.75, Math.PI * 0.5), new T.MeshStandardMaterial({ color: c, roughness: 1, side: T.BackSide }), { cast: false });
      back.position.set(0, 7, 3); g.add(back);
      return { group: g, bg: c.getHex(), size: 4, view: 0, span: deg(80),
        anchors: { center: { pos: [0, 0, 0], yaw: 0, look: [0, 1.0, 0] }, left: { pos: [-0.8, 0, 0], yaw: deg(20) }, right: { pos: [0.8, 0, 0], yaw: deg(-20) }, back: { pos: [0, 0, -1.5], yaw: 0 } } };
    },
    /** A hexagon of people (default 127 = 1 + 6 rings); "hero" is the anchor of the one that stands out. */
    crowd(o = {}) {
      const g = new T.Group();
      const floor = mesh(new T.CircleGeometry(10, 64), clay(o.floor ?? 0xf4efe6, { rough: 0.85 }), { cast: false }); floor.rotation.x = -Math.PI / 2; g.add(floor);
      const cells = [];
      for (let R = 0; cells.length < (o.count ?? 127); R++) {
        for (let q = -R; q <= R; q++) for (let r = -R; r <= R; r++) { const s = -q - r; if (Math.max(Math.abs(q), Math.abs(r), Math.abs(s)) === R) cells.push([q, r]); }
      }
      cells.length = o.count ?? 127;
      const sp = o.spacing ?? 0.62, rr = rng(o.seed ?? 77);
      const heroIdx = o.heroIndex ?? Math.min(cells.length - 1, 40);
      const xz = ([q, r]) => [sp * (q + r / 2), sp * r * 0.866];
      const n = cells.length - 1;
      const parts = [
        new T.InstancedMesh(new T.CapsuleGeometry(0.15, 0.22, 4, 16), clay(0xffffff), n),
        new T.InstancedMesh(new T.SphereGeometry(0.19, 20, 14), clay(0xffffff, { rough: 0.7 }), n),
        new T.InstancedMesh(new T.SphereGeometry(0.2, 16, 8, 0, TAU, 0, 1.1), clay(0xffffff, { rough: 0.8 }), n),
      ];
      const eyes = new T.InstancedMesh(new T.SphereGeometry(0.03, 10, 8), clay(0x16161a, { rough: 0.3 }), n * 2);
      [...parts, eyes].forEach((m) => { m.castShadow = m.receiveShadow = true; g.add(m); });
      const shirts = [0x4f86c6, 0x58b98f, 0xf29d4b, 0x9b6fd6, 0xf2d04b, 0x6fc3df, 0xe8817a, 0x7c8a99];
      const skins = [0xf1d3b3, 0xd9a77e, 0xa86f4c, 0x7b4a31, 0xf6dcc4], hairs = [0x2b1d14, 0x6b3f22, 0xb9bcc2, 0x1b1b1f, 0xc98a3c];
      const people = []; const c = new T.Color();
      cells.forEach((cell, i) => {
        if (i === heroIdx) return;
        const [x, z] = xz(cell), k = people.length;
        people.push({ x, z, ph: rr() * TAU, k });
        parts[0].setColorAt(k, c.setHex(shirts[Math.floor(rr() * shirts.length)]));
        parts[1].setColorAt(k, c.setHex(skins[Math.floor(rr() * skins.length)]));
        parts[2].setColorAt(k, c.setHex(hairs[Math.floor(rr() * hairs.length)]));
      });
      const [hx, hz] = xz(cells[heroIdx]);
      const ring = new T.Mesh(new T.RingGeometry(0.3, 0.38, 48), new T.MeshBasicMaterial({ color: o.ring ?? 0xe23b3b, transparent: true, toneMapped: false }));
      ring.rotation.x = -Math.PI / 2; ring.position.set(hx, 0.01, hz); g.add(ring);
      const m4 = new T.Matrix4(), q = new T.Quaternion(), up = new T.Vector3(0, 1, 0), one = new T.Vector3(1, 1, 1), v = new T.Vector3(), off = new T.Vector3();
      function update(t) {
        for (const p of people) {
          const bob = Math.abs(Math.sin(t * 2.2 + p.ph)) * 0.03;
          q.setFromAxisAngle(up, Math.sin(t * 0.6 + p.ph) * 0.25);
          parts[0].setMatrixAt(p.k, m4.compose(v.set(p.x, 0.27 + bob, p.z), q, one));
          parts[1].setMatrixAt(p.k, m4.compose(v.set(p.x, 0.66 + bob, p.z), q, one));
          parts[2].setMatrixAt(p.k, m4.compose(v.set(p.x, 0.68 + bob, p.z - 0.02), q, one));
          for (const s of [0, 1]) {
            off.set(s ? 0.065 : -0.065, 0, 0.17).applyQuaternion(q);
            eyes.setMatrixAt(p.k * 2 + s, m4.compose(v.set(p.x + off.x, 0.67 + bob, p.z + off.z), q, new T.Vector3(1, 1.3, 0.6)));
          }
        }
        [...parts, eyes].forEach((m) => (m.instanceMatrix.needsUpdate = true));
        ring.scale.setScalar(1 + 0.15 * Math.sin(t * 6));
      }
      update(0);
      return { group: g, bg: o.background ?? 0xf4efe6, size: 6, view: 0, span: Math.PI, update,
        anchors: { center: { pos: [0, 0, 0], yaw: 0, look: [0, 0, 0] }, hero: { pos: [hx, 0, hz], yaw: 0, scale: 0.62, look: [hx, 0.75, hz] } } };
    },
  };

  // ---------------------------------------------------------------- everyday props and sets (0.2.0)
  // Furniture is sized for the kit's characters (short legs): a seat at 0.3 m, a table at 0.58 m,
  // a counter at 0.86 m. Everything is a primitive or a canvas texture: no files, no Math.random.
  const RB = (w, h, d, color, o = {}) => {
    const r = Math.max(0.001, Math.min(o.r ?? 0.02, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3));
    return mesh(new T.RoundedBoxGeometry(w, h, d, o.seg ?? 2, r), color && color.isMaterial ? color : clay(color, o), o);
  };
  const CY = (rt, rb, h, color, o = {}) => mesh(new T.CylinderGeometry(rt, rb, h, o.seg ?? 24), color && color.isMaterial ? color : clay(color, o), o);
  const SP = (r, color, o = {}) => mesh(new T.SphereGeometry(r, o.seg ?? 24, Math.round((o.seg ?? 24) * 0.7)), color && color.isMaterial ? color : clay(color, o), o);
  /** Position (and yaw) an object, add it to a group, return it. */
  const put = (g, obj, x = 0, y = 0, z = 0, ry = 0) => { obj.position.set(x, y, z); obj.rotation.y = ry; g.add(obj); return obj; };
  /** An unlit picture (screen, window view, poster with light): canvas → plane. */
  const pic = (w, h, draw, o = {}) => {
    const px = o.px ?? 512;
    const tex = canvasTex(px, Math.max(8, Math.round(px * h / w)), draw, o);
    const mat = o.lit ? clay(0xffffff, { map: tex, rough: o.rough ?? 0.6 }) : new T.MeshBasicMaterial({ map: tex, toneMapped: false });
    const m = mesh(new T.PlaneGeometry(w, h), mat, { cast: false });
    m.userData.tex = tex;
    return m;
  };
  const glassMat = (o = {}) => new T.MeshStandardMaterial({ color: o.color ?? 0xcfe8f2, transparent: true, opacity: o.opacity ?? 0.28, roughness: 0.05, metalness: 0.1, depthWrite: false });
  const text = (g, s, x, y, size, o = {}) => {
    g.fillStyle = o.color ?? "#16171b"; g.font = `${o.weight ?? 900} ${Math.round(size)}px ${FONT}`;
    g.textAlign = o.align ?? "center"; g.textBaseline = "middle"; g.fillText(s, x, y);
  };
  /** Speckled surface (asphalt, concrete, grass): deterministic dots on a base colour. */
  const speckle = (base, dots, o = {}) => canvasTex(256, 256, (g, W, H) => {
    g.fillStyle = base; g.fillRect(0, 0, W, H);
    const r = rng(o.seed ?? 3);
    for (let i = 0; i < (o.n ?? 1400); i++) { g.fillStyle = dots[i % dots.length]; const s = 1 + r() * (o.size ?? 2.2); g.fillRect(r() * W, r() * H, s, s); }
  }, { repeat: o.repeat ?? [8, 8] });
  const ground = (w, d, tex, o = {}) => { const m = mesh(new T.PlaneGeometry(w, d), clay(0xffffff, { map: tex, rough: o.rough ?? 0.9 }), { cast: false }); m.rotation.x = -Math.PI / 2; return m; };

  /** A landscape for exterior and moving views: sky, far hills, a few buildings. time: day | dusk | night. */
  function skyDraw(time = "day", o = {}) {
    return (g, W, H) => {
      const sky = g.createLinearGradient(0, 0, 0, H);
      const c = { day: ["#4f9fe6", "#bfe2fb"], dusk: ["#3d4a8c", "#f6a96b"], night: ["#0b1430", "#1f2d55"] }[time] || ["#4f9fe6", "#bfe2fb"];
      sky.addColorStop(0, c[0]); sky.addColorStop(0.7, c[1]); g.fillStyle = sky; g.fillRect(0, 0, W, H);
      const r = rng(o.seed ?? 21);
      if (time === "night") {
        g.fillStyle = "#fff"; for (let i = 0; i < 160; i++) { const s = r() * 1.8 + 0.4; g.globalAlpha = 0.4 + r() * 0.6; g.fillRect(r() * W, r() * H * 0.6, s, s); }
        g.globalAlpha = 1; g.fillStyle = "#f4f1dc"; g.beginPath(); g.arc(W * 0.78, H * 0.18, H * 0.05, 0, TAU); g.fill();
      } else {
        g.fillStyle = time === "dusk" ? "rgba(255,214,180,0.9)" : "#fff";
        for (let i = 0; i < 7; i++) { const x = r() * W, y = H * (0.08 + r() * 0.3), s = H * (0.03 + r() * 0.03); for (const [dx, dy, k] of [[-1.1, 0.3, 0.8], [0, 0, 1.1], [1.1, 0.25, 0.85], [0.5, -0.4, 0.8]]) { g.beginPath(); g.arc(x + dx * s, y + dy * s, k * s, 0, TAU); g.fill(); } }
      }
      const hill = { day: ["#8cc98a", "#6fb77a"], dusk: ["#6b6f8f", "#575a7a"], night: ["#16233f", "#101a31"] }[time] || ["#8cc98a", "#6fb77a"];
      for (let k = 0; k < 2; k++) {
        g.fillStyle = hill[k]; g.beginPath(); g.moveTo(0, H);
        for (let x = 0; x <= W; x += W / 40) g.lineTo(x, H * (0.66 + k * 0.08) - Math.sin(x / W * TAU * (2 + k) + k * 2) * H * 0.04 - Math.sin(x / W * TAU * 7 + k) * H * 0.012);
        g.lineTo(W, H); g.fill();
      }
      if (o.city !== false) {
        for (let i = 0; i < 22; i++) {
          const bw = W * (0.02 + r() * 0.03), bh = H * (0.06 + r() * 0.14), bx = r() * W, by = H * 0.8 - bh;
          g.fillStyle = time === "night" ? "#1a2442" : time === "dusk" ? "#8a8fae" : "#dfe6ee"; g.fillRect(bx, by, bw, bh);
          g.fillStyle = time === "night" ? "#f7d27a" : time === "dusk" ? "#c9cde0" : "#b9cfe4";
          for (let y = by + 4; y < by + bh - 6; y += 9) for (let x = bx + 3; x < bx + bw - 4; x += 7) if (time !== "night" || r() < 0.5) g.fillRect(x, y, 3, 4);
        }
      }
      g.fillStyle = { day: "#7cc06f", dusk: "#4e5a5a", night: "#0d1626" }[time] || "#7cc06f"; g.fillRect(0, H * 0.8, W, H * 0.2);
    };
  }
  /** A big curved sky behind an exterior set (unlit). */
  function skyDome(time, o = {}) {
    const tex = canvasTex(2048, 512, skyDraw(time, o));
    const m = new T.Mesh(new T.CylinderGeometry(o.r ?? 40, o.r ?? 40, o.h ?? 26, 64, 1, true, Math.PI * 0.5, Math.PI), new T.MeshBasicMaterial({ map: tex, side: T.BackSide, toneMapped: false, fog: false }));
    m.position.y = (o.h ?? 26) / 2 - 3;
    return m;
  }
  /** Lights per time of day (film applies the set's mood each beat). */
  const MOODS = {
    indoor: null,
    day: { bg: 0xbfe2fb, hemi: [0xdff1ff, 0x9ab98a, 1.0], key: [0xfff1dc, 2.6], fill: [0xdfe8ff, 0.5], env: 0.7, exposure: 1.0 },
    dusk: { bg: 0xf3b48a, hemi: [0xffd2b0, 0x4a4060, 0.7], key: [0xffa463, 2.0], fill: [0x8f9be0, 0.5], env: 0.45, exposure: 1.0 },
    night: { bg: 0x0b1430, hemi: [0x34466e, 0x101522, 0.35], key: [0x9fb4ff, 0.35], fill: [0x6070a0, 0.15], env: 0.12, exposure: 1.1 },
    stage: { hemi: [0x8090b0, 0x202028, 0.35], key: [0xfff1dc, 1.6], fill: [0x8fa0ff, 0.25], env: 0.3, exposure: 1.05 },
    indoorNight: { hemi: [0xfff1dd, 0x6a5a48, 0.45], key: [0xffd9a8, 0.7], fill: [0x8090c0, 0.2], env: 0.35, exposure: 1.05 },
  };
  /** A warm light that only exists at night (lamp, window, street light). */
  const nightLight = (g, on, x, y, z, o = {}) => { if (!on) return null; const l = new T.PointLight(o.color ?? 0xffc983, o.intensity ?? 6, o.distance ?? 5, 2); l.position.set(x, y, z); g.add(l); return l; };

  Object.assign(props, {
    chair(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0xd99a5b, { rough: 0.6 }), h = o.h ?? 0.3;
      put(g, RB(0.4, 0.05, 0.4, c), 0, h, 0);
      for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) put(g, CY(0.018, 0.018, h, c, { seg: 8 }), x * 0.17, h / 2, z * 0.17);
      if (o.back !== false) { put(g, RB(0.4, 0.42, 0.04, c), 0, h + 0.24, -0.18); }
      g.userData.seat = h + 0.025;
      return g;
    },
    stool(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0x2f3540), h = o.h ?? 0.5;
      put(g, CY(0.17, 0.17, 0.05, clay(o.seat ?? 0xe8574f)), 0, h, 0);
      put(g, CY(0.025, 0.025, h, c, { seg: 10 }), 0, h / 2, 0);
      put(g, CY(0.15, 0.17, 0.03, c), 0, 0.015, 0);
      return g;
    },
    officeChair(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0x2c3340, { rough: 0.7 }), m = clay(0x8a8f98, { rough: 0.35 }), h = o.h ?? 0.32;
      put(g, RB(0.44, 0.08, 0.42, c, { r: 0.035 }), 0, h, 0);
      const back = put(g, RB(0.42, 0.5, 0.07, c, { r: 0.03 }), 0, h + 0.32, -0.2); back.rotation.x = -0.12;
      put(g, CY(0.025, 0.025, h - 0.06, m, { seg: 10 }), 0, (h - 0.06) / 2 + 0.05, 0);
      for (let i = 0; i < 5; i++) { const a = i / 5 * TAU; const s = put(g, RB(0.26, 0.03, 0.04, m), Math.cos(a) * 0.12, 0.06, Math.sin(a) * 0.12); s.rotation.y = -a; put(g, SP(0.03, 0x1b1b1f, { seg: 10 }), Math.cos(a) * 0.24, 0.03, Math.sin(a) * 0.24); }
      return g;
    },
    desk(o = {}) {
      const g = new T.Group(), w = o.w ?? 1.3, d = o.d ?? 0.62, h = o.h ?? 0.58, c = clay(o.color ?? 0xf2efe8, { rough: 0.5 }), leg = clay(o.legs ?? 0x3b4250);
      put(g, RB(w, 0.04, d, c, { r: 0.015 }), 0, h, 0);
      for (const s of [-1, 1]) put(g, RB(0.04, h, d * 0.9, leg, { r: 0.01 }), s * (w / 2 - 0.06), h / 2, 0);
      if (o.drawers) put(g, RB(0.36, h * 0.7, d * 0.85, c), w / 2 - 0.26, h * 0.35 + 0.15, 0);
      g.userData.top = h + 0.02;
      return g;
    },
    laptop(o = {}) {
      const g = new T.Group(), body = clay(o.color ?? 0xb8bcc4, { rough: 0.35 });
      put(g, RB(0.36, 0.018, 0.25, body, { r: 0.006 }), 0, 0.009, 0);
      const lid = new T.Group(); lid.position.set(0, 0.018, -0.12); lid.rotation.x = -0.28; g.add(lid);
      put(lid, RB(0.36, 0.24, 0.012, body, { r: 0.006 }), 0, 0.12, 0);
      const scr = pic(0.33, 0.21, o.draw || drawChartScreen("#ffffff"), { px: 384 }); scr.position.set(0, 0.12, 0.007); lid.add(scr);
      return g;
    },
    monitor(o = {}) {
      const g = new T.Group(), dark = clay(0x22252b, { rough: 0.4 }), w = o.w ?? 0.6, h = w * 0.58;
      put(g, RB(0.22, 0.015, 0.16, dark), 0, 0.008, 0);
      put(g, RB(0.04, 0.22, 0.03, dark), 0, 0.12, -0.03);
      put(g, RB(w + 0.03, h + 0.03, 0.03, dark, { r: 0.01 }), 0, 0.22 + h / 2, 0);
      const s = pic(w, h, o.draw || drawChartScreen("#f7f9fc"), { px: 512 }); s.position.set(0, 0.22 + h / 2, 0.016); g.add(s);
      return g;
    },
    phone(o = {}) {
      const g = new T.Group();
      put(g, RB(0.08, 0.16, 0.01, clay(o.color ?? 0x1d1f25, { rough: 0.3 }), { r: 0.004 }), 0, 0, 0);
      const s = pic(0.072, 0.15, o.draw || ((c, W, H) => { const gr = c.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, "#6f7cff"); gr.addColorStop(1, "#47c2c8"); c.fillStyle = gr; c.fillRect(0, 0, W, H); c.fillStyle = "rgba(255,255,255,.85)"; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { roundRect(c, W * (0.1 + i * 0.21), H * (0.2 + j * 0.12), W * 0.15, W * 0.15, 8); c.fill(); } }), { px: 128 });
      s.position.z = 0.0055; g.add(s);
      return g;
    },
    mug(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0xffffff, { rough: 0.35 });
      put(g, CY(0.04, 0.036, 0.09, c), 0, 0.045, 0);
      const h = put(g, mesh(new T.TorusGeometry(0.025, 0.007, 8, 16), c), 0.045, 0.05, 0); h.rotation.y = 0;
      put(g, CY(0.034, 0.034, 0.005, clay(0x5a3420)), 0, 0.085, 0);
      return g;
    },
    books(o = {}) {
      const g = new T.Group(), r = rng(o.seed ?? 4), cols = [0xe8574f, 0x4f86c6, 0xf2d04b, 0x58b98f, 0x9b6fd6, 0xf29d4b];
      let y = 0;
      for (let i = 0; i < (o.n ?? 3); i++) { const h = 0.03 + r() * 0.025; const b = put(g, RB(0.2 + r() * 0.06, h, 0.15 + r() * 0.03, cols[Math.floor(r() * cols.length)], { r: 0.004 }), (r() - 0.5) * 0.02, y + h / 2, 0); b.rotation.y = (r() - 0.5) * 0.3; y += h; }
      return g;
    },
    /** Bookcase: a shelf of books (one InstancedMesh). */
    bookcase(o = {}) {
      return props.shelf(Object.assign({ w: 1.1, h: 1.7, d: 0.32, rows: 4, cols: 9, seed: 13, frame: o.frame ?? 0xc98a5a, palette: [0xe8574f, 0x4f86c6, 0xf2d04b, 0x58b98f, 0x9b6fd6, 0xf29d4b, 0x2f3540, 0xf7f7f4] }, o));
    },
    /** Ceiling pendant lamp (hang it at the ceiling height, y = 0 is the ceiling). */
    pendant(o = {}) {
      const g = new T.Group(), L = o.l ?? 0.9;
      put(g, CY(0.006, 0.006, L, clay(0x1b1b1f), { seg: 6, cast: false }), 0, -L / 2, 0);
      put(g, mesh(new T.ConeGeometry(o.r ?? 0.18, 0.2, 24, 1, true), new T.MeshStandardMaterial({ color: o.color ?? 0x2f3540, roughness: 0.5, side: T.DoubleSide }), { cast: false }), 0, -L - 0.08, 0);
      put(g, SP(0.05, clay(0xfff6e0, { emissive: o.on ? 0xffe2a8 : undefined, emissiveIntensity: 2 }), { seg: 12, cast: false }), 0, -L - 0.15, 0);
      nightLight(g, o.on, 0, -L - 0.3, 0, { intensity: o.intensity ?? 4, distance: 4 });
      return g;
    },
    lamp(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0x2f3540, { rough: 0.4 }), h = o.h ?? 0.42;
      put(g, CY(0.08, 0.1, 0.03, c), 0, 0.015, 0);
      put(g, CY(0.012, 0.012, h, c, { seg: 8 }), 0, h / 2, 0);
      put(g, CY(0.09, 0.15, 0.16, clay(o.shade ?? 0xf6e7c8, { rough: 0.9, emissive: o.on ? 0xffd9a0 : undefined, emissiveIntensity: 1.2 })), 0, h + 0.04, 0);
      nightLight(g, o.on, 0, h + 0.05, 0.1, { intensity: o.intensity ?? 3.5, distance: 4 });
      return g;
    },
    bed(o = {}) {
      const g = new T.Group(), w = o.w ?? 1.5, L = o.l ?? 2.0, wood = clay(o.frame ?? 0xc98a5a, { rough: 0.6 });
      put(g, RB(w, 0.22, L, wood), 0, 0.15, 0);
      put(g, RB(w + 0.04, 0.75, 0.08, wood, { r: 0.03 }), 0, 0.38, -L / 2);
      put(g, RB(w - 0.06, 0.16, L - 0.08, 0xf7f5ef, { r: 0.05 }), 0, 0.33, 0.02);
      put(g, RB(w - 0.02, 0.06, L * 0.62, clay(o.blanket ?? 0x6fa8dc, { rough: 0.9 }), { r: 0.03 }), 0, 0.43, L * 0.18);
      for (const s of (w > 1.1 ? [-1, 1] : [0])) put(g, RB(w > 1.1 ? w * 0.4 : w * 0.7, 0.1, 0.32, clay(0xffffff, { rough: 0.9 }), { r: 0.045 }), s * w * 0.23, 0.46, -L / 2 + 0.28);
      g.userData.top = 0.46;
      return g;
    },
    nightstand(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0xd9b48a, { rough: 0.55 });
      put(g, RB(0.42, 0.45, 0.38, c), 0, 0.225, 0);
      put(g, RB(0.36, 0.005, 0.01, clay(0x8a6a4a)), 0, 0.3, 0.19);
      put(g, SP(0.018, 0xe0b23a, { seg: 10 }), 0, 0.37, 0.2);
      g.userData.top = 0.45;
      return g;
    },
    wardrobe(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0xf2efe8, { rough: 0.5 }), w = o.w ?? 1.1, h = o.h ?? 2.0;
      put(g, RB(w, h, 0.55, c), 0, h / 2, 0);
      put(g, RB(0.008, h - 0.1, 0.01, clay(0xbdb8ad)), 0, h / 2, 0.28);
      for (const s of [-1, 1]) put(g, RB(0.02, 0.22, 0.03, clay(0x8a8f98, { rough: 0.3 })), s * 0.06, h * 0.55, 0.29);
      return g;
    },
    fridge(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0xf4f5f6, { rough: 0.3 }), h = o.h ?? 1.75;
      put(g, RB(0.7, h, 0.66, c, { r: 0.05 }), 0, h / 2, 0);
      put(g, RB(0.68, 0.01, 0.01, clay(0xc5c8cc)), 0, h * 0.68, 0.335);
      for (const y of [h * 0.82, h * 0.45]) put(g, RB(0.03, 0.28, 0.04, clay(0x9aa0a8, { rough: 0.25 })), -0.27, y, 0.35);
      return g;
    },
    stove(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0xe9eaec, { rough: 0.35 }), dark = clay(0x22252b, { rough: 0.4 });
      put(g, RB(0.6, 0.86, 0.6, c), 0, 0.43, 0);
      put(g, RB(0.6, 0.02, 0.6, dark, { r: 0.008 }), 0, 0.87, 0);
      for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) put(g, CY(0.07, 0.07, 0.025, 0x3b3f47, { seg: 18 }), x * 0.14, 0.89, z * 0.13);
      const win = put(g, RB(0.42, 0.26, 0.01, glassMat({ color: 0x20242c, opacity: 0.85 })), 0, 0.42, 0.302);
      put(g, RB(0.44, 0.03, 0.04, clay(0x9aa0a8, { rough: 0.3 })), 0, 0.66, 0.33);
      for (let i = 0; i < 4; i++) put(g, CY(0.025, 0.025, 0.03, dark, { seg: 12 }), -0.2 + i * 0.13, 0.78, 0.31).rotation.x = Math.PI / 2;
      g.userData.top = 0.88; void win;
      return g;
    },
    /** A run of base cabinets with a worktop; sink: x of a sink (or null). */
    cabinets(o = {}) {
      const g = new T.Group(), w = o.w ?? 2.0, h = o.h ?? 0.86, d = o.d ?? 0.6, c = clay(o.color ?? 0x7fb3a6, { rough: 0.55 });
      put(g, RB(w, h - 0.04, d, c, { r: 0.012 }), 0, (h - 0.04) / 2, 0);
      const n = Math.max(1, Math.round(w / 0.5));
      for (let i = 0; i < n; i++) {
        const x = -w / 2 + (i + 0.5) * w / n;
        put(g, RB(w / n - 0.03, h - 0.12, 0.012, clay(o.door ?? 0x8fc2b5, { rough: 0.5 }), { r: 0.006 }), x, (h - 0.04) / 2, d / 2 + 0.006);
        put(g, RB(0.12, 0.015, 0.02, clay(0x9aa0a8, { rough: 0.3 })), x, h - 0.15, d / 2 + 0.02);
      }
      put(g, RB(w + 0.04, 0.04, d + 0.03, clay(o.top ?? 0xf3f1ec, { rough: 0.3 }), { r: 0.01 }), 0, h - 0.02, 0.01);
      if (o.sink != null) {
        put(g, RB(0.5, 0.01, 0.36, clay(0xb9bec6, { rough: 0.2, env: 1 })), o.sink, h + 0.002, 0.03);
        put(g, RB(0.44, 0.01, 0.3, clay(0x8e949c, { rough: 0.2 })), o.sink, h + 0.006, 0.03);
        const m = clay(0xc9ced6, { rough: 0.15, env: 1 });
        put(g, CY(0.015, 0.015, 0.28, m, { seg: 10 }), o.sink, h + 0.14, -0.2);
        put(g, CY(0.012, 0.012, 0.16, m, { seg: 10 }), o.sink, h + 0.27, -0.13).rotation.x = Math.PI / 2;
      }
      g.userData.top = h;
      return g;
    },
    upperCabinets(o = {}) {
      const g = new T.Group(), w = o.w ?? 2.0, c = clay(o.color ?? 0xf2efe8, { rough: 0.5 });
      put(g, RB(w, 0.62, 0.34, c, { r: 0.012 }), 0, 0, 0);
      const n = Math.max(1, Math.round(w / 0.5));
      for (let i = 0; i < n; i++) put(g, RB(0.012, 0.12, 0.02, clay(0x9aa0a8, { rough: 0.3 })), -w / 2 + (i + 0.5) * w / n + (i % 2 ? -1 : 1) * (w / n / 2 - 0.05), -0.2, 0.18);
      return g;
    },
    toilet(o = {}) {
      const g = new T.Group(), c = clay(0xfbfbfa, { rough: 0.2 });
      put(g, CY(0.15, 0.12, 0.3, c), 0, 0.15, 0.05);
      const bowl = put(g, CY(0.2, 0.16, 0.1, c), 0, 0.33, 0.08); bowl.scale.z = 1.25;
      const lid = put(g, CY(0.2, 0.2, 0.025, c), 0, 0.39, 0.08); lid.scale.z = 1.25;
      put(g, RB(0.42, 0.36, 0.17, c, { r: 0.04 }), 0, 0.52, -0.2);
      put(g, RB(0.08, 0.03, 0.03, clay(0xc9ced6, { rough: 0.15 })), 0.12, 0.66, -0.2);
      return g;
    },
    shower(o = {}) {
      const g = new T.Group(), w = o.w ?? 0.95, d = o.d ?? 0.95, h = 2.0, m = clay(0xc9ced6, { rough: 0.15 });
      put(g, RB(w, 0.06, d, 0xf4f5f6, { r: 0.02 }), 0, 0.03, 0);
      put(g, RB(0.008, h, d, glassMat({ opacity: 0.22 })), w / 2, h / 2, 0);
      put(g, RB(w, h, 0.008, glassMat({ opacity: 0.22 })), 0, h / 2, d / 2);
      for (const [x, z, hh] of [[w / 2, d / 2, h], [w / 2, -d / 2, h], [-w / 2, d / 2, h]]) put(g, RB(0.025, hh, 0.025, m), x, hh / 2, z);
      put(g, CY(0.012, 0.012, 1.6, m, { seg: 8 }), -w / 2 + 0.08, 1.1, -d / 2 + 0.06);
      put(g, CY(0.09, 0.07, 0.03, m, { seg: 20 }), -w / 2 + 0.2, 1.9, -d / 2 + 0.12);
      return g;
    },
    mirror(o = {}) {
      const g = new T.Group(), w = o.w ?? 0.7, h = o.h ?? 0.85;
      put(g, RB(w + 0.05, h + 0.05, 0.03, clay(o.frame ?? 0x2f3540)), 0, 0, 0);
      // A drawn reflection (a real one would show the empty room behind the camera).
      put(g, pic(w, h, (c, W, H) => { const gr = c.createLinearGradient(0, 0, W, H); gr.addColorStop(0, "#eef6fa"); gr.addColorStop(1, "#bcd6e4"); c.fillStyle = gr; c.fillRect(0, 0, W, H); c.fillStyle = "rgba(255,255,255,.7)"; for (const [x, k] of [[0.25, 0.12], [0.45, 0.05]]) { c.beginPath(); c.moveTo(W * x, 0); c.lineTo(W * (x + k), 0); c.lineTo(W * (x + k - 0.35), H); c.lineTo(W * (x - 0.35), H); c.fill(); } }, { lit: true, px: 256, rough: 0.1 }), 0, 0, 0.017);
      return g;
    },
    towel(o = {}) {
      const g = new T.Group();
      put(g, CY(0.012, 0.012, 0.6, clay(0xc9ced6, { rough: 0.15 }), { seg: 8 }), 0, 0, 0.04).rotation.z = Math.PI / 2;
      put(g, RB(0.42, 0.6, 0.03, clay(o.color ?? 0xf29d4b, { rough: 0.95 }), { r: 0.012 }), 0, -0.28, 0.05);
      return g;
    },
    /** A board on the wall: whiteboard (default), chalk (green) or cork; draw(g, W, H) for its content. */
    board(o = {}) {
      const g = new T.Group(), w = o.w ?? 1.6, h = o.h ?? 0.95;
      const kind = o.kind ?? "white";
      put(g, RB(w + 0.08, h + 0.08, 0.04, clay(kind === "chalk" ? 0xb07a4f : 0xc5cad2, { rough: 0.4 })), 0, 0, 0);
      const bg = { white: "#fbfcfd", chalk: "#2f5b46", cork: "#c99a64" }[kind];
      put(g, pic(w, h, (c, W, H) => { c.fillStyle = bg; c.fillRect(0, 0, W, H); (o.draw || drawBoard(kind))(c, W, H); }, { lit: true, px: 768, rough: kind === "white" ? 0.25 : 0.9 }), 0, 0, 0.021);
      put(g, RB(w * 0.5, 0.025, 0.07, clay(kind === "chalk" ? 0xb07a4f : 0xc5cad2)), 0, -h / 2 - 0.05, 0.04);
      return g;
    },
    tv(o = {}) {
      const g = new T.Group(), w = o.w ?? 1.4, h = w * 0.5625;
      put(g, RB(w + 0.04, h + 0.04, 0.04, clay(0x16171b, { rough: 0.3 }), { r: 0.012 }), 0, 0, 0);
      const s = pic(w, h, o.draw || drawChartScreen("#16233f", true), { px: 768 }); s.position.z = 0.021; g.add(s);
      g.userData.screen = s;
      return g;
    },
    waterCooler(o = {}) {
      const g = new T.Group();
      put(g, RB(0.32, 0.9, 0.32, 0xf2f2ef, { r: 0.03 }), 0, 0.45, 0);
      put(g, CY(0.13, 0.13, 0.34, glassMat({ color: 0x7cc4f2, opacity: 0.55 })), 0, 1.07, 0);
      for (const [x, c] of [[-0.06, 0x4f86c6], [0.06, 0xe8574f]]) put(g, RB(0.04, 0.04, 0.04, c), x, 0.72, 0.17);
      return g;
    },
    /** Glass wall with a thin frame (offices, banks). */
    glassWall(o = {}) {
      const g = new T.Group(), w = o.w ?? 3, h = o.h ?? 2.3, m = clay(o.frame ?? 0x3b4250, { rough: 0.4 });
      put(g, RB(w, h, 0.012, glassMat({ opacity: o.opacity ?? 0.22 })), 0, h / 2, 0);
      for (const y of [0.02, h]) put(g, RB(w, 0.04, 0.05, m), 0, y, 0);
      for (let i = 0; i <= (o.panes ?? 3); i++) put(g, RB(0.04, h, 0.05, m), -w / 2 + i * w / (o.panes ?? 3), h / 2, 0);
      return g;
    },
    /** Cubicle partition: a low fabric panel. */
    partition(o = {}) {
      const g = new T.Group(), w = o.w ?? 1.4, h = o.h ?? 1.0;
      put(g, RB(w, h, 0.05, clay(o.color ?? 0x9fb2c8, { rough: 0.95 }), { r: 0.015 }), 0, h / 2, 0);
      put(g, RB(w + 0.02, 0.03, 0.07, clay(0x6b7686, { rough: 0.4 })), 0, h, 0);
      return g;
    },
    atm(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0x2f6fb8, { rough: 0.4 });
      put(g, RB(0.62, 1.55, 0.5, c, { r: 0.03 }), 0, 0.775, 0);
      put(g, RB(0.5, 0.3, 0.08, clay(0x22252b)), 0, 1.22, 0.27).rotation.x = -0.2;
      put(g, pic(0.4, 0.24, (c2, W, H) => { c2.fillStyle = "#e9f3ff"; c2.fillRect(0, 0, W, H); text(c2, o.label ?? "SAQUE", W / 2, H * 0.35, H * 0.16, { color: "#2f6fb8" }); c2.fillStyle = "#2f6fb8"; for (let i = 0; i < 4; i++) { roundRect(c2, i % 2 ? W * 0.55 : W * 0.08, H * (0.55 + Math.floor(i / 2) * 0.2), W * 0.37, H * 0.14, 6); c2.fill(); } }, { px: 256 }), 0, 1.23, 0.315).rotation.x = -0.2;
      const kp = put(g, RB(0.34, 0.04, 0.2, clay(0x3b4250)), 0, 0.98, 0.28); kp.rotation.x = 0.25;
      for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) put(kp, RB(0.05, 0.015, 0.035, 0xd9dde3, { r: 0.004 }), -0.07 + i * 0.07, 0.025, -0.06 + j * 0.042);
      put(g, RB(0.24, 0.02, 0.02, 0x16171b), 0, 0.85, 0.255);
      put(g, RB(0.66, 0.16, 0.54, clay(0xf2f2ef), { r: 0.03 }), 0, 1.62, 0);
      return g;
    },
    /** A service counter with a glass screen (bank teller, clinic reception). */
    tellerWindow(o = {}) {
      const g = props.counter({ w: o.w ?? 1.3, h: 0.9, d: 0.6, color: o.color ?? 0x2f6fb8, panel: o.panel ?? 0x4a86cc });
      put(g, RB((o.w ?? 1.3) * 0.92, 0.75, 0.012, glassMat({ opacity: 0.2 })), 0, 0.96 + 0.38, -0.05);
      put(g, RB(0.3, 0.12, 0.014, clay(0x3b4250)), 0, 0.98, -0.04);
      return g;
    },
    /** Queue posts with belts, along x. */
    queuePosts(o = {}) {
      const g = new T.Group(), n = o.n ?? 4, gap = o.gap ?? 0.9, m = clay(0xc9ced6, { rough: 0.2 }), belt = clay(o.belt ?? 0xd2232a);
      for (let i = 0; i < n; i++) { put(g, CY(0.02, 0.02, 0.9, m, { seg: 10 }), i * gap, 0.45, 0); put(g, CY(0.13, 0.14, 0.03, m), i * gap, 0.015, 0); if (i) put(g, RB(gap - 0.04, 0.05, 0.008, belt, { r: 0.002 }), (i - 0.5) * gap, 0.85, 0); }
      return g;
    },
    /** "Now serving" display. */
    ticketDisplay(o = {}) {
      const g = new T.Group();
      put(g, RB(0.9, 0.42, 0.06, clay(0x16171b)), 0, 0, 0);
      put(g, pic(0.84, 0.36, (c, W, H) => { c.fillStyle = "#0b0c0f"; c.fillRect(0, 0, W, H); text(c, o.title ?? "SENHA", W * 0.28, H / 2, H * 0.3, { color: "#ffd83a" }); text(c, o.number ?? "042", W * 0.72, H / 2, H * 0.62, { color: "#ff4d3d" }); }, { px: 512 }), 0, 0, 0.031);
      return g;
    },
    /** Examination bed (clinic). */
    examBed(o = {}) {
      const g = new T.Group(), m = clay(0xc9ced6, { rough: 0.25 }), pad = clay(o.color ?? 0x58b98f, { rough: 0.7 });
      for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) put(g, CY(0.02, 0.02, 0.5, m, { seg: 8 }), x * 0.85, 0.25, z * 0.25);
      put(g, RB(1.8, 0.1, 0.62, pad, { r: 0.04 }), 0.1, 0.55, 0);
      const head = put(g, RB(0.6, 0.1, 0.62, pad, { r: 0.04 }), -0.98, 0.7, 0); head.rotation.z = -0.45;
      put(g, RB(1.3, 0.012, 0.45, clay(0xffffff, { rough: 0.95 })), 0.25, 0.607, 0);
      g.userData.top = 0.6;
      return g;
    },
    /** A poster on the wall; draw(g, W, H). Named drawings: "body", "map", "chart", "price". */
    poster(o = {}) {
      const g = new T.Group(), w = o.w ?? 0.6, h = o.h ?? 0.85;
      const d = typeof o.draw === "function" ? o.draw : (POSTERS[o.draw] || POSTERS.chart);
      put(g, RB(w + 0.03, h + 0.03, 0.015, clay(o.frame ?? 0xf7f7f4)), 0, 0, 0);
      put(g, pic(w, h, d, { lit: true, px: 512 }), 0, 0, 0.009);
      return g;
    },
    /** School desk with its chair (facing +z). */
    schoolDesk(o = {}) {
      const g = new T.Group();
      put(g, props.desk({ w: 0.6, d: 0.42, h: 0.5, color: o.color ?? 0xd9b48a, legs: 0x3b4250 }), 0, 0, 0);
      put(g, props.chair({ color: o.chair ?? 0x4f86c6, h: 0.3 }), 0, 0, -0.38).rotation.y = 0;
      return g;
    },
    /** Supermarket gondola: shelves of products on both faces. */
    gondola(o = {}) {
      const g = new T.Group(), w = o.w ?? 2.4, h = o.h ?? 1.6;
      const pal = o.palette ?? [0xe8574f, 0xf2d04b, 0x4f86c6, 0x58b98f, 0xf29d4b, 0xffffff, 0x9b6fd6, 0xd2232a];
      for (const s of [-1, 1]) { const sh = props.shelf({ w, h, d: 0.38, rows: o.rows ?? 4, cols: o.cols ?? 10, seed: (o.seed ?? 31) + s, palette: pal, frame: o.frame ?? 0xe4e6ea }); sh.position.z = s * 0.21; sh.rotation.y = s > 0 ? 0 : Math.PI; g.add(sh); }
      put(g, RB(w + 0.04, 0.1, 0.86, clay(o.frame ?? 0xe4e6ea)), 0, 0.05, 0);
      return g;
    },
    cart(o = {}) {
      const g = new T.Group(), m = clay(o.color ?? 0xc9ced6, { rough: 0.25 }), red = clay(o.handle ?? 0xd2232a);
      const bw = 0.42, bl = 0.6, bh = 0.32, y0 = 0.36;
      for (const y of [y0, y0 + bh]) for (const [x, z, w, l] of [[0, -bl / 2, bw, 0.015], [0, bl / 2, bw, 0.015], [-bw / 2, 0, 0.015, bl], [bw / 2, 0, 0.015, bl]]) put(g, RB(w, 0.015, l, m, { r: 0.004 }), x, y, z);
      for (let i = 1; i < 6; i++) for (const s of [-1, 1]) put(g, RB(0.008, bh, 0.008, m), s * bw / 2, y0 + bh / 2, -bl / 2 + i * bl / 6);
      for (let i = 1; i < 4; i++) for (const s of [-1, 1]) put(g, RB(0.008, bh, 0.008, m), -bw / 2 + i * bw / 4, y0 + bh / 2, s * bl / 2);
      put(g, RB(bw, 0.01, bl, glassMat({ color: 0xc9ced6, opacity: 0.5 })), 0, y0, 0);
      put(g, CY(0.018, 0.018, bw + 0.04, red, { seg: 10 }), 0, y0 + bh + 0.12, -bl / 2 - 0.1).rotation.z = Math.PI / 2;
      for (const s of [-1, 1]) put(g, RB(0.015, 0.16, 0.015, m), s * bw / 2, y0 + bh + 0.05, -bl / 2 - 0.05).rotation.x = 0.5;
      for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { put(g, RB(0.015, y0 - 0.05, 0.015, m), x * bw / 2.2, (y0 - 0.05) / 2 + 0.05, z * bl / 2.3); put(g, CY(0.04, 0.04, 0.025, 0x1b1b1f, { seg: 14 }), x * bw / 2.2, 0.04, z * bl / 2.3).rotation.z = Math.PI / 2; }
      if (o.full) { const r = rng(9); const pal = [0xe8574f, 0xf2d04b, 0x58b98f, 0xf29d4b, 0xffffff]; for (let i = 0; i < 7; i++) put(g, RB(0.1 + r() * 0.06, 0.1 + r() * 0.1, 0.1, pal[i % pal.length], { r: 0.015 }), (r() - 0.5) * 0.25, y0 + 0.07 + r() * 0.08, (r() - 0.5) * 0.4).rotation.y = r(); }
      return g;
    },
    /** Checkout: counter with a moving belt (update(t)), a register and a bagging area. */
    checkout(o = {}) {
      const g = new T.Group(), L = o.l ?? 1.8;
      put(g, RB(0.7, 0.8, L, clay(o.color ?? 0xd2232a), { r: 0.02 }), 0, 0.4, 0);
      const beltTex = canvasTex(64, 256, (c, W, H) => { c.fillStyle = "#24272e"; c.fillRect(0, 0, W, H); c.fillStyle = "#30343c"; for (let y = 0; y < H; y += 16) c.fillRect(0, y, W, 6); }, { repeat: [1, 6] });
      const belt = put(g, mesh(new T.PlaneGeometry(0.5, L * 0.6), clay(0xffffff, { map: beltTex, rough: 0.8 }), { cast: false }), -0.05, 0.805, L * 0.15); belt.rotation.x = -Math.PI / 2;
      put(g, RB(0.6, 0.04, L * 0.35, clay(0xf3f1ec, { rough: 0.3 })), 0, 0.82, -L * 0.3);
      put(g, props.monitor({ w: 0.3, draw: (c, W, H) => { c.fillStyle = "#0e2a1f"; c.fillRect(0, 0, W, H); text(c, o.total ?? "R$ 287,90", W / 2, H / 2, H * 0.26, { color: "#53f29a" }); } }), 0.2, 0.84, -L * 0.25).rotation.y = -Math.PI / 2;
      g.userData.update = (t) => { beltTex.offset.y = -t * 0.6; };
      g.userData.top = 0.82;
      return g;
    },
    /** A big price tag (canvas): text and an old price struck out. */
    priceTag(o = {}) {
      const g = new T.Group(), w = o.w ?? 0.6, h = o.h ?? 0.36;
      put(g, RB(w, h, 0.02, clay(o.bg ?? 0xffd83a)), 0, 0, 0);
      put(g, pic(w * 0.96, h * 0.92, (c, W, H) => { c.fillStyle = o.bgCss ?? "#ffd83a"; c.fillRect(0, 0, W, H); if (o.old) { text(c, o.old, W / 2, H * 0.24, H * 0.18, { color: "#7a6b2a", weight: 800 }); c.strokeStyle = "#d2232a"; c.lineWidth = H * 0.03; c.beginPath(); c.moveTo(W * 0.3, H * 0.25); c.lineTo(W * 0.7, H * 0.22); c.stroke(); } text(c, o.text ?? "R$ 9,99", W / 2, o.old ? H * 0.62 : H / 2, H * 0.42, { color: "#d2232a" }); }, { lit: true, px: 512 }), 0, 0, 0.011);
      return g;
    },
    displayCase(o = {}) {
      const g = new T.Group(), w = o.w ?? 1.3;
      put(g, RB(w, 0.55, 0.6, clay(o.color ?? 0x2f3540), { r: 0.02 }), 0, 0.275, 0);
      put(g, RB(w, 0.45, 0.58, glassMat({ opacity: 0.18 })), 0, 0.78, 0);
      put(g, RB(w - 0.04, 0.02, 0.54, clay(0xf3f1ec)), 0, 0.78, 0);
      const r = rng(o.seed ?? 5), pal = [0xf2d04b, 0xe8574f, 0x9b6fd6, 0x58b98f, 0x4f86c6];
      for (let i = 0; i < 6; i++) put(g, RB(0.12, 0.08 + r() * 0.06, 0.12, pal[i % pal.length], { r: 0.02 }), -w / 2 + 0.15 + i * (w - 0.3) / 5, 0.6, 0.02);
      for (let i = 0; i < 4; i++) put(g, SP(0.05, pal[(i + 2) % pal.length], { seg: 14 }), -w / 2 + 0.25 + i * (w - 0.5) / 3, 0.84, 0);
      g.userData.top = 1.01;
      return g;
    },
    cardMachine(o = {}) {
      const g = new T.Group();
      put(g, RB(0.08, 0.04, 0.16, clay(o.color ?? 0x16171b, { rough: 0.35 }), { r: 0.012 }), 0, 0.02, 0);
      const s = put(g, pic(0.06, 0.05, (c, W, H) => { c.fillStyle = "#53f29a"; c.fillRect(0, 0, W, H); text(c, "✓", W / 2, H / 2, H * 0.7, { color: "#0e2a1f" }); }, { px: 64 }), 0, 0.041, -0.04); s.rotation.x = -Math.PI / 2;
      return g;
    },
    bag(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0xd9b48a, { rough: 0.9 });
      put(g, RB(0.26, 0.32, 0.14, c, { r: 0.01 }), 0, 0.16, 0);
      put(g, mesh(new T.TorusGeometry(0.06, 0.008, 6, 20, Math.PI), c), 0, 0.32, 0);
      return g;
    },
    cafeTable(o = {}) {
      const g = new T.Group(), m = clay(o.legs ?? 0x2f3540, { rough: 0.4 });
      put(g, CY(o.r ?? 0.36, o.r ?? 0.36, 0.035, clay(o.color ?? 0xf3f1ec, { rough: 0.35 }), { seg: 32 }), 0, 0.58, 0);
      put(g, CY(0.025, 0.025, 0.56, m, { seg: 10 }), 0, 0.29, 0);
      put(g, CY(0.18, 0.2, 0.025, m), 0, 0.012, 0);
      g.userData.top = 0.6;
      return g;
    },
    coffeeMachine(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0xc9ced6, { rough: 0.2 }), dark = clay(0x22252b, { rough: 0.4 });
      put(g, RB(0.55, 0.42, 0.4, c, { r: 0.03 }), 0, 0.21, 0);
      put(g, RB(0.5, 0.06, 0.36, dark), 0, 0.45, 0);
      for (const s of [-1, 1]) { put(g, CY(0.03, 0.025, 0.06, dark, { seg: 12 }), s * 0.12, 0.27, 0.12); put(g, props.mug({ color: 0xffffff }), s * 0.12, 0.08, 0.12); }
      put(g, RB(0.3, 0.12, 0.012, dark), 0, 0.36, 0.205);
      return g;
    },
    car(o = {}) {
      const g = new T.Group(), body = clay(o.color ?? 0xe8574f, { rough: 0.3, env: 1 }), dark = clay(0x1b1b1f, { rough: 0.5 }), glass = glassMat({ color: 0x2a3a4e, opacity: 0.85 });
      put(g, RB(1.75, 0.5, 3.6, body, { r: 0.14, seg: 4 }), 0, 0.5, 0);
      put(g, RB(1.55, 0.48, 1.9, body, { r: 0.16, seg: 4 }), 0, 0.92, -0.25);
      put(g, RB(1.57, 0.36, 1.7, glass, { r: 0.12 }), 0, 0.94, -0.25);
      for (const [x, z] of [[-1, 1.15], [1, 1.15], [-1, -1.2], [1, -1.2]]) { const w = put(g, CY(0.33, 0.33, 0.24, dark, { seg: 24 }), x * 0.8, 0.33, z); w.rotation.z = Math.PI / 2; put(g, CY(0.18, 0.18, 0.25, clay(0xc9ced6, { rough: 0.25 }), { seg: 16 }), x * 0.8, 0.33, z).rotation.z = Math.PI / 2; }
      for (const s of [-1, 1]) { put(g, RB(0.32, 0.1, 0.04, clay(0xfff6d8, { emissive: o.lights ? 0xfff1c0 : undefined, emissiveIntensity: 2 })), s * 0.58, 0.6, 1.8); put(g, RB(0.3, 0.08, 0.04, clay(0xd2232a, { emissive: o.lights ? 0xff2a2a : undefined })), s * 0.6, 0.62, -1.8); }
      put(g, RB(1.7, 0.12, 0.08, clay(0x2f3540)), 0, 0.32, 1.8);
      put(g, RB(1.7, 0.12, 0.08, clay(0x2f3540)), 0, 0.32, -1.8);
      return g;
    },
    tree(o = {}) {
      const g = new T.Group(), s = o.size ?? 1, r = rng(o.seed ?? 3);
      const leaf = clay(o.color ?? 0x4a9a4e, { rough: 0.85 }), leaf2 = clay(o.color2 ?? 0x5bb35b, { rough: 0.85 });
      put(g, CY(0.08 * s, 0.12 * s, 1.6 * s, clay(0x8a5a3a, { rough: 0.9 }), { seg: 12 }), 0, 0.8 * s, 0);
      for (let i = 0; i < 7; i++) { const a = r() * TAU, d = (i ? 0.35 + r() * 0.3 : 0) * s; put(g, SP((0.45 + r() * 0.25) * s, i % 2 ? leaf : leaf2, { seg: 18 }), Math.cos(a) * d, (1.85 + r() * 0.55 + (i ? 0 : 0.25)) * s, Math.sin(a) * d); }
      return g;
    },
    bush(o = {}) {
      const g = new T.Group(), r = rng(o.seed ?? 8), leaf = clay(o.color ?? 0x4a9a4e, { rough: 0.85 });
      for (let i = 0; i < (o.n ?? 4); i++) put(g, SP(0.22 + r() * 0.12, leaf, { seg: 16 }), (i - (o.n ?? 4) / 2) * 0.28 + r() * 0.08, 0.2, (r() - 0.5) * 0.15);
      return g;
    },
    /** Street light; on: lit (night). */
    lampPost(o = {}) {
      const g = new T.Group(), m = clay(o.color ?? 0x3b4250, { rough: 0.45 }), h = o.h ?? 3.6;
      put(g, CY(0.05, 0.07, h, m, { seg: 12 }), 0, h / 2, 0);
      put(g, RB(0.7, 0.05, 0.08, m), 0.3, h, 0);
      put(g, RB(0.34, 0.08, 0.18, clay(0xfff3d6, { emissive: o.on ? 0xffe2a8 : undefined, emissiveIntensity: 2 })), 0.55, h - 0.05, 0);
      nightLight(g, o.on, 0.55, h - 0.3, 0, { intensity: 14, distance: 8, color: 0xffd9a0 });
      return g;
    },
    /** Utility pole with crossarm (wires are drawn by the set between poles). */
    utilityPole(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0xb9bcc2, { rough: 0.8 }), h = o.h ?? 6;
      put(g, CY(0.09, 0.13, h, c, { seg: 14 }), 0, h / 2, 0);
      put(g, RB(1.4, 0.1, 0.1, c), 0, h - 0.5, 0);
      for (const x of [-0.6, 0, 0.6]) put(g, CY(0.03, 0.03, 0.1, clay(0x6b7686)), x, h - 0.4, 0);
      g.userData.tops = [-0.6, 0, 0.6].map((x) => [x, h - 0.35]);
      return g;
    },
    /** A sagging cable between two points (world or group coordinates). */
    wire(a, b, o = {}) {
      const A = new T.Vector3(...a), B = new T.Vector3(...b), mid = A.clone().lerp(B, 0.5); mid.y -= o.sag ?? 0.35;
      const curve = new T.QuadraticBezierCurve3(A, mid, B);
      return mesh(new T.TubeGeometry(curve, 24, o.r ?? 0.012, 5, false), clay(o.color ?? 0x1b1b1f, { rough: 0.5 }), { receive: false });
    },
    trafficLight(o = {}) {
      const g = new T.Group(), m = clay(0x2f3540, { rough: 0.45 }), lit = o.light ?? "red";
      put(g, CY(0.05, 0.06, 2.6, m, { seg: 12 }), 0, 1.3, 0);
      put(g, RB(0.3, 0.8, 0.25, clay(0x16171b), { r: 0.04 }), 0, 2.9, 0);
      [["red", 0xff3b2f], ["yellow", 0xffc93a], ["green", 0x3ddc6a]].forEach(([n, c], i) => put(g, SP(0.085, clay(n === lit ? c : 0x3a3d44, { emissive: n === lit ? c : undefined, emissiveIntensity: 2.2 }), { seg: 14 }), 0, 3.15 - i * 0.25, 0.1));
      return g;
    },
    busStop(o = {}) {
      const g = new T.Group(), m = clay(o.color ?? 0x2f6fb8, { rough: 0.4 }), w = o.w ?? 2.4;
      put(g, RB(w + 0.2, 0.06, 1.0, m), 0, 2.3, 0);
      for (const s of [-1, 1]) put(g, RB(0.06, 2.3, 0.06, m), s * w / 2, 1.15, -0.4);
      put(g, RB(w, 1.6, 0.012, glassMat({ opacity: 0.25 })), 0, 1.2, -0.42);
      put(g, props.bench({ w: w * 0.7, color: 0xc9ced6 }), 0, 0, -0.18);
      put(g, props.sign(o.label ?? "ÔNIBUS", { w: 0.9, h: 0.24, bg: "#2f6fb8" }), w / 2 - 0.5, 2.48, 0);
      return g;
    },
    bench(o = {}) {
      const g = new T.Group(), w = o.w ?? 1.5, wood = clay(o.color ?? 0xc98a5a, { rough: 0.7 }), m = clay(0x3b4250, { rough: 0.45 });
      for (let i = 0; i < 3; i++) put(g, RB(w, 0.03, 0.11, wood, { r: 0.01 }), 0, 0.31, -0.13 + i * 0.13);
      for (let i = 0; i < 2; i++) put(g, RB(w, 0.1, 0.03, wood, { r: 0.01 }), 0, 0.5 + i * 0.14, -0.22).rotation.x = -0.15;
      for (const s of [-1, 1]) { put(g, RB(0.05, 0.3, 0.36, m), s * (w / 2 - 0.12), 0.15, 0); put(g, RB(0.05, 0.42, 0.05, m), s * (w / 2 - 0.12), 0.52, -0.22); }
      g.userData.seat = 0.33;
      return g;
    },
    fountain(o = {}) {
      const g = new T.Group(), stone = clay(0xd9d4c8, { rough: 0.8 }), water = new T.MeshStandardMaterial({ color: 0x6fc3df, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.85 });
      put(g, CY(1.0, 1.05, 0.4, stone, { seg: 40 }), 0, 0.2, 0);
      put(g, CY(0.92, 0.92, 0.02, water, { seg: 40 }), 0, 0.37, 0);
      put(g, CY(0.12, 0.16, 0.9, stone, { seg: 16 }), 0, 0.8, 0);
      put(g, CY(0.42, 0.25, 0.14, stone, { seg: 30 }), 0, 1.25, 0);
      const jet = put(g, CY(0.04, 0.08, 0.5, water, { seg: 12 }), 0, 1.55, 0);
      g.userData.update = (t) => { jet.scale.y = 1 + 0.12 * Math.sin(t * 7); };
      return g;
    },
    /** A house front: walls, a tiled roof (optional solar panels), door, barred windows. */
    house(o = {}) {
      const g = new T.Group(), w = o.w ?? 7, d = o.d ?? 6, h = o.h ?? 2.9, night = o.night;
      const wall = clay(o.color ?? 0xe8e4dc, { rough: 0.85 });
      put(g, RB(w, h, d, wall, { r: 0.03 }), 0, h / 2, 0);
      const tile = canvasTex(256, 256, (c, W, H) => { c.fillStyle = "#c8673d"; c.fillRect(0, 0, W, H); for (let y = 0; y < H; y += 32) { c.fillStyle = "rgba(0,0,0,.13)"; c.fillRect(0, y + 26, W, 6); for (let x = (y / 32 % 2) * 16; x < W; x += 32) { c.fillStyle = "rgba(255,255,255,.07)"; c.fillRect(x + 2, y + 2, 12, 22); } } }, { repeat: [w / 1.2, d / 2.4] });
      const roofMat = clay(0xffffff, { map: tile, rough: 0.8 });
      const rise = o.rise ?? 1.1, half = d / 2 + 0.35, slope = Math.hypot(half, rise), ang = Math.atan2(rise, half);
      let roofFront;
      for (const s of [-1, 1]) { const r = put(g, RB(w + 0.6, 0.1, slope, roofMat, { r: 0.02 }), 0, h + rise / 2, s * half / 2); r.rotation.x = s * ang; if (s === 1) roofFront = r; }
      const gable = new T.Shape(); gable.moveTo(-d / 2, 0); gable.lineTo(d / 2, 0); gable.lineTo(0, rise - 0.05); gable.closePath();
      for (const s of [-1, 1]) { const m = put(g, mesh(new T.ExtrudeGeometry(gable, { depth: 0.05, bevelEnabled: false }), wall), s * (w / 2 - 0.03), h, 0); m.rotation.y = Math.PI / 2; m.position.z = 0; }
      if (o.solar) {
        const pv = canvasTex(256, 128, (c, W, H) => { c.fillStyle = "#14254a"; c.fillRect(0, 0, W, H); c.strokeStyle = "#5c7db8"; c.lineWidth = 2; for (let x = 0; x <= W; x += W / 6) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); c.stroke(); } for (let y = 0; y <= H; y += H / 3) { c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); } });
        const pm = new T.MeshStandardMaterial({ map: pv, roughness: 0.15, metalness: 0.3, envMapIntensity: 1.3 });
        for (let i = 0; i < (o.panels ?? 3); i++) { const p = mesh(new T.BoxGeometry(1.0, 0.04, 1.6), [clay(0xc9ced6), clay(0xc9ced6), pm, clay(0xc9ced6), clay(0xc9ced6), clay(0xc9ced6)]); p.position.set(-((o.panels ?? 3) - 1) * 0.55 + i * 1.1, 0.08, 0); roofFront.add(p); }
      }
      const win = clay(night ? 0xffd59a : 0x2b3442, { rough: 0.2, emissive: night ? 0xffc06a : undefined, emissiveIntensity: 1.3 });
      const bars = clay(0x1b1b1f, { rough: 0.4 });
      for (const x of [-w * 0.3, w * 0.3]) {
        put(g, RB(1.2, 0.95, 0.04, win), x, 1.55, d / 2 + 0.01);
        put(g, RB(1.36, 0.08, 0.14, clay(0xf3f1ec)), x, 1.03, d / 2 + 0.05);
        for (let i = 0; i <= 6; i++) put(g, RB(0.02, 0.95, 0.02, bars), x - 0.6 + i * 0.2, 1.55, d / 2 + 0.05);
        put(g, RB(1.22, 0.02, 0.02, bars), x, 1.55, d / 2 + 0.05);
        nightLight(g, night, x, 1.5, d / 2 + 0.9, { intensity: 5, distance: 4.5 });
      }
      put(g, RB(0.95, 2.05, 0.06, clay(o.door ?? 0x7a4a2e, { rough: 0.6 })), 0, 1.03, d / 2 + 0.02);
      put(g, SP(0.035, 0xe0b23a, { seg: 10 }), 0.33, 1.0, d / 2 + 0.07);
      put(g, RB(0.16, 0.16, 0.05, clay(0xffffff, { emissive: night ? 0xfff1d0 : undefined, emissiveIntensity: 2 })), 0.75, 2.25, d / 2 + 0.03);
      return g;
    },
    /** Front wall (muro) with a gate of bars; gate: width of the opening at x = gateX. */
    frontWall(o = {}) {
      const g = new T.Group(), w = o.w ?? 9, h = o.h ?? 1.5, gw = o.gate ?? 2.2, gx = o.gateX ?? 0, c = clay(o.color ?? 0xdedad2, { rough: 0.9 }), bars = clay(0x1b1b1f, { rough: 0.4 });
      const L = (gx - gw / 2) - (-w / 2), R = w / 2 - (gx + gw / 2);
      put(g, RB(L, h, 0.2, c, { r: 0.015 }), -w / 2 + L / 2, h / 2, 0);
      put(g, RB(R, h, 0.2, c, { r: 0.015 }), w / 2 - R / 2, h / 2, 0);
      for (const x of [gx - gw / 2, gx + gw / 2]) put(g, RB(0.3, h + 0.15, 0.3, c, { r: 0.02 }), x, (h + 0.15) / 2, 0);
      put(g, RB(gw, 0.04, 0.04, bars), gx, 1.25, 0); put(g, RB(gw, 0.04, 0.04, bars), gx, 0.1, 0);
      for (let i = 1; i < gw / 0.1; i++) put(g, RB(0.018, 1.2, 0.018, bars, { cast: true }), gx - gw / 2 + i * 0.1, 0.68, 0);
      put(g, RB(0.28, 0.36, 0.12, clay(0xc5cad2)), w / 2 - 0.6, 1.0, 0.13);
      return g;
    },
    /** A shop front: wall, big window, door, striped awning and a sign. */
    shopFront(o = {}) {
      const g = new T.Group(), w = o.w ?? 4, h = o.h ?? 3.4, wall = clay(o.color ?? 0xf2d04b, { rough: 0.85 }), night = o.night;
      put(g, RB(w, h, 0.4, wall, { r: 0.02 }), 0, h / 2, -0.2);
      put(g, RB(w * 0.55, 1.6, 0.04, glassMat({ color: night ? 0xffd59a : 0x9fc7de, opacity: night ? 0.9 : 0.55 })), -w * 0.15, 1.3, 0.01);
      put(g, RB(w * 0.55 + 0.1, 0.08, 0.12, clay(0x3b4250)), -w * 0.15, 0.48, 0.04);
      put(g, RB(0.95, 2.1, 0.05, glassMat({ color: 0x8fb0c4, opacity: 0.7 })), w * 0.3, 1.05, 0.01);
      put(g, RB(1.05, 0.08, 0.1, clay(0x3b4250)), w * 0.3, 2.12, 0.03);
      const stripes = canvasTex(256, 64, (c, W, H) => { for (let x = 0; x < W; x += 32) { c.fillStyle = (x / 32) % 2 ? "#ffffff" : (o.awningCss ?? "#d2232a"); c.fillRect(x, 0, 32, H); } c.fillStyle = "rgba(0,0,0,.12)"; c.fillRect(0, H - 8, W, 8); }, { repeat: [w / 1.3, 1] });
      const aw = put(g, mesh(new T.BoxGeometry(w * 0.95, 0.04, 1.0), clay(0xffffff, { map: stripes, rough: 0.8 })), 0, 2.55, 0.45); aw.rotation.x = 0.35;
      put(g, props.sign(o.sign ?? "LOJA", { w: Math.min(w * 0.7, 0.4 + (o.sign ?? "LOJA").length * 0.22), h: 0.42, bg: o.signBg ?? "#16171b", fg: o.signFg ?? "#ffd83a", border: false }), 0, 3.05, 0.05);
      nightLight(g, night, 0, 1.6, 1.0, { intensity: 6, distance: 4.5 });
      return g;
    },
    gasPump(o = {}) {
      const g = new T.Group(), c = clay(o.color ?? 0xf2f2ef, { rough: 0.4 }), acc = clay(o.accent ?? 0xd2232a);
      put(g, RB(0.8, 0.18, 0.55, clay(0xc5cad2)), 0, 0.09, 0);
      put(g, RB(0.6, 1.6, 0.4, c, { r: 0.04 }), 0, 0.98, 0);
      put(g, RB(0.62, 0.3, 0.42, acc, { r: 0.04 }), 0, 1.75, 0);
      put(g, pic(0.42, 0.3, (c2, W, H) => { c2.fillStyle = "#0b0c0f"; c2.fillRect(0, 0, W, H); text(c2, "R$", W * 0.2, H * 0.3, H * 0.16, { color: "#9aa0a8" }); text(c2, o.value ?? "150,00", W * 0.6, H * 0.3, H * 0.2, { color: "#53f29a" }); text(c2, "L", W * 0.2, H * 0.72, H * 0.16, { color: "#9aa0a8" }); text(c2, o.liters ?? "23,4", W * 0.6, H * 0.72, H * 0.2, { color: "#53f29a" }); }, { px: 256 }), 0, 1.3, 0.205);
      put(g, RB(0.12, 0.22, 0.1, clay(0x1b1b1f)), 0.24, 0.85, 0.24);
      put(g, props.wire([0.24, 0.8, 0.26], [0.33, 1.0, 0.1], { sag: 0.55, r: 0.02 }));
      return g;
    },
    /** Tall price panel on a pole (fuel or any list): rows [[label, value], ...]. */
    pricePanel(o = {}) {
      const g = new T.Group(), rows = o.rows ?? [["GASOLINA", "6,29"], ["ETANOL", "4,19"], ["DIESEL", "6,09"]], h = 0.32 * rows.length + 0.5;
      put(g, CY(0.08, 0.1, 3.2, clay(0x3b4250, { rough: 0.45 }), { seg: 12 }), 0, 1.6, 0);
      put(g, RB(1.3, h, 0.16, clay(o.color ?? 0xd2232a)), 0, 3.2 + h / 2, 0);
      put(g, pic(1.2, h - 0.08, (c, W, H) => { c.fillStyle = "#16171b"; c.fillRect(0, 0, W, H); text(c, o.title ?? "POSTO", W / 2, H * 0.12, H * 0.1, { color: "#ffd83a" }); rows.forEach(([a, b], i) => { const y = H * (0.32 + i * (0.62 / rows.length)); text(c, a, W * 0.06, y, H * 0.075, { color: "#fff", align: "left" }); text(c, b, W * 0.94, y, H * 0.11, { color: "#53f29a", align: "right" }); }); }, { px: 512 }), 0, 3.2 + h / 2, 0.085);
      return g;
    },
    canopy(o = {}) {
      const g = new T.Group(), w = o.w ?? 7, d = o.d ?? 5, h = o.h ?? 4.2, c = clay(o.color ?? 0xf2f2ef, { rough: 0.5 });
      put(g, RB(w, 0.4, d, c, { r: 0.04 }), 0, h, 0);
      put(g, RB(w + 0.02, 0.18, d + 0.02, clay(o.accent ?? 0xd2232a)), 0, h + 0.05, 0);
      for (const x of [-w / 4, w / 4]) put(g, RB(0.3, h, 0.3, c), x, h / 2, 0);
      for (const x of [-w / 3, 0, w / 3]) put(g, RB(0.9, 0.02, 0.3, clay(0xffffff, { emissive: 0xffffff, emissiveIntensity: o.night ? 2 : 0.6 })), x, h - 0.21, 0);
      nightLight(g, o.night, 0, h - 0.6, 0, { intensity: 22, distance: 9, color: 0xf3f6ff });
      return g;
    },
    /** Stage spotlight: a lamp with a soft light cone. */
    spotlight(o = {}) {
      const g = new T.Group();
      put(g, CY(0.09, 0.14, 0.26, clay(0x22252b, { rough: 0.4 })), 0, 0, 0).rotation.x = Math.PI / 2;
      const cone = mesh(new T.ConeGeometry(o.r ?? 0.9, o.l ?? 4, 32, 1, true), new T.MeshBasicMaterial({ color: o.color ?? 0xfff1d0, transparent: true, opacity: o.opacity ?? 0.045, depthWrite: false, side: T.DoubleSide, toneMapped: false, blending: T.AdditiveBlending }), { cast: false, receive: false });
      cone.position.z = (o.l ?? 4) / 2; cone.rotation.x = -Math.PI / 2; g.add(cone);
      return g;
    },
    /** A sheet of paper lying flat, with lines (or draw). */
    paper(o = {}) {
      const p = pic(o.w ?? 0.21, o.h ?? 0.297, o.draw || ((c, W, H) => { c.fillStyle = "#fbfbf8"; c.fillRect(0, 0, W, H); c.fillStyle = "#2f3540"; c.fillRect(W * 0.1, H * 0.08, W * 0.5, H * 0.04); c.fillStyle = "#b8bcc4"; for (let i = 0; i < 12; i++) c.fillRect(W * 0.1, H * (0.18 + i * 0.06), W * (0.6 + ((i * 37) % 23) / 100), H * 0.014); }), { lit: true, px: 256, rough: 0.9 });
      p.rotation.x = -Math.PI / 2; p.receiveShadow = true;
      const g = new T.Group(); g.add(p); return g;
    },
    calculator(o = {}) {
      const g = new T.Group();
      put(g, RB(0.11, 0.02, 0.17, clay(o.color ?? 0x2f3540, { rough: 0.4 }), { r: 0.008 }), 0, 0.01, 0);
      const s = put(g, pic(0.09, 0.035, (c, W, H) => { c.fillStyle = "#c9dcc3"; c.fillRect(0, 0, W, H); text(c, o.value ?? "1.250,00", W * 0.95, H / 2, H * 0.6, { color: "#1b1b1f", align: "right" }); }, { px: 128 }), 0, 0.021, -0.055); s.rotation.x = -Math.PI / 2;
      for (let i = 0; i < 4; i++) for (let j = 0; j < 5; j++) put(g, RB(0.018, 0.008, 0.016, i === 3 ? 0xf29d4b : 0xd9dde3, { r: 0.003 }), -0.036 + i * 0.024, 0.022, -0.015 + j * 0.022);
      return g;
    },
    pen(o = {}) {
      const g = new T.Group();
      put(g, CY(0.006, 0.006, 0.14, clay(o.color ?? 0x2f6fb8, { rough: 0.3 }), { seg: 8 }), 0, 0.006, 0).rotation.x = Math.PI / 2;
      return g;
    },
  });

  // Screens, boards and posters: small canvas drawings shared by the props above.
  function drawChartScreen(bg, dark) {
    return (c, W, H) => {
      c.fillStyle = bg; c.fillRect(0, 0, W, H);
      const fg = dark ? "#e9eef7" : "#2f3540";
      c.fillStyle = dark ? "#2a3a5e" : "#e4e9f2"; c.fillRect(0, 0, W, H * 0.12);
      for (let i = 0; i < 3; i++) { c.fillStyle = ["#ff6b5b", "#ffd83a", "#53d28a"][i]; c.beginPath(); c.arc(W * (0.03 + i * 0.03), H * 0.06, H * 0.022, 0, TAU); c.fill(); }
      const bars = [0.35, 0.5, 0.42, 0.66, 0.58, 0.82];
      bars.forEach((v, i) => { c.fillStyle = i === bars.length - 1 ? "#53d28a" : (dark ? "#5c8ef2" : "#4f86c6"); const bw = W * 0.07, x = W * (0.08 + i * 0.1); c.fillRect(x, H * (0.9 - v * 0.7), bw, H * v * 0.7); });
      c.strokeStyle = fg; c.globalAlpha = 0.3; c.lineWidth = 2; c.beginPath(); c.moveTo(W * 0.06, H * 0.9); c.lineTo(W * 0.66, H * 0.9); c.stroke(); c.globalAlpha = 1;
      c.fillStyle = dark ? "#e9eef7" : "#c5cad2"; for (let i = 0; i < 4; i++) c.fillRect(W * 0.72, H * (0.25 + i * 0.14), W * (0.2 - i * 0.03), H * 0.05);
    };
  }
  function drawBoard(kind) {
    return (c, W, H) => {
      const ink = kind === "chalk" ? "rgba(255,255,255,.85)" : "#2f6fb8";
      c.strokeStyle = ink; c.fillStyle = ink; c.lineWidth = W * 0.006; c.lineCap = "round";
      if (kind === "cork") { const pal = ["#fff6a8", "#ffd1dc", "#c8f0ff", "#d5f5c8"]; for (let i = 0; i < 6; i++) { c.fillStyle = pal[i % 4]; c.fillRect(W * (0.06 + (i % 3) * 0.31), H * (0.1 + Math.floor(i / 3) * 0.45), W * 0.24, H * 0.34); } return; }
      text(c, kind === "chalk" ? "a² + b² = c²" : "META 2027", W * 0.3, H * 0.18, H * 0.11, { color: ink, weight: 800 });
      c.beginPath(); c.moveTo(W * 0.08, H * 0.85); c.lineTo(W * 0.08, H * 0.35); c.moveTo(W * 0.08, H * 0.85); c.lineTo(W * 0.6, H * 0.85); c.stroke();
      c.beginPath(); c.moveTo(W * 0.1, H * 0.78); c.bezierCurveTo(W * 0.25, H * 0.75, W * 0.35, H * 0.5, W * 0.55, H * 0.4); c.stroke();
      if (kind === "chalk") { c.beginPath(); c.moveTo(W * 0.68, H * 0.8); c.lineTo(W * 0.92, H * 0.8); c.lineTo(W * 0.68, H * 0.4); c.closePath(); c.stroke(); }
      else { c.fillStyle = "#e8574f"; for (let i = 0; i < 3; i++) c.fillRect(W * 0.7, H * (0.4 + i * 0.14), W * 0.22, H * 0.06); }
    };
  }
  const POSTERS = {
    chart: drawChartScreen("#ffffff"),
    body: (c, W, H) => {
      c.fillStyle = "#eef6f7"; c.fillRect(0, 0, W, H); c.fillStyle = "#f2c9b0";
      c.beginPath(); c.arc(W / 2, H * 0.14, W * 0.1, 0, TAU); c.fill();
      roundRect(c, W * 0.36, H * 0.24, W * 0.28, H * 0.34, W * 0.06); c.fill();
      for (const s of [-1, 1]) { roundRect(c, W / 2 + s * W * 0.2 - W * 0.04, H * 0.25, W * 0.08, H * 0.3, W * 0.04); c.fill(); roundRect(c, W / 2 + s * W * 0.08 - W * 0.05, H * 0.56, W * 0.1, H * 0.38, W * 0.05); c.fill(); }
      c.fillStyle = "#e8574f"; c.beginPath(); c.arc(W * 0.46, H * 0.33, W * 0.04, 0, TAU); c.fill();
      c.fillStyle = "#f29d4b"; c.fillRect(W * 0.44, H * 0.42, W * 0.14, H * 0.07);
      c.strokeStyle = "#2f3540"; c.lineWidth = 2; for (const [x, y] of [[0.46, 0.33], [0.51, 0.45]]) { c.beginPath(); c.moveTo(W * x, H * y); c.lineTo(W * 0.82, H * y); c.stroke(); c.fillStyle = "#2f3540"; c.fillRect(W * 0.83, H * y - 3, W * 0.12, 6); }
    },
    map: (c, W, H) => {
      c.fillStyle = "#9fd0ec"; c.fillRect(0, 0, W, H); c.fillStyle = "#86c47a";
      const blobs = [[0.22, 0.32, 0.14, 0.12], [0.3, 0.62, 0.08, 0.14], [0.52, 0.3, 0.08, 0.08], [0.55, 0.55, 0.09, 0.14], [0.75, 0.35, 0.16, 0.12], [0.82, 0.7, 0.07, 0.05]];
      for (const [x, y, rx, ry] of blobs) { c.beginPath(); c.ellipse(W * x, H * y, W * rx, H * ry, 0.3, 0, TAU); c.fill(); }
      c.strokeStyle = "rgba(255,255,255,.5)"; c.lineWidth = 1; for (let i = 1; i < 6; i++) { c.beginPath(); c.moveTo(0, H * i / 6); c.lineTo(W, H * i / 6); c.stroke(); c.beginPath(); c.moveTo(W * i / 6, 0); c.lineTo(W * i / 6, H); c.stroke(); }
    },
    menu: (c, W, H) => {
      c.fillStyle = "#1f2a24"; c.fillRect(0, 0, W, H); text(c, "MENU", W / 2, H * 0.1, H * 0.07, { color: "#ffd83a" });
      [["CAFÉ", "5,00"], ["CAPUCCINO", "8,50"], ["PÃO DE QUEIJO", "6,00"], ["SUCO", "9,00"], ["BOLO", "7,50"]].forEach(([a, b], i) => { const y = H * (0.25 + i * 0.14); text(c, a, W * 0.08, y, H * 0.045, { color: "#fff", align: "left", weight: 700 }); text(c, b, W * 0.92, y, H * 0.05, { color: "#ffd83a", align: "right" }); });
    },
    price: (c, W, H) => { c.fillStyle = "#ffd83a"; c.fillRect(0, 0, W, H); text(c, "OFERTA", W / 2, H * 0.3, H * 0.13, { color: "#d2232a" }); text(c, "-30%", W / 2, H * 0.6, H * 0.22, { color: "#16171b" }); },
  };
  /** A moving landscape (car or bus window): a repeating canvas strip; update(t) slides it. */
  function movingView(w, h, o = {}) {
    const tex = canvasTex(1024, 256, (c, W, H) => {
      skyDraw(o.time ?? "day", { seed: o.seed ?? 5, city: false })(c, W, H);
      const r = rng(o.seed ?? 5);
      for (let i = 0; i < 18; i++) { const x = r() * W, s = H * (0.08 + r() * 0.08); c.fillStyle = i % 2 ? "#4a9a4e" : "#5bb35b"; c.beginPath(); c.arc(x, H * 0.78 - s, s, 0, TAU); c.fill(); c.fillStyle = "#8a5a3a"; c.fillRect(x - 3, H * 0.78 - s, 6, s); }
      for (let i = 0; i < 6; i++) { const x = r() * W, bw = W * 0.04, bh = H * (0.15 + r() * 0.1); c.fillStyle = ["#f2d04b", "#e8e4dc", "#9fc7de", "#e8817a"][i % 4]; c.fillRect(x, H * 0.8 - bh, bw, bh); c.fillStyle = "#c8673d"; c.beginPath(); c.moveTo(x - 4, H * 0.8 - bh); c.lineTo(x + bw / 2, H * 0.8 - bh - 14); c.lineTo(x + bw + 4, H * 0.8 - bh); c.fill(); }
      c.fillStyle = "#6b6f78"; c.fillRect(0, H * 0.86, W, H * 0.14);
    });
    tex.wrapS = T.RepeatWrapping; tex.repeat.set(o.repeat ?? 0.5, 1);
    const m = mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ map: tex, toneMapped: false }), { cast: false, receive: false });
    m.userData.update = (t) => { tex.offset.x = (t * (o.speed ?? 0.08) * (o.dir ?? 1)) % 1; };
    return m;
  }

  /** Interior shell with options: wall colour, floor, a second side wall (right). */
  function room(o) {
    const g = shell(o);
    if (o.right) { const side = mesh(new T.BoxGeometry(0.2, 4.4, 7), clay(o.wall, { rough: 0.85 })); side.position.set(3.6, 2.2, 1.2); g.add(side); }
    return g;
  }
  const isNight = (o) => o.time === "night";
  const lit = (o, base) => Object.assign(base, { mood: base.mood ?? (isNight(o) ? (base.exterior ? "night" : "indoorNight") : (base.exterior ? (o.time === "dusk" ? "dusk" : "day") : "indoor")) });
  const updates = (...fs) => (t) => { for (const f of fs) if (f) f(t); };
  /** Exterior ground: street (asphalt with a dashed line), curb and sidewalk; returns the group. */
  function street(o = {}) {
    const g = new T.Group(), L = o.l ?? 40;
    const asphalt = speckle("#55585e", ["#4a4d53", "#62656b", "#6d7076", "#3f4247"], { repeat: [L / 3, 3], n: 2600, size: 1.6, seed: 4 });
    put(g, ground(L, 7, asphalt), 0, 0, o.z ?? 3.5);
    for (let x = -L / 2; x < L / 2; x += 3) { const m = put(g, mesh(new T.PlaneGeometry(1.5, 0.12), clay(0xf3f1ec, { rough: 0.8 }), { cast: false }), x, 0.006, (o.z ?? 3.5)); m.rotation.x = -Math.PI / 2; }
    const conc = speckle("#d7d3ca", ["#ccc8bf", "#e2ded6", "#c4c0b6"], { repeat: [L / 2, 1], n: 900, seed: 9 });
    put(g, RB(L, 0.14, 2.4, clay(0xffffff, { map: conc, rough: 0.9 }), { r: 0.01 }), 0, 0.07, (o.z ?? 3.5) - 4.7);
    put(g, ground(L, 30, speckle("#7fbf6c", ["#74b461", "#8ac977", "#6aa85a"], { repeat: [L / 4, 4], n: 1800, seed: 12 })), 0, -0.01, (o.z ?? 3.5) - 20.9);
    // The near side: a second sidewalk and ground, so a camera across the street sees no edge.
    put(g, RB(L, 0.14, 2.4, clay(0xffffff, { map: conc, rough: 0.9 }), { r: 0.01 }), 0, 0.07, (o.z ?? 3.5) + 4.7);
    put(g, ground(L, 30, speckle("#7fbf6c", ["#74b461", "#8ac977", "#6aa85a"], { repeat: [L / 4, 4], n: 1800, seed: 13 })), 0, -0.01, (o.z ?? 3.5) + 20.9);
    return g;
  }

  Object.assign(sets, {
    /** Kitchen: worktop with a sink, stove, fridge, upper cabinets, table with two chairs. */
    kitchen(o = {}) {
      const g = room({ wall: o.wall ?? 0xf3efe6, skirting: 0xd9d4c8, floorA: "#e9e4da", floorB: "#d9d2c4", tile: 0.5 });
      const night = isNight(o);
      const tiles = pic(3.2, 0.62, (c, W, H) => { c.fillStyle = "#ffffff"; c.fillRect(0, 0, W, H); c.strokeStyle = "#c9dbe4"; c.lineWidth = 3; for (let x = 0; x < W; x += W / 26) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); c.stroke(); } for (let y = 0; y < H; y += H / 5) { c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); } }, { lit: true, px: 1024, rough: 0.3 });
      put(g, tiles, 0.1, 1.17, -1.79);
      put(g, props.cabinets({ w: 2.2, sink: 0.3, color: o.cabinets ?? 0x7fb3a6, door: o.doors ?? 0x8fc2b5 }), -0.1, 0, -1.48);
      put(g, props.stove(), 1.3, 0, -1.48);
      put(g, props.fridge(), -1.65, 0, -1.45);
      put(g, props.upperCabinets({ w: 2.2 }), -0.1, 1.95, -1.6);
      const win = props.window({ w: 0.9, h: 0.7 }); win.position.set(1.3, 1.75, -1.79); g.add(win);
      put(g, props.table({ w: 1.0, d: 0.7, h: 0.58, color: 0xd9b48a }), 0.2, 0, 0.55);
      put(g, props.chair({ color: 0xe8574f }), -0.35, 0, 0.55, Math.PI / 2);
      put(g, props.chair({ color: 0xe8574f }), 0.75, 0, 0.55, -Math.PI / 2);
      put(g, props.mug({ color: 0xf2d04b }), 0.05, 0.61, 0.5);
      put(g, props.plant(), -0.85, 0.86, -1.5).scale.setScalar(0.7);
      put(g, props.pendant({ on: night, color: 0xf2d04b }), 0.2, 2.9, 0.55);
      return lit(o, { group: g, bg: o.background ?? 0xf3efe6, size: 4, view: 0, span: deg(55),
        anchors: {
          center: { pos: [0.1, 0, -0.75], yaw: 0, look: [0.1, 1.0, -1.0] }, counter: { pos: [-0.1, 0, -0.95], yaw: Math.PI, look: [-0.1, 1.1, -1.4] },
          stove: { pos: [1.3, 0, -0.95], yaw: Math.PI }, fridge: { pos: [-1.65, 0, -0.85], yaw: deg(160) },
          table: { pos: [0.2, 0, 0.55], yaw: 0, look: [0.2, 0.9, 0.55] }, seatLeft: { pos: [-0.35, 0, 0.55], yaw: deg(90), sit: true }, seatRight: { pos: [0.75, 0, 0.55], yaw: deg(-90), sit: true },
          front: { pos: [0.2, 0, 1.3], yaw: 0 },
        } });
    },
    /** Bedroom: double bed, nightstands with lamps, wardrobe, window, rug. */
    bedroom(o = {}) {
      const g = room({ wall: o.wall ?? 0xdfe7f1, skirting: 0xb9c6d6, floorA: "#d9b48a", floorB: "#cfa77b", tile: 0.6 });
      const night = isNight(o);
      put(g, props.bed({ blanket: o.blanket ?? 0x6fa8dc }), 0, 0, -0.75);
      for (const s of [-1, 1]) { put(g, props.nightstand(), s * 1.08, 0, -1.55); put(g, props.lamp({ on: night, h: 0.25 }), s * 1.08, 0.45, -1.55); }
      put(g, props.wardrobe(), -2.4, 0, -1.5);
      const win = props.window({ w: 1.1, h: 1.0 }); win.position.set(2.2, 1.7, -1.79); g.add(win);
      if (night) { win.children[win.children.length - 1].material = new T.MeshBasicMaterial({ map: canvasTex(512, 465, skyDraw("night")), toneMapped: false }); }
      put(g, props.frame({ w: 0.9, h: 0.5 }), 0, 1.6, -1.78);
      const rug = put(g, mesh(new T.CircleGeometry(0.9, 40), clay(o.rug ?? 0xf2d04b, { rough: 0.95 }), { cast: false }), 0.9, 0.005, 0.8); rug.rotation.x = -Math.PI / 2; rug.scale.x = 1.4;
      g.userData.clock = put(g, props.clock({ r: 0.16 }), 2.2, 2.6, -1.77);
      return lit(o, { group: g, bg: o.background ?? 0xdfe7f1, size: 4, view: 0, span: deg(60), update: (t) => g.userData.clock.userData.update(t),
        anchors: {
          center: { pos: [0.9, 0, 0.6], yaw: 0, look: [0.4, 0.9, -0.3] }, bed: { pos: [0, 0.46, -0.6], yaw: 0, look: [0, 0.8, -0.8] }, bedSide: { pos: [-0.95, 0, -0.2], yaw: deg(45) },
          wardrobe: { pos: [-2.4, 0, -0.8], yaw: 0 }, window: { pos: [2.2, 0, -1.1], yaw: 0, look: [2.2, 1.5, -1.7] }, front: { pos: [0.9, 0, 1.2], yaw: 0 },
        } });
    },
    /** Bathroom: sink with mirror, toilet, shower, towel, tiled walls. */
    bathroom(o = {}) {
      const g = room({ wall: o.wall ?? 0xe8f3f4, skirting: 0xc5dfe2, floorA: "#dfe9ec", floorB: "#cfdde1", tile: 0.4 });
      const tiles = pic(6, 1.3, (c, W, H) => { c.fillStyle = "#cfe9ec"; c.fillRect(0, 0, W, H); c.strokeStyle = "#f7fbfb"; c.lineWidth = 3; for (let x = 0; x < W; x += W / 40) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); c.stroke(); } for (let y = 0; y < H; y += H / 8) { c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); } }, { lit: true, px: 1024, rough: 0.3 });
      put(g, tiles, 0, 0.65, -1.79);
      put(g, props.cabinets({ w: 1.0, h: 0.8, d: 0.48, sink: 0, color: o.vanity ?? 0xf2efe8, door: 0xe6e2d8 }), -0.6, 0, -1.55);
      put(g, props.mirror({ w: 0.8, h: 0.85 }), -0.6, 1.6, -1.78);
      put(g, props.toilet(), 0.55, 0, -1.55);
      put(g, props.shower(), 1.7, 0, -1.3);
      put(g, props.towel({ color: o.towel ?? 0xf29d4b }), -1.6, 1.4, -1.78);
      put(g, props.plant(), -1.6, 0, -1.4).scale.setScalar(0.7);
      return lit(o, { group: g, bg: o.background ?? 0xe8f3f4, size: 4, view: 0, span: deg(50),
        anchors: {
          center: { pos: [0, 0, -0.3], yaw: 0, look: [0, 1.0, -0.8] }, sink: { pos: [-0.6, 0, -0.95], yaw: Math.PI, look: [-0.6, 1.3, -1.5] },
          toilet: { pos: [0.55, 0, -0.9], yaw: 0 }, shower: { pos: [1.7, 0, -1.2], yaw: 0 }, front: { pos: [0, 0, 0.6], yaw: 0 },
        } });
    },
    /** Home office: desk with laptop and monitor, office chair, bookcase, lamp, window. */
    homeOffice(o = {}) {
      const g = room({ wall: o.wall ?? 0xeee6d8, skirting: 0xcfc2aa, floorA: "#c99a6b", floorB: "#bd8f60", tile: 0.6 });
      const night = isNight(o);
      put(g, props.desk({ w: 1.5, d: 0.68, color: o.desk ?? 0xf2efe8, drawers: true }), 0, 0, -1.3);
      put(g, props.monitor({ w: 0.62 }), -0.15, 0.6, -1.45);
      put(g, props.laptop(), 0.45, 0.6, -1.25).rotation.y = -0.3;
      put(g, props.mug({ color: 0x4f86c6 }), -0.6, 0.6, -1.15);
      put(g, props.books({ n: 3 }), 0.55, 0.6, -1.5);
      put(g, props.lamp({ on: night, h: 0.3 }), -0.62, 0.6, -1.48);
      put(g, props.officeChair(), 0, 0, -0.55, Math.PI);
      put(g, props.bookcase(), -2.0, 0, -1.6);
      const win = props.window({ w: 1.2, h: 1.0 }); win.position.set(1.7, 1.75, -1.79); g.add(win);
      put(g, props.board({ kind: "cork", w: 0.9, h: 0.6 }), 0, 1.75, -1.78);
      put(g, props.plant(), 1.6, 0, -1.4);
      return lit(o, { group: g, bg: o.background ?? 0xeee6d8, size: 4, view: 0, span: deg(55),
        anchors: {
          center: { pos: [0.6, 0, 0.1], yaw: 0, look: [0.2, 1.0, -0.6] }, desk: { pos: [0, 0, -0.65], yaw: Math.PI, sit: true, look: [0, 0.9, -1.2] },
          bookcase: { pos: [-2.0, 0, -0.9], yaw: 0 }, window: { pos: [1.7, 0, -1.1], yaw: 0, look: [1.7, 1.6, -1.7] }, front: { pos: [0.3, 0, 0.9], yaw: 0 },
        } });
    },
    /** House front on a street: house (solar panels optional), wall with gate, sidewalk, poles and wires, trees. */
    houseFront(o = {}) {
      const g = new T.Group(), night = isNight(o);
      g.add(skyDome(o.time ?? "day"));
      put(g, street({ z: 4.4 }), 0, 0, 0);
      put(g, ground(14, 6, speckle("#cfcac0", ["#c4bfb4", "#d9d4ca"], { repeat: [6, 3], n: 700, seed: 2 })), 0, 0.005, -3.4);
      put(g, props.house({ solar: o.solar ?? true, color: o.color, night }), 0, 0, -6.2);
      put(g, props.frontWall({ gateX: 0.4 }), 0, 0, -1.6);
      for (const x of [-2.2, 2.6]) put(g, props.bush(), x, 0, -1.95);
      const poles = [-5.5, 5.5].map((x) => put(g, props.utilityPole(), x, 0.14, 0.5));
      for (const [x, y] of poles[0].userData.tops) g.add(props.wire([-5.5 + x, y + 0.14, 0.5], [5.5 + x, y + 0.14, 0.5], { sag: 0.55 }));
      for (const [x, y] of poles[0].userData.tops) { g.add(props.wire([-25 + x, y + 0.14, 0.5], [-5.5 + x, y + 0.14, 0.5], { sag: 1.2 })); g.add(props.wire([5.5 + x, y + 0.14, 0.5], [25 + x, y + 0.14, 0.5], { sag: 1.2 })); }
      g.add(props.wire([5.5, 5.4, 0.5], [3.2, 2.6, -3.2], { sag: 0.3, r: 0.01 }));
      put(g, props.tree({ seed: 3, size: 1.3 }), -4.3, 0, -3.5); put(g, props.tree({ seed: 9, size: 1.1 }), 5.2, 0, -4.5);
      put(g, props.tree({ seed: 5, size: 1.2 }), -8, 0, -6); put(g, props.house({ w: 6, color: 0xf2e3c6, night }), 9.5, 0, -6.5).rotation.y = 0;
      put(g, props.house({ w: 6, color: 0xdfe7f1, night }), -10, 0, -6.5);
      put(g, props.lampPost({ on: night }), -3.2, 0.14, 0.6).rotation.y = -Math.PI / 2;
      put(g, props.car({ color: o.car ?? 0x4f86c6, lights: night }), -6.5, 0, 5.2).rotation.y = Math.PI / 2;
      return lit(o, { group: g, bg: MOODS[night ? "night" : o.time === "dusk" ? "dusk" : "day"].bg, size: 9, view: 0, span: deg(70), exterior: true,
        anchors: {
          center: { pos: [0.4, 0.14, 0.0], yaw: 0, look: [0.3, 2.2, -3.0] }, gate: { pos: [0.4, 0.14, -1.0], yaw: 0, look: [0.4, 1.3, -1.6] },
          sidewalk: { pos: [-1.5, 0.14, 0.2], yaw: deg(20) }, street: { pos: [1.5, 0, 5.0], yaw: 0, look: [0.4, 2.2, -3] },
          roof: { pos: [0, 4.4, -4.5], yaw: 0, look: [0, 3.8, -5.0] }, pole: { pos: [5.5, 0.14, 1.2], yaw: 0, look: [5.5, 3.5, 0.5] },
        } });
    },
    /** Office: cubicles with partitions, desks and screens, glass wall, water cooler, whiteboard. */
    office(o = {}) {
      const g = room({ wall: o.wall ?? 0xeef0f3, skirting: 0xc5cad2, floorA: "#c9ced6", floorB: "#bfc5ce", tile: 0.8 });
      for (const [x, z] of [[-1.1, -0.9], [0.9, -0.9]]) {
        put(g, props.desk({ w: 1.3, d: 0.66, color: 0xf2efe8 }), x, 0, z);
        put(g, props.partition({ w: 1.4, color: o.partition ?? 0x9fb2c8 }), x, 0, z - 0.4);
        put(g, props.monitor({ w: 0.5 }), x, 0.6, z - 0.12);
        put(g, props.officeChair({ color: 0x2c3340 }), x, 0, z + 0.62, Math.PI);
        put(g, props.mug({ color: x < 0 ? 0xe8574f : 0x58b98f }), x + 0.42, 0.6, z + 0.05);
      }
      put(g, props.partition({ w: 0.66, color: o.partition ?? 0x9fb2c8 }), -0.1, 0, -0.9).rotation.y = Math.PI / 2;
      put(g, props.board({ kind: "white" }), -0.1, 1.9, -1.78);
      put(g, props.waterCooler(), 2.6, 0, -1.4);
      put(g, props.plant(), -2.6, 0, -1.4);
      put(g, props.clock({ r: 0.18 }), 1.7, 2.7, -1.77);
      return lit(o, { group: g, bg: o.background ?? 0xeef0f3, size: 4.5, view: 0, span: deg(55),
        anchors: {
          center: { pos: [-0.1, 0, 0.6], yaw: 0, look: [-0.1, 1.1, -0.9] }, deskLeft: { pos: [-1.1, 0, -0.28], yaw: Math.PI, sit: true }, deskRight: { pos: [0.9, 0, -0.28], yaw: Math.PI, sit: true },
          board: { pos: [-0.1, 0, -1.2], yaw: 0, look: [-0.1, 1.8, -1.7] }, cooler: { pos: [2.1, 0, -1.0], yaw: deg(-30) }, front: { pos: [0, 0, 1.4], yaw: 0 },
        } });
    },
    /** Meeting room: long table, chairs, TV with a chart on the wall. */
    meeting(o = {}) {
      const g = room({ wall: o.wall ?? 0xe9ecef, skirting: 0xc5cad2, floorA: "#9aa3ad", floorB: "#939ca6", tile: 0.7 });
      put(g, props.tv({ w: 1.6, draw: o.screen }), 0, 1.75, -1.76);
      const tb = put(g, props.desk({ w: 0.95, d: 2.6, h: 0.58, color: o.table ?? 0xd9b48a, legs: 0x3b4250 }), 0, 0, -0.1);
      for (let i = 0; i < 3; i++) for (const s of [-1, 1]) put(g, props.officeChair({ color: 0x2c3340 }), s * 0.72, 0, -0.95 + i * 0.85, s * Math.PI / 2 * -1);
      for (let i = 0; i < 3; i++) { put(g, props.paper(), -0.25, 0.605, -0.9 + i * 0.85).rotation.y = 0.3; put(g, props.laptop(), 0.25, 0.6, -0.9 + i * 0.85).rotation.y = -Math.PI / 2; }
      put(g, props.plant(), 2.2, 0, -1.4); put(g, props.plant(), -2.2, 0, -1.4);
      put(g, props.glassWall({ w: 7, panes: 6 }), 3.0, 0, 1).rotation.y = Math.PI / 2;
      void tb;
      return lit(o, { group: g, bg: o.background ?? 0xe9ecef, size: 4.5, view: 0, span: deg(50),
        anchors: {
          center: { pos: [0, 0, 1.6], yaw: 0, look: [0, 1.1, -0.6] }, tv: { pos: [0.95, 0, -1.4], yaw: deg(-20), look: [0, 1.75, -1.7] },
          seatLeft: { pos: [-0.72, 0, 0.75], yaw: deg(90), sit: true }, seatRight: { pos: [0.72, 0, 0.75], yaw: deg(-90), sit: true },
          head: { pos: [0, 0, 1.45], yaw: Math.PI, sit: true }, front: { pos: [0, 0, 2.2], yaw: 0 },
        } });
    },
    /** Bank: teller windows, ATMs, queue posts, "now serving" display. */
    bank(o = {}) {
      const g = room({ wall: o.wall ?? 0xeef1f5, skirting: 0x9fb2c8, floorA: "#e4e6ea", floorB: "#d6d9df", tile: 1.0 });
      for (const x of [-0.75, 0.75]) put(g, props.tellerWindow({ color: o.color ?? 0x2f6fb8 }), x, 0, -1.3);
      put(g, props.ticketDisplay({ number: o.number ?? "042" }), 0, 2.45, -1.76);
      put(g, props.sign(o.sign ?? "BANCO", { w: 1.4, h: 0.34, bg: "#2f6fb8" }), 0, 3.05, -1.76);
      put(g, props.atm(), -2.3, 0, -1.4); put(g, props.atm(), -3.0, 0, -0.6).rotation.y = Math.PI / 2;
      put(g, props.queuePosts({ n: 4, gap: 0.8 }), -0.3, 0, 0.3);
      put(g, props.plant(), 2.6, 0, -1.4);
      put(g, props.poster({ draw: "chart", w: 0.6, h: 0.8 }), 2.2, 1.6, -1.78);
      return lit(o, { group: g, bg: o.background ?? 0xeef1f5, size: 4.5, view: 0, span: deg(55),
        anchors: {
          center: { pos: [0.5, 0, 0.9], yaw: 0, look: [0, 1.2, -1.0] }, teller: { pos: [-0.75, 0, -0.65], yaw: Math.PI }, behindTeller: { pos: [-0.75, 0, -1.95], yaw: 0 },
          atm: { pos: [-2.3, 0, -0.85], yaw: Math.PI, look: [-2.3, 1.2, -1.3] }, queue: { pos: [0.6, 0, 0.75], yaw: deg(180) }, front: { pos: [0.2, 0, 1.5], yaw: 0 },
        } });
    },
    /** Clinic: doctor's desk, patient chair, exam bed, anatomy poster. */
    clinic(o = {}) {
      const g = room({ wall: o.wall ?? 0xe7f4f1, skirting: 0x9fcfc4, floorA: "#eef1f0", floorB: "#e2e7e5", tile: 0.6 });
      put(g, props.desk({ w: 1.2, d: 0.62, color: 0xf7f7f4 }), -0.6, 0, -0.6);
      put(g, props.monitor({ w: 0.45 }), -0.85, 0.6, -0.75).rotation.y = 0.35;
      put(g, props.officeChair({ color: 0x2c3340 }), -0.6, 0, -1.2);
      put(g, props.chair({ color: 0x58b98f }), -0.45, 0, 0.05, Math.PI);
      put(g, props.paper(), -0.4, 0.605, -0.5);
      put(g, props.examBed({ color: o.bed ?? 0x58b98f }), 1.5, 0, -1.3);
      put(g, props.poster({ draw: "body", w: 0.6, h: 0.9 }), 0.6, 1.75, -1.78);
      put(g, props.poster({ draw: "chart", w: 0.5, h: 0.4 }), -1.0, 1.85, -1.78);
      put(g, props.plant(), -2.0, 0, -1.4);
      put(g, props.sign(o.sign ?? "CONSULTÓRIO", { w: 1.5, h: 0.3, bg: "#25a88f" }), -0.4, 2.7, -1.76);
      return lit(o, { group: g, bg: o.background ?? 0xe7f4f1, size: 4, view: 0, span: deg(55),
        anchors: {
          center: { pos: [0.3, 0, 0.6], yaw: 0, look: [0, 1.0, -0.7] }, doctor: { pos: [-0.6, 0, -1.2], yaw: 0, sit: true }, patient: { pos: [-0.45, 0, 0.05], yaw: Math.PI, sit: true },
          bed: { pos: [1.5, 0.6, -1.3], yaw: 0 }, bedSide: { pos: [0.6, 0, -0.7], yaw: deg(60) }, poster: { pos: [0.6, 0, -1.2], yaw: 0, look: [0.6, 1.7, -1.7] }, front: { pos: [0.3, 0, 1.3], yaw: 0 },
        } });
    },
    /** Classroom: chalkboard, teacher's desk, rows of school desks, map. */
    classroom(o = {}) {
      const g = room({ wall: o.wall ?? 0xf6ecd5, skirting: 0xd9c6a0, floorA: "#d9b48a", floorB: "#cfa77b", tile: 0.6 });
      put(g, props.board({ kind: "chalk", w: 2.4, h: 1.1 }), 0, 1.75, -1.78);
      put(g, props.desk({ w: 1.1, d: 0.55, color: 0xc98a5a }), -1.4, 0, -1.0);
      put(g, props.books({ n: 2 }), -1.6, 0.6, -1.0); put(g, props.mug({ color: 0xe8574f }), -1.1, 0.6, -0.95);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) put(g, props.schoolDesk({ chair: [0x4f86c6, 0xe8574f, 0x58b98f][(r + c) % 3] }), -0.9 + c * 1.1, 0, 0.3 + r * 0.95, Math.PI);
      put(g, props.poster({ draw: "map", w: 0.9, h: 0.6 }), 2.1, 1.8, -1.78);
      put(g, props.clock({ r: 0.16 }), -2.0, 2.8, -1.77);
      return lit(o, { group: g, bg: o.background ?? 0xf6ecd5, size: 4.5, view: 0, span: deg(55),
        anchors: {
          center: { pos: [0.5, 0, -0.75], yaw: 0, look: [0.3, 1.3, -1.4] }, teacher: { pos: [0.6, 0, -1.2], yaw: 0, look: [0.4, 1.3, -1.6] }, board: { pos: [0, 0, -1.3], yaw: 0, look: [0, 1.7, -1.7] },
          student: { pos: [0.2, 0, 0.62], yaw: Math.PI, sit: true }, students: { pos: [0.2, 0, 1.3], yaw: Math.PI, look: [0.2, 0.7, 1.2] }, front: { pos: [0.2, 0, 2.8], yaw: 0 },
        } });
    },
    /** Supermarket: an aisle of gondolas, a cart, a big price tag; checkout at the side. */
    supermarket(o = {}) {
      const g = new T.Group();
      g.add(props.floor({ size: 30, a: "#f1f1ee", b: "#e6e6e2", tile: 0.9 }));
      const back = put(g, mesh(new T.BoxGeometry(14, 4.4, 0.2), clay(o.wall ?? 0xf3f1ec, { rough: 0.85 })), 0, 2.2, -7.5);
      void back;
      for (const x of [-1.25, 1.25]) for (const z of [-1.0, -4.0]) put(g, props.gondola({ w: 2.8, seed: Math.round(x * 10 + z) }), x, 0, z, Math.PI / 2);
      put(g, props.cart({ full: true }), 0.1, 0, 0.6, deg(-20));
      put(g, props.priceTag({ text: o.price ?? "R$ 4,99", old: o.oldPrice ?? "R$ 6,49" }), 0.78, 1.25, 0.4, -Math.PI / 2 + 0.25);
      put(g, props.checkout({ total: o.total }), 3.4, 0, 1.2);
      put(g, props.sign(o.sign ?? "MERCADO", { w: 1.7, h: 0.38, bg: "#d2232a" }), 0, 3.2, -7.38);
      for (let i = 0; i < 4; i++) put(g, RB(0.25, 0.05, 2.6, clay(0xffffff, { emissive: 0xffffff, emissiveIntensity: 0.6 })), 0, 3.6, -1 - i * 2.4).castShadow = false;
      const ck = g.children.find((c) => c.userData.update);
      return lit(o, { group: g, bg: o.background ?? 0xf3f1ec, size: 6, view: 0, span: deg(40), update: (t) => ck && ck.userData.update(t),
        anchors: {
          center: { pos: [0, 0, 0.9], yaw: 0, look: [0, 1.1, -1.5] }, aisle: { pos: [0, 0, -1.2], yaw: 0, look: [0, 1.1, -2.5] }, cart: { pos: [-0.2, 0, 1.25], yaw: deg(160) },
          shelfLeft: { pos: [-0.55, 0, -0.6], yaw: deg(-90) }, shelfRight: { pos: [0.55, 0, -0.6], yaw: deg(90) }, checkout: { pos: [2.85, 0, 1.2], yaw: deg(90), look: [3.4, 1.0, 1.2] }, front: { pos: [0, 0, 2.0], yaw: 0 },
        } });
    },
    /** Shop: counter with a card machine, display case, shelves, shop sign. */
    shop(o = {}) {
      const g = room({ wall: o.wall ?? 0xf7e9de, skirting: 0xe0bfa6, floorA: "#e9dccf", floorB: "#dccdbd", tile: 0.7 });
      const ct = put(g, props.counter({ w: 1.6, h: 0.9, d: 0.62, color: o.color ?? 0xe8817a, panel: 0xf0a49e }), 0, 0, -0.5);
      put(g, props.cardMachine(), 0.4, ct.userData.top, -0.45, 0.4);
      put(g, props.bag({ color: 0xd9b48a }), -0.5, ct.userData.top, -0.5);
      put(g, props.monitor({ w: 0.36 }), -0.05, ct.userData.top, -0.65);
      put(g, props.displayCase(), -2.1, 0, -0.6, Math.PI / 2 * 0);
      put(g, props.shelf({ w: 2.0, h: 2.0, rows: 4, cols: 6, seed: 17, palette: [0xe8817a, 0xf2d04b, 0xffffff, 0x9b6fd6, 0x58b98f] }), 0.6, 0, -1.6);
      put(g, props.sign(o.sign ?? "LOJA", { w: 1.2, h: 0.34, bg: "#16171b", fg: "#ffd83a" }), -1.2, 2.6, -1.76);
      put(g, props.poster({ draw: "price", w: 0.6, h: 0.6 }), -1.6, 1.55, -1.78);
      put(g, props.plant(), 2.5, 0, -1.3);
      return lit(o, { group: g, bg: o.background ?? 0xf7e9de, size: 4.5, view: 0, span: deg(55),
        anchors: {
          center: { pos: [0, 0, 0.5], yaw: 0, look: [0, 1.0, -0.6] }, counter: { pos: [0, 0, 0.15], yaw: Math.PI, look: [0, 1.0, -0.4] }, behindCounter: { pos: [0, 0, -1.15], yaw: 0 },
          display: { pos: [-1.5, 0, -0.1], yaw: deg(-120) }, counterTop: { pos: [0, 0.95, -0.4], yaw: 0 }, front: { pos: [0, 0, 1.3], yaw: 0 },
        } });
    },
    /** Café: small round tables for two, a bar with a coffee machine and stools, a menu board. */
    cafe(o = {}) {
      const g = room({ wall: o.wall ?? 0xf1e3cf, skirting: 0xb07a4f, floorA: "#a8714a", floorB: "#9b6741", tile: 0.5 });
      const night = isNight(o);
      const bar = put(g, props.counter({ w: 2.4, h: 0.86, d: 0.55, color: o.bar ?? 0x6b4a32, panel: 0x7e5a3e }), 0.6, 0, -1.25);
      put(g, props.coffeeMachine(), 0.2, bar.userData.top, -1.3);
      for (let i = 0; i < 3; i++) put(g, props.mug({ color: [0xffffff, 0xf2d04b, 0xe8574f][i] }), 1.0 + i * 0.15, bar.userData.top, -1.15);
      for (let i = 0; i < 3; i++) put(g, props.stool({ seat: 0x2f3540 }), -0.2 + i * 0.75, 0, -0.75);
      put(g, props.poster({ draw: "menu", w: 1.1, h: 0.75 }), 0.6, 2.0, -1.78);
      put(g, props.cafeTable(), -1.3, 0, 0.5);
      put(g, props.chair({ color: 0x2f3540 }), -1.8, 0, 0.5, Math.PI / 2); put(g, props.chair({ color: 0x2f3540 }), -0.8, 0, 0.5, -Math.PI / 2);
      put(g, props.mug({ color: 0xffffff }), -1.4, 0.6, 0.45); put(g, props.mug({ color: 0xffffff }), -1.15, 0.6, 0.55);
      put(g, props.cafeTable(), 1.6, 0, 0.9);
      for (const [x, z] of [[-1.3, 0.5], [0.6, -1.1], [1.6, 0.9]]) put(g, props.pendant({ on: night }), x, 3.0, z);
      put(g, props.plant(), -2.6, 0, -1.4);
      return lit(o, { group: g, bg: o.background ?? 0xf1e3cf, size: 4.5, view: 0, span: deg(55),
        anchors: {
          center: { pos: [-1.3, 0, 1.0], yaw: 0, look: [-1.0, 1.0, 0.2] }, table: { pos: [-1.3, 0, 0.5], yaw: 0, look: [-1.3, 0.85, 0.5] },
          seatLeft: { pos: [-1.8, 0, 0.5], yaw: deg(90), sit: true }, seatRight: { pos: [-0.8, 0, 0.5], yaw: deg(-90), sit: true },
          bar: { pos: [0.6, 0, -0.7], yaw: Math.PI, look: [0.6, 1.1, -1.2] }, barista: { pos: [0.6, 0, -1.75], yaw: 0 }, front: { pos: [0, 0, 1.7], yaw: 0 },
        } });
    },
    /** Gas station: canopy, two pumps, a car, the price panel. */
    gasStation(o = {}) {
      const g = new T.Group(), night = isNight(o);
      g.add(skyDome(o.time ?? "day"));
      put(g, ground(40, 40, speckle("#9a9ca0", ["#8f9195", "#a6a8ac", "#85878b"], { repeat: [14, 14], n: 2000, seed: 6 })), 0, 0, 0);
      put(g, props.canopy({ night }), 0, 0, -1.2);
      for (const x of [-1.6, 1.6]) put(g, props.gasPump({ value: o.value, liters: o.liters }), x, 0, -1.2);
      put(g, props.car({ color: o.car ?? 0xe8574f, lights: night }), 0, 0, -1.2);
      put(g, props.pricePanel({ rows: o.prices }), 4.6, 0, -2.5).rotation.y = -0.3;
      put(g, props.shopFront({ sign: "CONVENIÊNCIA", color: 0xf2f2ef, signBg: "#d2232a", signFg: "#ffffff", night }), 0, 0, -6.5).scale.setScalar(1.1);
      for (const x of [-6, 7]) put(g, props.tree({ seed: x + 20, size: 1.3 }), x, 0, -6);
      put(g, props.lampPost({ on: night }), -5, 0, 1.5);
      return lit(o, { group: g, bg: MOODS[night ? "night" : o.time === "dusk" ? "dusk" : "day"].bg, size: 8, view: 0, span: deg(60), exterior: true,
        anchors: {
          center: { pos: [1.6, 0, 1.0], yaw: 0, look: [0.5, 1.8, -1.2] }, pump: { pos: [1.05, 0, -0.3], yaw: deg(-90), look: [1.3, 1.2, -1.0] }, car: { pos: [-1.0, 0, 1.5], yaw: deg(30) },
          panel: { pos: [3.8, 0, -1.6], yaw: deg(-20), look: [4.6, 4.0, -2.5] }, front: { pos: [0.5, 0, 3.0], yaw: 0 },
        } });
    },
    /** Shopping street: shop fronts with awnings, sidewalk, crosswalk, traffic light, bus stop. */
    shopStreet(o = {}) {
      const g = new T.Group(), night = isNight(o);
      g.add(skyDome(o.time ?? "day"));
      put(g, street({ z: 4.4 }), 0, 0, 0);
      const shops = o.shops ?? [["PADARIA", 0xf2d04b, "#d2232a"], ["FARMÁCIA", 0xdfe7f1, "#25a88f"], ["MODA", 0xe8817a, "#16171b"], ["CAFÉ", 0xc98a5a, "#2f6fb8"]];
      shops.forEach(([name, color, aw], i) => put(g, props.shopFront({ sign: name, color, awningCss: aw, night, w: 4 }), -6 + i * 4.05, 0.14, -1.5));
      for (let i = 0; i < 6; i++) { const m = put(g, mesh(new T.PlaneGeometry(0.45, 3.2), clay(0xf3f1ec, { rough: 0.8 }), { cast: false }), 3.2 + i * 0.75, 0.008, 4.4); m.rotation.x = -Math.PI / 2; }
      put(g, props.trafficLight({ light: o.light ?? "red" }), 2.4, 0.14, 0.6);
      put(g, props.busStop(), -3.5, 0.14, -0.2);
      put(g, props.tree({ seed: 7, size: 1.1 }), 0.5, 0.14, 0.6);
      put(g, props.lampPost({ on: night }), 5.5, 0.14, 0.7).rotation.y = -Math.PI / 2;
      put(g, props.car({ color: o.car ?? 0xf2d04b, lights: night }), -1.5, 0, 5.2, Math.PI / 2);
      return lit(o, { group: g, bg: MOODS[night ? "night" : o.time === "dusk" ? "dusk" : "day"].bg, size: 9, view: 0, span: deg(60), exterior: true,
        anchors: {
          center: { pos: [0, 0.14, 0.1], yaw: 0, look: [0, 1.8, -1.5] }, shop: { pos: [-4.0, 0.14, -0.6], yaw: 0, look: [-4.0, 2.0, -1.6] }, busStop: { pos: [-3.5, 0.14, -0.38], yaw: 0, sit: true },
          crosswalk: { pos: [4.5, 0, 3.6], yaw: deg(90) }, sidewalk: { pos: [1.2, 0.14, 0.2], yaw: deg(-20) }, front: { pos: [0, 0, 3.5], yaw: 0 },
        } });
    },
    /** Park: path, benches, trees, lamp post, fountain. */
    park(o = {}) {
      const g = new T.Group(), night = isNight(o);
      g.add(skyDome(o.time ?? "day", { city: true }));
      put(g, ground(60, 60, speckle("#7fbf6c", ["#74b461", "#8ac977", "#6aa85a", "#93cf7e"], { repeat: [24, 24], n: 2400, seed: 12 })), 0, 0, 0);
      const path = put(g, ground(2.2, 40, speckle("#e3d3b4", ["#d6c5a4", "#efdfc0", "#c9b893"], { repeat: [1, 16], n: 1500, seed: 3 })), 0, 0.006, -5);
      const plaza = put(g, mesh(new T.CircleGeometry(3.2, 48), clay(0xffffff, { map: speckle("#e3d3b4", ["#d6c5a4", "#efdfc0"], { repeat: [3, 3], n: 900, seed: 4 }), rough: 0.9 }), { cast: false }), 0, 0.008, -4); plaza.rotation.x = -Math.PI / 2;
      void path;
      const ft = put(g, props.fountain(), 0, 0, -4.2);
      put(g, props.bench(), -1.75, 0, 0.2, Math.PI / 2); put(g, props.bench(), 1.75, 0, -0.6, -Math.PI / 2);
      const trees = [[-3.5, -1], [3.8, 0.5], [-4.5, -6], [4.2, -5.5], [-2.5, -9], [2.8, -10], [-7, -3], [7, -2.5]];
      trees.forEach(([x, z], i) => put(g, props.tree({ seed: i + 1, size: 1.2 + (i % 3) * 0.15 }), x, 0, z));
      for (const x of [-2.5, 2.5]) put(g, props.bush({ n: 3, seed: x + 5 }), x, 0, 1.8);
      put(g, props.lampPost({ on: night }), 1.6, 0, 1.5).rotation.y = Math.PI;
      put(g, props.lampPost({ on: night }), -1.6, 0, -6).rotation.y = 0;
      return lit(o, { group: g, bg: MOODS[night ? "night" : o.time === "dusk" ? "dusk" : "day"].bg, size: 8, view: 0, span: deg(80), exterior: true, update: ft.userData.update,
        anchors: {
          center: { pos: [0, 0, 0.5], yaw: 0, look: [0, 1.4, -2.5] }, bench: { pos: [-1.6, 0, 0.2], yaw: deg(90), sit: true }, bench2: { pos: [1.6, 0, -0.6], yaw: deg(-90), sit: true },
          path: { pos: [0.3, 0, 1.6], yaw: 0 }, fountain: { pos: [0, 0, -2.3], yaw: 0, look: [0, 1.0, -4.2] }, front: { pos: [0, 0, 3.0], yaw: 0 },
        } });
    },
    /** Inside a car: two front seats, dashboard, steering wheel; the landscape slides past the windscreen. */
    carInterior(o = {}) {
      const g = new T.Group(), seat = clay(o.seats ?? 0x2f3540, { rough: 0.85 }), trim = clay(o.trim ?? 0x3b4250, { rough: 0.6 }), dark = clay(0x1b1b1f, { rough: 0.5 });
      put(g, RB(2.0, 0.1, 3.0, trim), 0, -0.05, 0);
      for (const x of [-0.45, 0.45]) {
        put(g, RB(0.6, 0.2, 0.6, seat, { r: 0.08 }), x, 0.2, 0);
        const b = put(g, RB(0.6, 0.85, 0.18, seat, { r: 0.08 }), x, 0.7, -0.35); b.rotation.x = -0.18;
        put(g, RB(0.32, 0.2, 0.14, seat, { r: 0.06 }), x, 1.25, -0.42);
      }
      put(g, RB(0.25, 0.3, 0.7, trim), 0, 0.15, 0.1);
      const dash = put(g, RB(2.0, 0.35, 0.6, trim, { r: 0.08 }), 0, 0.78, 1.25); dash.rotation.x = 0.15;
      put(g, pic(0.28, 0.14, (c, W, H) => { c.fillStyle = "#0b0c0f"; c.fillRect(0, 0, W, H); text(c, o.speed ?? "60", W * 0.3, H / 2, H * 0.55, { color: "#53f29a" }); text(c, "km/h", W * 0.72, H * 0.6, H * 0.22, { color: "#9aa0a8" }); }, { px: 256 }), -0.45, 0.93, 0.95).rotation.x = -0.6;
      const wh = new T.Group(); wh.position.set(-0.45, 0.85, 0.75); wh.rotation.x = -0.55; g.add(wh);
      put(wh, mesh(new T.TorusGeometry(0.19, 0.025, 10, 36), dark), 0, 0, 0);
      put(wh, RB(0.36, 0.04, 0.03, dark), 0, 0, 0); put(wh, CY(0.05, 0.05, 0.06, dark), 0, 0, -0.02).rotation.x = Math.PI / 2;
      for (const s of [-1, 1]) { const p = put(g, RB(0.08, 0.9, 0.08, dark), s * 0.98, 1.35, 1.25); p.rotation.x = -0.5; }
      put(g, RB(2.05, 0.1, 1.6, trim, { cast: false }), 0, 1.78, 0.25);
      put(g, RB(0.12, 0.05, 0.05, dark), 0, 1.65, 1.0);
      for (const s of [-1, 1]) put(g, RB(0.05, 0.5, 2.0, trim), s * 1.0, 0.45, 0.2);
      const view = movingView(7, 2.6, { speed: 0.06, time: o.time ?? "day", repeat: 0.4, dir: -1 }); view.position.set(0, 1.2, -2.6); g.add(view);
      const sideL = movingView(5, 2, { speed: 0.25, time: o.time ?? "day", seed: 7, repeat: 0.6, dir: -1 }); sideL.position.set(-2.2, 1.1, 0.4); sideL.rotation.y = Math.PI / 2; g.add(sideL);
      return lit(o, { group: g, bg: o.background ?? 0x9fc7de, size: 2.5, view: 0, span: deg(35), update: updates(view.userData.update, sideL.userData.update),
        anchors: {
          center: { pos: [0, 0, 0.1], yaw: 0, look: [0, 1.0, 0] }, driver: { pos: [-0.45, 0, 0.12], yaw: 0, sit: true, scale: 0.92, look: [-0.45, 1.2, 0.1] }, passenger: { pos: [0.45, 0, 0.12], yaw: 0, sit: true, scale: 0.92, look: [0.45, 1.2, 0.1] },
        } });
    },
    /** Inside a bus: rows of seats, poles and handrails, windows with the city sliding past. */
    bus(o = {}) {
      const g = new T.Group(), body = clay(o.wall ?? 0xeef0f3, { rough: 0.7 }), seat = clay(o.seats ?? 0x2f6fb8, { rough: 0.8 }), pole = clay(o.poles ?? 0xf2d04b, { rough: 0.35 });
      put(g, RB(2.6, 0.1, 12, clay(0x6b7686, { rough: 0.9 })), 0, -0.05, -3);
      put(g, RB(0.7, 0.012, 12, clay(0x3b4250, { rough: 0.9 })), 0, 0.006, -3);
      put(g, RB(2.6, 0.1, 12, body, { cast: false }), 0, 2.25, -3);
      const views = [];
      for (const s of [-1, 1]) {
        put(g, RB(0.1, 0.85, 12, body), s * 1.3, 0.42, -3);
        put(g, RB(0.1, 0.35, 12, body, { cast: false }), s * 1.3, 2.05, -3);
        for (let z = 2.5; z > -9; z -= 1.5) put(g, RB(0.12, 1.05, 0.12, body), s * 1.3, 1.37, z);
        const v = movingView(14, 1.6, { speed: s * 0.05, time: o.time ?? "day", seed: s > 0 ? 3 : 11, repeat: 1.2, dir: -s }); v.position.set(s * 1.5, 1.35, -3); v.rotation.y = -s * Math.PI / 2; g.add(v); views.push(v.userData.update);
        for (let i = 0; i < 6; i++) { const z = 1.5 - i * 1.4; for (const dx of [0.25, 0.7]) { const x = s * (1.25 - dx - 0.05); put(g, RB(0.4, 0.12, 0.42, seat, { r: 0.05 }), x, 0.36, z); put(g, RB(0.4, 0.55, 0.1, seat, { r: 0.05 }), x, 0.68, z - 0.2); put(g, RB(0.06, 0.3, 0.06, clay(0x3b4250)), x, 0.15, z); } }
        put(g, CY(0.022, 0.022, 12, pole, { seg: 10 }), s * 0.45, 1.85, -3).rotation.x = Math.PI / 2;
      }
      for (let i = 0; i < 4; i++) put(g, CY(0.025, 0.025, 2.2, pole, { seg: 10 }), (i % 2 ? 0.4 : -0.4), 1.1, 1.2 - i * 2.6);
      for (let i = 0; i < 4; i++) put(g, RB(0.6, 0.03, 1.0, clay(0xffffff, { emissive: 0xffffff, emissiveIntensity: 0.7 })), 0, 2.19, 1 - i * 3).castShadow = false;
      return lit(o, { group: g, bg: o.background ?? 0xbfe2fb, size: 4, view: 0, span: deg(25), update: updates(...views),
        anchors: {
          center: { pos: [0, 0, 0.4], yaw: 0, look: [0, 1.1, -1.5] }, standing: { pos: [0.15, 0, 0.3], yaw: deg(-20) },
          seat: { pos: [-0.9, 0, 1.32], yaw: Math.PI, sit: true }, seatRight: { pos: [0.9, 0, -0.08], yaw: Math.PI, sit: true }, front: { pos: [0, 0, 2.2], yaw: 0 },
        } });
    },
    /** Presentation stage: platform, a big screen, spotlights, a lectern. */
    stage(o = {}) {
      const g = new T.Group();
      put(g, props.floor({ size: 30, a: "#22252e", b: "#1d2028", tile: 1.2 }), 0, 0, 0);
      put(g, RB(7, 0.4, 3.4, clay(o.stage ?? 0x2f3540, { rough: 0.6 }), { r: 0.03 }), 0, 0.2, -1.0);
      put(g, RB(7.02, 0.06, 0.06, clay(0xffd83a, { emissive: 0xffd83a, emissiveIntensity: 1.5 })), 0, 0.4, 0.71);
      const back = put(g, RB(9, 5, 0.2, clay(o.wall ?? 0x16171b, { rough: 0.9 })), 0, 2.5, -2.9); void back;
      put(g, props.tv({ w: 3.4, draw: o.screen }), 0, 2.4, -2.75);
      const lec = put(g, RB(0.55, 0.95, 0.4, clay(o.lectern ?? 0xd2232a), { r: 0.03 }), 1.4, 0.4 + 0.475, -0.6); lec.rotation.y = -0.3;
      for (const [x, c] of [[-2.6, 0xfff1d0], [2.6, 0xfff1d0], [0, 0xd8e6ff]]) { const sp = put(g, props.spotlight({ color: c, l: 5.5, r: 1.2 }), x, 4.4, 0.8); sp.lookAt(x * 0.15, 0.4, -0.8); }
      put(g, RB(8, 0.12, 0.12, clay(0x3b4250, { rough: 0.4 })), 0, 4.55, 0.8);
      return lit(o, { group: g, bg: o.background ?? 0x0f1116, size: 5, view: 0, span: deg(50), mood: "stage",
        anchors: {
          center: { pos: [0, 0.4, -0.6], yaw: 0, look: [0, 1.5, -1.2] }, lectern: { pos: [1.35, 0.4, -1.05], yaw: deg(-15) }, screen: { pos: [-1.0, 0.4, -1.4], yaw: deg(20), look: [0, 2.4, -2.7] },
          audience: { pos: [0, 0, 2.5], yaw: Math.PI }, front: { pos: [0, 0, 1.6], yaw: 0 },
        } });
    },
    /** A desk seen from above: papers, calculator, phone, mug, pen, a notebook (camera "top"). */
    desk(o = {}) {
      const g = new T.Group();
      const wood = canvasTex(512, 512, (c, W, H) => { c.fillStyle = "#c98a5a"; c.fillRect(0, 0, W, H); const r = rng(14); for (let i = 0; i < 70; i++) { c.strokeStyle = `rgba(${r() < 0.5 ? "90,55,30" : "230,180,130"},${0.08 + r() * 0.12})`; c.lineWidth = 1 + r() * 3; const y = r() * H; c.beginPath(); c.moveTo(0, y); for (let x = 0; x <= W; x += 32) c.lineTo(x, y + Math.sin(x / 60 + i) * 4); c.stroke(); } }, { repeat: [2, 1] });
      put(g, RB(2.4, 0.06, 1.4, clay(0xffffff, { map: wood, rough: 0.55 }), { r: 0.02 }), 0, 0.03, 0);
      const flat = (obj, x, z, ry = 0) => put(g, obj, x, 0.062, z, ry);
      flat(props.paper(), -0.35, 0.05, 0.12); flat(props.paper(), -0.18, -0.08, -0.08);
      flat(props.paper({ draw: (c, W, H) => { c.fillStyle = "#fbfbf8"; c.fillRect(0, 0, W, H); text(c, o.bill ?? "CONTA DE LUZ", W / 2, H * 0.08, H * 0.045, { color: "#2f6fb8" }); c.fillStyle = "#e4e9f2"; c.fillRect(W * 0.08, H * 0.16, W * 0.84, H * 0.3); for (let i = 0; i < 6; i++) { c.fillStyle = i === 5 ? "#d2232a" : "#4f86c6"; const h = H * (0.08 + i * 0.03); c.fillRect(W * (0.14 + i * 0.13), H * 0.44 - h, W * 0.08, h); } c.fillStyle = "#b8bcc4"; for (let i = 0; i < 6; i++) c.fillRect(W * 0.08, H * (0.55 + i * 0.05), W * 0.6, H * 0.014); text(c, o.total ?? "R$ 287,90", W * 0.9, H * 0.88, H * 0.05, { color: "#d2232a", align: "right" }); } }), 0.2, -0.05, 0.05);
      flat(props.calculator({ value: o.value }), 0.6, 0.1, -0.2);
      const ph = props.phone(); ph.rotation.x = -Math.PI / 2; ph.position.y = 0.005; const phw = new T.Group(); phw.add(ph); flat(phw, -0.75, 0.15, 0.3);
      flat(props.mug({ color: 0xe8574f }), 0.75, -0.35);
      flat(props.pen(), 0.42, 0.25, 0.8);
      const nb = flat(RB(0.22, 0.02, 0.3, clay(0x2f6fb8)), -0.75, -0.3, -0.15); void nb;
      put(g, props.plant(), 1.0, 0.06, -0.55).scale.setScalar(0.8);
      put(g, props.floor({ size: 16, a: "#e9e4da", b: "#ded6c9" }), 0, -0.6, 0);
      return lit(o, { group: g, bg: o.background ?? 0xe9e4da, size: 2, view: 0, span: deg(30),
        anchors: {
          center: { pos: [0, 0.06, 0], yaw: 0, look: [0, 0.06, 0] }, bill: { pos: [0.2, 0.06, -0.05], yaw: 0, look: [0.2, 0.06, -0.05] },
          calculator: { pos: [0.6, 0.06, 0.1], yaw: 0, look: [0.6, 0.06, 0.1] }, phone: { pos: [-0.75, 0.06, 0.15], yaw: 0, look: [-0.75, 0.06, 0.15] },
        } });
    },
  });

  // ---------------------------------------------------------------- the house style, for sets and characters of one's own
  /** The kit's colours: sets and characters of one's own pick from these (or a mix of two) so they match. */
  const PALETTE = {
    // walls and floors (light, warm, low saturation)
    cream: 0xf3f1ec, warmWall: 0xf3efe6, sand: 0xf1e3cf, peach: 0xf7e9de, mintWall: 0xe7f4f1, skyWall: 0xdfe7f1, grey: 0xe9ecef,
    oak: 0xd9b48a, wood: 0xc98a5a, darkWood: 0x6b4a32, tile: 0xe9e4da, concrete: 0xd7d3ca, asphalt: 0x55585e, grass: 0x7fbf6c,
    // accents (saturated but soft)
    red: 0xe8574f, deepRed: 0xd2232a, coral: 0xe8817a, orange: 0xf29d4b, yellow: 0xf2d04b, green: 0x58b98f, leaf: 0x4a9a4e,
    teal: 0x25a88f, mint: 0x7fb3a6, sky: 0x6fc3df, blue: 0x4f86c6, royal: 0x2f6fb8, purple: 0x9b6fd6,
    // neutrals
    white: 0xf7f7f4, steel: 0xc9ced6, slate: 0x3b4250, ink: 0x2f3540, charcoal: 0x16171b,
    // skin and hair (characters)
    skin1: 0xf6dcc4, skin2: 0xf1d3b3, skin3: 0xd9a77e, skin4: 0xa86f4c, skin5: 0x7b4a31,
    hairBlack: 0x1b1b1f, hairDark: 0x2b1d14, hairBrown: 0x6b3f22, hairBlond: 0xc98a3c, hairGrey: 0xb9bcc2,
  };
  /** Measures in metres, made for the kit's characters (short legs, big head). */
  const SIZE = { character: 1.45, eye: 1.4, seat: 0.3, table: 0.58, desk: 0.58, counter: 0.86, worktop: 0.86, bed: 0.46, door: 2.05, ceiling: 3.0,
    backWall: -1.9, wallFace: -1.8, sideWall: -3.6, frameWidth: 2.6, cornerRadius: 0.02 };

  /**
   * Building blocks, the same the kit's own sets are made of: a set or prop of one's own built
   * with these looks like the kit's. See the chriscut-3d skill, references/style.md.
   */
  const build = {
    box: RB, cylinder: CY, sphere: SP, put, picture: pic, glass: glassMat, text, speckle, ground,
    sky: skyDome, skyDraw, room, street, nightLight, moving: movingView, updates, deg, isNight,
    /** Finish a set: fills mood from o.time (exterior: true for outdoor sets) and checks the anchors. */
    set(o, base) { return lit(o, Object.assign({ size: 4, view: 0, span: deg(55) }, base)); },
    posters: POSTERS, screen: drawChartScreen, board: drawBoard, shell,
  };

  /**
   * Style check of a set (or any Object3D): what would not look like the kit. [] = fine.
   * film() runs it on every set and character that is not the kit's own and prints the result
   * as "toy3d style:" warnings in the console.
   */
  function lint(x, name = "set") {
    const out = [], group = x && x.isObject3D ? x : x && x.group;
    if (!group) return [`${name}: not a set ({ group, anchors, … }) nor an Object3D`];
    if (!x.isObject3D) {
      if (!x.anchors || !Object.keys(x.anchors).length) out.push(`${name}: no anchors (at least "center", with a look point)`);
      else {
        if (!x.anchors.center) out.push(`${name}: no "center" anchor (the default for the camera)`);
        for (const [k, a] of Object.entries(x.anchors)) if (!Array.isArray(a.pos) || a.pos.length !== 3 || a.pos.some((v) => typeof v !== "number" || !isFinite(v))) out.push(`${name}.anchors.${k}: pos must be [x, y, z] numbers`);
      }
      if (typeof x.bg !== "number") out.push(`${name}: bg (the background colour) missing`);
      if (x.mood && !(x.mood in MOODS)) out.push(`${name}: unknown mood "${x.mood}" (${Object.keys(MOODS).join(", ")})`);
    }
    let meshes = 0, tris = 0, lights = 0;
    const seen = new Set();
    group.traverse((o) => {
      if (o.isLight && !o.isAmbientLight) lights++;
      if (!o.isMesh) return;
      meshes += o.isInstancedMesh ? 1 : 1;
      const gi = o.geometry.index, n = (gi ? gi.count : o.geometry.attributes.position.count) / 3;
      tris += n * (o.isInstancedMesh ? o.count : 1);
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (seen.has(m)) continue; seen.add(m);
        const t = m.type;
        if (t === "MeshPhongMaterial" || t === "MeshLambertMaterial" || t === "MeshToonMaterial" || t === "MeshPhysicalMaterial") out.push(`${name}: ${t} — use TOY.clay(colour) (matte clay) or TOY.build.glass()`);
        if (t === "MeshStandardMaterial" && !m.transparent && m.metalness > 0.4) out.push(`${name}: a metallic material (metalness ${m.metalness}) — the kit is matte clay; metal is a light grey clay with rough 0.15–0.3`);
        if (t === "MeshStandardMaterial" && !m.transparent && m.roughness < 0.1 && !m.map) out.push(`${name}: a mirror-like material (roughness ${m.roughness}) — keep roughness ≥ 0.15`);
        const img = m.map && m.map.image;
        if (img && !(img instanceof HTMLCanvasElement) && !(typeof OffscreenCanvas !== "undefined" && img instanceof OffscreenCanvas)) out.push(`${name}: a picture file as texture — draw it with a canvas (TOY.canvasTex / TOY.build.picture): no photos, no downloaded images`);
      }
    });
    if (meshes > 900) out.push(`${name}: ${meshes} meshes — too many for software WebGL: repeat things with an InstancedMesh (see props.shelf) or fewer details`);
    if (tris > 400000) out.push(`${name}: ${Math.round(tris / 1000)}k triangles — lower the segments (TOY.build.* take { seg })`);
    if (lights > 8) out.push(`${name}: ${lights} lights — at most 8 (night lights: a few TOY.build.nightLight)`);
    return out;
  }

  /** Ready-made people: compositions of character() options. Add your own: TOY.characters.name = (o) => TOY.character({...}). */
  const characters = {
    kid: (o = {}) => character(Object.assign({ scale: 0.68, shirt: PALETTE.yellow, pants: PALETTE.blue, hair: "tuft" }, o)),
    elder: (o = {}) => character(Object.assign({ hair: "bald", glasses: true, mustache: true, shirt: PALETTE.mint, pants: PALETTE.slate, build: "heavy" }, o)),
    doctor: (o = {}) => character(Object.assign({ coat: true, glasses: true, hair: "short", hairColor: PALETTE.hairDark, pants: PALETTE.ink }, o)),
    worker: (o = {}) => character(Object.assign({ hat: "hardhat", hatColor: PALETTE.yellow, shirt: PALETTE.orange, pants: PALETTE.royal, build: "heavy" }, o)),
    student: (o = {}) => character(Object.assign({ hair: "long", hairColor: PALETTE.hairBrown, shirt: PALETTE.purple, skirt: true, skirtColor: PALETTE.blue, build: "slim" }, o)),
    presenter: (o = {}) => character(Object.assign({ hair: "curly", hairColor: PALETTE.hairDark, beard: true, shirt: PALETTE.white, pants: PALETTE.royal }, o)),
  };

  // ---------------------------------------------------------------- shots from words
  // Shot size = how much fits across the frame (metres) at the subject; height of the aim point on a character.
  const SIZES = { extreme: 0.5, close: 1.0, medium: 1.6, wide: 2.6, establishing: 6 };
  const AIM = { extreme: 1.42, close: 1.36, medium: 1.15, wide: 0.9, establishing: 0.9 };
  const APERTURE = { extreme: 0.016, close: 0.012, medium: 0.005, wide: 0.002, establishing: 0 };
  /**
   * spec: { size, on, angle ("front" | "left" | "right" | "high" | "low" | "top"), move ("static" | "pushIn" |
   * "pullOut" | "orbitLeft" | "orbitRight" | "craneUp" | "craneDown"), shake, dutch, punch, aperture, fov,
   * from/to (explicit { pos, look }) }. target: { point: Vector3, yaw, width? } (what `on` names; width:
   * metres that must fit across, e.g. everyone in a group shot). aspect: frame width / height.
   */
  function shot(spec, target, seed = 1, aspect = 9 / 16) {
    const size = spec.size || "medium";
    const fov = spec.fov ?? 36;
    const tanH = Math.tan(deg(fov) / 2) * aspect, tanV = Math.tan(deg(fov) / 2);
    const across = Math.max(SIZES[size] ?? SIZES.medium, target.width || 0);
    // Fits the width (what limits a vertical frame) and, in landscape, a matching height.
    let dist = Math.max(across / (2 * tanH), (across * 0.75) / (2 * tanV)) * (spec.distance ?? 1);
    const ang = { front: 0, left: 0.6, right: -0.6, high: 0, low: 0, top: 0 }[spec.angle || "front"] ?? 0;
    const lift = { high: 0.35 * dist, low: -0.45, top: dist * 1.1 }[spec.angle] ?? 0.12;
    const P = target.point.clone();
    const at = (d, a, up) => {
      const yaw = target.yaw + a;
      const horiz = spec.angle === "top" ? d * 0.45 : d;
      return [P.x + Math.sin(yaw) * horiz, P.y + up, P.z + Math.cos(yaw) * horiz];
    };
    const look = [P.x, P.y, P.z];
    const m = spec.move || "static";
    const k = { pushIn: [1.18, 0.9], pullOut: [0.9, 1.3], static: [1, 0.96] }[m] || [1, 1];
    const a = { orbitLeft: [ang - 0.22, ang + 0.12], orbitRight: [ang + 0.22, ang - 0.12] }[m] || [ang, ang];
    const c = { craneUp: [lift - 0.3, lift + 0.9], craneDown: [lift + 0.9, lift - 0.2], pullOut: [lift, lift + 0.5] }[m] || [lift, lift];
    const r = rng(seed * 97 + 13)();
    const d0 = (r - 0.5) * 8;
    return {
      from: spec.from || { pos: at(dist * k[0], a[0], c[0]), look, fov },
      to: spec.to || { pos: at(dist * k[1], a[1], c[1]), look, fov },
      ease: spec.ease || (m === "pullOut" ? "out" : "inOut"),
      shake: { amp: spec.shake ?? 1, freq: spec.shakeFreq ?? 1.1 },
      dutch: spec.dutch ?? [d0, -d0 * 0.4],
      punch: spec.punch ?? 1,
      aperture: spec.aperture ?? APERTURE[size] ?? 0.004,
    };
  }

  // ---------------------------------------------------------------- film: a whole animation from a beat sheet
  /** Waits for the font (FontFace from a file in the animation's folder) so canvas texts use it. */
  async function loadFont(f) {
    if (!f) return;
    if (f.url) { const face = new FontFace(f.family, `url(${f.url})`, { weight: String(f.weight ?? 800) }); await face.load(); document.fonts.add(face); }
    setFont(f.family);
    await document.fonts.ready;
  }
  function variables() {
    try { return (window.__hyperframes && window.__hyperframes.getVariables && window.__hyperframes.getVariables()) || {}; } catch (e) { return {}; }
  }

  /**
   * film(spec): spec, or { beats: "beats.json" } to load it. Returns a promise of { renderAt, stage, spec }.
   * The page needs: a root with data-composition-id / data-duration, a <canvas id="gl"> (or spec.canvas),
   * and its timeline registered (window.__timelines[id] = gsap.timeline({ paused: true })) before calling.
   */
  function film(spec0 = {}) {
    window.__hf = window.__hf || {};
    window.__hf.buildReady = window.__hf.buildReady || {};
    const rootEl = document.querySelector("[data-composition-id]");
    let renderAt = null;
    const ready = (async () => {
      let spec = spec0;
      if (typeof spec0.beats === "string") {
        const file = await (await fetch(spec0.beats)).json();
        spec = Object.assign({}, file, spec0, { beats: file.beats });
      }
      const id = spec.id || (rootEl && rootEl.dataset.compositionId) || "main";
      const duration = spec.duration || (rootEl && +rootEl.dataset.duration) || Math.max(...spec.beats.map((b) => b.end));
      if (window.gsap && window.__timelines && window.__timelines[id] && window.__timelines[id].duration() < duration) window.__timelines[id].set({}, {}, duration);
      await loadFont(spec.font);
      const vars = variables();
      const S = stage({ quality: vars.quality || spec.quality || "auto", width: spec.width || (rootEl && +rootEl.dataset.width) || 1080, height: spec.height || (rootEl && +rootEl.dataset.height) || 1920, canvas: document.getElementById(spec.canvas || "gl") });
      const { scene } = S;

      // Sets, side by side far apart (one is visible at a time).
      const SETS = {}, style = [];
      Object.entries(spec.sets || {}).forEach(([name, o], i) => {
        const make = sets[o.type || name];
        if (!make) throw new Error(`toy3d: unknown set type "${o.type || name}"`);
        const st = make(o);
        if (!KIT_SETS.has(o.type || name)) style.push(...lint(st, `set "${name}" (${o.type || name})`));
        st.offset = new T.Vector3(i * 60, 0, 0);
        st.group.position.copy(st.offset);
        st.group.visible = false;
        scene.add(st.group);
        SETS[name] = st;
      });
      // Cast.
      const CAST = {};
      Object.entries(spec.cast || {}).forEach(([name, o], i) => {
        const make = o.type ? characters[o.type] : character;
        if (!make) throw new Error(`toy3d: unknown character type "${o.type}"`);
        const c = make(Object.assign({ seed: i + 1 }, o));
        if (o.type && !KIT_CHARACTERS.has(o.type)) style.push(...lint(c.root, `character "${name}" (${o.type})`));
        c.root.visible = false; scene.add(c.root);
        const blob = props.blob(0.45); blob.visible = false; scene.add(blob);
        CAST[name] = { c, blob, keys: [], name };
      });
      // Props.
      const PROPS = {};
      Object.entries(spec.props || {}).forEach(([name, o]) => {
        const make = props[o.type || "medBox"];
        const p = o.type === "medBox" || !o.type ? props.medBox(o.label, o) : o.type === "sign" ? props.sign(o.text || "", o) : make(o);
        p.visible = false; scene.add(p);
        PROPS[name] = { obj: p, o, w: o.w ?? 0.46, h: o.h ?? 0.32, cache: {} };
      });

      const beats = spec.beats.slice().sort((a, b) => a.start - b.start);
      const beatAt = (t) => { let b = beats[0]; for (const x of beats) if (t >= x.start) b = x; return b; };
      const anchorOf = (set, name) => {
        const a = set.anchors[name] || set.anchors.center || set.anchors.counter || Object.values(set.anchors)[0];
        return { pos: new T.Vector3(...a.pos).add(set.offset), yaw: a.yaw || 0, scale: a.scale, look: a.look ? new T.Vector3(...a.look).add(set.offset) : null };
      };
      // Where each character stands in each beat, and their performance keys.
      beats.forEach((b) => {
        const set = SETS[b.set];
        if (!set) throw new Error(`toy3d: beat "${b.id || b.start}" uses unknown set "${b.set}"`);
        b._set = set;
        b._place = {};
        Object.entries(b.cast || {}).forEach(([name, e]) => {
          const who = CAST[name];
          if (!who) throw new Error(`toy3d: beat "${b.id || b.start}" uses unknown character "${name}"`);
          const an = anchorOf(set, e.at);
          if (e.x || e.z) an.pos.add(new T.Vector3(e.x || 0, 0, e.z || 0));
          if (e.yaw !== undefined) an.yaw = deg(e.yaw);
          an.scale = (e.scale ?? an.scale ?? 1) * (who.c.opts.scale || 1);
          b._place[name] = an;
          const seated = set.anchors[e.at] && set.anchors[e.at].sit;
          who.keys.push({ t: b.start, action: e.action || (seated ? "sit" : "idle"), opts: e.opts, expr: e.expr || "neutral", blend: e.blend ?? 0.01, talk: e.talk });
          (e.keys || []).forEach((k) => who.keys.push({ t: k.t, action: k.action || e.action || "idle", opts: k.opts || e.opts, expr: k.expr || e.expr, blend: k.blend, talk: k.talk ?? e.talk }));
        });
      });
      Object.values(CAST).forEach((w, i) => { w.tl = timeline(w.keys, { seed: 7 + i }); w.keys.sort((a, b) => a.t - b.t); });
      const words = spec.words || [];
      const talkingMouth = (t) => {
        let i = -1; for (let j = 0; j < words.length; j++) if (words[j][0] <= t) i = j;
        if (i < 0) return null;
        const t0 = words[i][0], t1 = i + 1 < words.length ? Math.min(words[i + 1][0], t0 + 0.6) : t0 + 0.45;
        if (t > t1) return "smile";
        return (t - t0) / (t1 - t0) < 0.6 ? "open" : "smile";
      };

      // Camera: one shot per beat, from its "camera" words.
      const restPoint = (b, name, size) => {
        const pl = b._place[name], sc = pl.scale || 1;
        const y = AIM[size] ?? AIM.medium;
        // The camera stays on the set's open side (no shot from inside a wall or behind the counter).
        const set = b._set, d = Math.atan2(Math.sin(pl.yaw - set.view), Math.cos(pl.yaw - set.view));
        return { point: pl.pos.clone().add(new T.Vector3(0, y * sc, 0)), yaw: set.view + clamp(d, -set.span, set.span) };
      };
      const shots = beats.map((b, i) => {
        const cam = b.camera || {};
        let target;
        if (cam.on && b._place[cam.on]) target = restPoint(b, cam.on, cam.size);
        else {
          const an = anchorOf(b._set, cam.on);
          target = { point: an.look || an.pos.clone().add(new T.Vector3(0, 1.0, 0)), yaw: an.yaw };
          // A group shot keeps everyone in the beat in frame.
          const xs = Object.values(b._place).map((p) => p.pos);
          if (xs.length > 1) {
            const right = new T.Vector3(Math.cos(target.yaw), 0, -Math.sin(target.yaw));
            const d = xs.map((p) => p.clone().sub(target.point).dot(right));
            target.width = Math.max(...d) - Math.min(...d) + 1.6;
          }
        }
        if (cam.yaw !== undefined) target.yaw = deg(cam.yaw);
        const s = shot(Object.assign({ punch: i === 0 ? 0 : 1 }, cam), target, i + 1, S.W / S.H);
        return Object.assign(s, { t0: b.start, t1: b.end });
      });
      const rig = cameraRig(shots, { seed: spec.seed ?? 11 });

      // Labels: a sign that pops in and faces the camera.
      const LABELS = [];
      beats.forEach((b) => (b.labels || []).forEach((l) => {
        const style = { dark: ["#16171b", "#ffd83a"], red: ["#d2232a", "#ffffff"], white: ["#ffffff", "#17202a"], yellow: ["#ffd83a", "#16171b"] }[l.style || "dark"] || ["#16171b", "#ffd83a"];
        const w = l.w ?? Math.max(0.9, 0.2 + l.text.length * 0.13);
        const sg = props.sign(l.text, { w, h: l.h ?? 0.4, bg: style[0], fg: style[1], border: false });
        sg.visible = false; scene.add(sg);
        LABELS.push({ b, l, sg, w });
      }));

      const tmp = new T.Vector3(), tmp2 = new T.Vector3(), fwd = new T.Vector3();
      function poseCast(t, b) {
        for (const w of Object.values(CAST)) {
          const pl = b._place[w.name];
          w.c.root.visible = w.blob.visible = !!pl;
          if (!pl) continue;
          w.c.root.position.copy(pl.pos); w.c.root.rotation.y = pl.yaw; w.c.root.scale.setScalar(pl.scale || 1);
          const r = w.tl(t);
          let cur = w.keys[0]; for (const k of w.keys) if (k.t <= t) cur = k;
          if (cur.talk && words.length) { const mth = talkingMouth(t); if (mth) r.expr.mouth = mth; }
          w.c.setPose(r.pose); w.c.setExpression(r.expr);
        }
        scene.updateMatrixWorld(true);
      }
      const chest = (w, v) => {
        w.c.joints.spine.getWorldPosition(v); v.y += 0.3 * w.c.root.scale.x;
        fwd.set(Math.sin(w.c.root.rotation.y), 0, Math.cos(w.c.root.rotation.y));
        return v.addScaledVector(fwd, 0.3 * w.c.root.scale.x);
      };
      // Where a prop is while held (and the hands on it). Returns false when the mode is not "held".
      function placeHeld(p, mode) {
        const holders = (Array.isArray(mode.held) ? mode.held : [mode.held]).map((n) => CAST[n]).filter(Boolean);
        if (!holders.length) return false;
        const o = p.obj;
        if (holders.length >= 2) {
          const a = chest(holders[0], new T.Vector3()), c = chest(holders[1], new T.Vector3());
          o.position.copy(a).lerp(c, 0.5); o.position.y -= 0.05;
          const dx = c.x - a.x, dz = c.z - a.z;
          o.rotation.set(0, -Math.atan2(dz, dx), Math.atan2(c.y - a.y, Math.hypot(dx, dz)) * 0.6);
        } else {
          chest(holders[0], o.position); o.position.y -= 0.08;
          o.rotation.set(0, holders[0].c.root.rotation.y, 0);
        }
        o.updateMatrixWorld(true);
        const half = p.w / 2 + 0.03;
        holders.slice(0, 2).forEach((w, i) => {
          const side = holders.length >= 2 ? (i === 0 ? -1 : 1) : 0;
          for (const [hand, dz] of [["L", 0.06], ["R", -0.06]]) {
            const local = holders.length >= 2 ? new T.Vector3(side * half, dz * 0.6, dz) : new T.Vector3(hand === "L" ? half : -half, 0, 0);
            w.c.reach(hand, o.localToWorld(local));
          }
        });
        return true;
      }
      function placeProps(t, b) {
        for (const [name, p] of Object.entries(PROPS)) {
          const mode = (b.props || {})[name];
          p.obj.visible = !!mode;
          if (!mode) continue;
          if (mode.held) { placeHeld(p, mode); continue; }
          if (mode.at) { const an = anchorOf(b._set, mode.at); p.obj.position.copy(an.pos).add(new T.Vector3(0, p.h / 2, 0)); p.obj.rotation.set(0, an.yaw, 0); continue; }
          if (mode.fly) {
            const t0 = mode.fly.at ?? b.start;
            if (t < t0) { const prev = mode.fly.from; if (prev && placeHeld(p, { held: prev })) continue; }
            const key = b.start + ":" + t0;
            if (!p.cache[key]) {
              // Start where the previous beat had it, at t0 (evaluated once; deterministic).
              const pb = beatAt(t0 - 1e-3) === b ? beats[Math.max(0, beats.indexOf(b) - 1)] : beatAt(t0 - 1e-3);
              poseCast(t0 - 1e-3, pb);
              const pm = (pb.props || {})[name];
              if (!(pm && pm.held && placeHeld(p, pm))) p.obj.position.copy(anchorOf(b._set, "counterTop").pos);
              p.cache[key] = p.obj.position.clone();
              poseCast(t, b);
            }
            const p0 = p.cache[key], v = mode.fly.v || [0.6, 3.6, 1.2], g = 9.8, u = Math.max(0, t - t0);
            const floorY = p.h / 2;
            const tl = (v[1] + Math.sqrt(v[1] * v[1] + 2 * g * Math.max(0, p0.y - floorY))) / g;
            let y = p0.y + v[1] * u - 0.5 * g * u * u;
            if (u > tl) { const w = u - tl; y = floorY + Math.max(0, 0.15 * v[1] * w - 4.9 * w * w); }
            const uu = Math.min(u, tl + 0.12);
            p.obj.position.set(p0.x + v[0] * uu, y, p0.z + v[2] * uu);
            const spin = Math.min(u, tl) * (mode.fly.spin ?? 9);
            if (u <= tl) p.obj.rotation.set(spin * 0.8, spin * 0.3, spin); else p.obj.rotation.set(-Math.PI / 2, 0.3, 0);
          }
        }
      }
      function placeLabels(t, b) {
        S.camera.updateMatrixWorld(true);
        for (const L of LABELS) {
          const on = L.b === b && t >= L.b.start + (L.l.delay ?? 0);
          L.sg.visible = on;
          if (!on) continue;
          const pop = ease.back(clamp((t - L.b.start - (L.l.delay ?? 0)) / 0.35, 0, 1));
          const w = CAST[L.l.at];
          if (w && b._place[L.l.at]) { w.c.joints.head.getWorldPosition(tmp); tmp.y += (L.l.y ?? 0.75) * (b._place[L.l.at].scale || 1); }
          else { const an = anchorOf(b._set, L.l.at); tmp.copy(an.look || an.pos); tmp.y += L.l.y ?? 1.8; }
          tmp.y += 0.04 * Math.sin(t * 3);
          // Never wider than 70% of the frame, and kept inside the safe area (no label cut by the edge).
          const cam = S.camera, dist = Math.max(0.3, tmp.distanceTo(cam.position));
          const visW = 2 * dist * Math.tan(deg(cam.fov) / 2) * cam.aspect;
          const fit = Math.min(1, (0.7 * visW) / L.w);
          tmp.project(cam);
          const half = (fit * (L.l.scale ?? 1) * L.w) / visW; // half its width, in NDC
          tmp.x = clamp(tmp.x, -0.94 + half, 0.94 - half); tmp.y = clamp(tmp.y, -0.8, 0.72);
          tmp.unproject(cam);
          L.sg.position.copy(tmp);
          L.sg.scale.setScalar(Math.max(0.001, pop) * fit * (L.l.scale ?? 1));
          L.sg.quaternion.copy(cam.quaternion);
        }
      }

      renderAt = function (t) {
        const b = beatAt(t);
        for (const st of Object.values(SETS)) st.group.visible = st === b._set;
        if (b._set.update) b._set.update(t);
        poseCast(t, b);
        placeProps(t, b);
        for (const w of Object.values(CAST)) if (w.c.root.visible) { w.c.joints.hips.getWorldPosition(tmp2); w.blob.position.set(tmp2.x, 0.004, tmp2.z); w.blob.scale.setScalar(w.c.root.scale.x); }
        scene.background.setHex(b._set.bg);
        S.setMood(MOODS[b._set.mood] || null);
        S.fitShadow(b._set.offset, b._set.size);
        rig(S, t);
        placeLabels(t, b);
        S.render();
      };
      renderAt(0);
      await S.renderer.compileAsync(scene, S.camera);
      renderAt(0);
      // Read one pixel back: a software GPU finishes the first (slowest) frame inside setup.
      const gl = S.renderer.getContext(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      api.renderAt = renderAt; api.stage = S; api.spec = spec; api.quality = S.quality; api.style = style;
      for (const w of style) console.warn("toy3d style: " + w);
      return api;
    })();
    const api = { ready };
    window.__hf.buildReady.toy3d = ready;
    window.addEventListener("hf-seek", (e) => {
      if (renderAt) renderAt(e.detail.time);
      else if (e.detail && e.detail.waitUntil) e.detail.waitUntil(ready.then(() => renderAt(e.detail.time)));
    });
    window.__toy = api;
    return ready;
  }

  const KIT_SETS = new Set(Object.keys(sets)), KIT_CHARACTERS = new Set(Object.keys(characters));
  window.TOY = { version: "0.3.0", palette: PALETTE, size: SIZE, build, lint, characters, rng, noise1, ease, clamp, lerp, smooth, clay, mesh, canvasTex, roundRect, setFont, stage, resolveQuality, character, actions, expressions, blendPose, timeline, props, sets, cameraRig, shot, film };

})();
