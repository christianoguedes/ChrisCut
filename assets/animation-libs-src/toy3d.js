/*!
 * toy3d.js 0.1.0 — ChrisCut's "toy 3D" kit for HyperFrames animations (docs/PLAN-3D.md).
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
 *   TOY.actions.*         pose generators: idle, talk, tug, shock, point, fall, cheer, walk, wave, think, jump, hold
 *   TOY.expressions.*     named faces: neutral, happy, grin, grit, shout, shock, sad, angry, think, worried
 *   TOY.timeline(keys)    action/expression keys → pose at t, with cross-fades and blinks
 *   TOY.props.*           sign, medBox, counter, shelf, window, clock, floor, blob, ladder, plant, table, sofa, frame, door
 *   TOY.sets.*            pharmacy, room, studio, crowd: a group plus named anchors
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
    return { renderer, scene, camera, key, fill, hemi, composer, gtao, bokeh, quality: q, W, H, render, setFocus, fitShadow };
  }

  // ---------------------------------------------------------------- character
  const MOUTHS = ["smile", "grin", "grit", "open", "o", "frown", "flat", "shout"];
  /**
   * A rigged character made of primitives. Facing +Z, feet at y = 0.
   * opts: skin, shirt, pants, shoes, hair ("tuft" | "bald" | "bun" | "none"), hairColor,
   *       mustache, glasses, bowtie, coat (lab coat over the shirt), scale, seed.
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

    const hips = new T.Group(); hips.position.y = 0.62; body.add(hips);
    const pelvis = mesh(new T.CylinderGeometry(0.205, 0.2, 0.14, 32), pants); pelvis.position.y = 0.03; hips.add(pelvis);
    const spine = new T.Group(); spine.position.y = 0.06; hips.add(spine);
    const torso = mesh(new T.CapsuleGeometry(0.2, 0.26, 8, 32), shirt); torso.position.y = 0.2; spine.add(torso);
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
    const arms = [-1, 1].map((s) => limb(spine, s * 0.235, 0.34, 0.058, 0.17, 0.15, armMat, armMat, () => {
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
      if (o.hair === "tuft") {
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
      }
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
      const SETS = {};
      Object.entries(spec.sets || {}).forEach(([name, o], i) => {
        const make = sets[o.type || name];
        if (!make) throw new Error(`toy3d: unknown set type "${o.type || name}"`);
        const st = make(o);
        st.offset = new T.Vector3(i * 60, 0, 0);
        st.group.position.copy(st.offset);
        st.group.visible = false;
        scene.add(st.group);
        SETS[name] = st;
      });
      // Cast.
      const CAST = {};
      Object.entries(spec.cast || {}).forEach(([name, o], i) => {
        const c = character(Object.assign({ seed: i + 1 }, o));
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
          who.keys.push({ t: b.start, action: e.action || "idle", opts: e.opts, expr: e.expr || "neutral", blend: e.blend ?? 0.01, talk: e.talk });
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
      api.renderAt = renderAt; api.stage = S; api.spec = spec; api.quality = S.quality;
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

  window.TOY = { version: "0.1.0", rng, noise1, ease, clamp, lerp, smooth, clay, mesh, canvasTex, roundRect, setFont, stage, resolveQuality, character, actions, expressions, blendPose, timeline, props, sets, cameraRig, shot, film };

})();
