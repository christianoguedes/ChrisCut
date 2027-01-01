/**
 * WebGL2 compositor: draws the visible clips bottom-to-top into the preview
 * canvas, with transform (position/size/rotation), opacity, chroma key and
 * the clip's colour (a table of colours, the same the render uses).
 *
 * Everything is expressed in OUTPUT FRAME pixels (e.g. 1080x1920) and mapped
 * to the canvas by the vertex shader, so placement matches the render exactly
 * (same placeClip() as src/render/plan.ts).
 */
import { CHROMA_GLSL, keyColorUV } from "../../../src/core/chroma.js";
import type { ClipPlacement } from "../../../src/core/layout.js";
import type { Grade, GradeTable } from "./grades.js";
import { t } from "../../../src/i18n/index.js";

export type Drawable = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | ImageBitmap;

export interface DrawItem {
  /** Texture cache key (clip id for videos, asset id for images). */
  key: string;
  source: Drawable;
  /** True when the source changes every frame (video). */
  dynamic: boolean;
  placement: ClipPlacement;
  /** Full-resolution size of the ORIGINAL media (for chroma neighbourhood spacing). */
  sourceSize: { width: number; height: number };
  chroma?: { color: string; similarity: number; blend: number };
  /** Gaussian blur, sigma in output px (the clip's backdrop). */
  blur?: number;
  /** Part of the source drawn, in uv (0–1): left, top, right, bottom edges (the clip's crop). */
  uvRect?: [number, number, number, number];
  /** Soft edge width in output px (crop feather). */
  feather?: number;
  /** The clip's flips (h, v): the source is mirrored before the crop and everything else. */
  flip?: [boolean, boolean];
  /**
   * The clip's colour (clip.color) as one table of colours: `key` tells one
   * grade from another (it is all the "is this already shown" check sees),
   * `cube` gives the table when its texture has to be made. A colour that
   * changes over time is between two tables: `to` is the second and `mix` its
   * share of the picture (0 to 1).
   */
  grade?: Grade;
}

const VERT = /* glsl */ `#version 300 es
in vec2 a_pos;               // unit square, -0.5..0.5
uniform vec2 u_frame;        // output frame size (px)
uniform vec2 u_center;       // clip center (px)
uniform vec2 u_size;         // clip size (px)
uniform float u_rot;         // radians, clockwise
out vec2 v_uv;
void main() {
  vec2 p = a_pos * u_size;
  float c = cos(u_rot), s = sin(u_rot);
  p = vec2(p.x * c - p.y * s, p.x * s + p.y * c) + u_center;   // y points down: positive angle = clockwise
  vec2 clip = p / u_frame * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  v_uv = a_pos + 0.5;
}`;

const FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform sampler3D u_lut;     // the clip's colour: a table of colours (rgb in → rgb out)
uniform sampler3D u_lut2;    // a colour that changes over time: the table it is going to
uniform float u_mix;         // the second table's share of the picture (0: the first alone)
uniform float u_grade;       // points per side of that table (0: no grade)
uniform float u_opacity;
uniform bool u_chroma;
uniform vec2 u_blur;         // gaussian sigma in uv units (0 = sharp)
uniform vec4 u_uvRect;       // part of the texture drawn (crop): u0, v0, u1, v1
uniform vec2 u_quad;         // drawn size in output px
uniform float u_feather;     // soft edge in output px
uniform vec2 u_flip;         // 1 = mirrored on that axis (h, v)
${CHROMA_GLSL}
// 9×9 taps two thirds of a sigma apart (±2.7 sigma), gaussian weights: close to ffmpeg's gblur.
vec4 blurred(vec2 uv) {
  vec4 sum = vec4(0.0);
  float wsum = 0.0;
  for (int j = -4; j <= 4; j++) {
    for (int i = -4; i <= 4; i++) {
      vec2 o = vec2(float(i), float(j)) * (2.0 / 3.0);
      float w = exp(-0.5 * dot(o, o));
      sum += texture(u_tex, uv + o * u_blur) * w;
      wsum += w;
    }
  }
  return sum / wsum;
}
out vec4 outColor;
void main() {
  vec2 uv = mix(u_uvRect.xy, u_uvRect.zw, v_uv);   // position in the (mirrored) picture
  uv = mix(uv, 1.0 - uv, u_flip);                  // back to the texture's own coordinates
  vec4 c = u_blur.x > 0.0 ? blurred(uv) : texture(u_tex, uv);
  // Colour: read between the table's points (trilinear, as ffmpeg's lut3d does in the render).
  // Between two tables the picture is their mix, as the render mixes the two graded pictures.
  if (u_grade > 0.0) {
    vec3 at = clamp(c.rgb, 0.0, 1.0) * ((u_grade - 1.0) / u_grade) + 0.5 / u_grade;
    vec3 g = texture(u_lut, at).rgb;
    if (u_mix > 0.0) g = mix(g, texture(u_lut2, at).rgb, u_mix);
    c.rgb = g;
  }
  float a = c.a;
  if (u_chroma) a *= chromaAlpha(u_tex, uv);
  if (u_feather > 0.0) {
    vec2 d = min(v_uv, 1.0 - v_uv) * u_quad;
    a *= clamp(min(d.x, d.y) / u_feather, 0.0, 1.0);
  }
  a *= u_opacity;
  outColor = vec4(c.rgb * a, a);   // premultiplied
}`;

interface TexEntry {
  tex: WebGLTexture;
  w: number;
  h: number;
  source: Drawable | null;
  used: boolean;
}

/** How many times a canvas or video got a new picture, as far as its events tell. */
const pictures = new WeakMap<object, number>();
/** A source has a new picture: the next draw takes it. */
export function pictureChanged(src: object): void {
  pictures.set(src, (pictures.get(src) ?? 0) + 1);
}
/** Counts a video's new pictures: when the browser says one is shown, and at the end of a load or seek. */
function watchVideo(v: HTMLVideoElement): void {
  if (pictures.has(v)) return;
  pictures.set(v, 0);
  for (const ev of ["seeked", "loadeddata", "resize", "emptied"]) v.addEventListener(ev, () => pictureChanged(v));
  if (typeof v.requestVideoFrameCallback !== "function") return;
  const next = () => {
    pictureChanged(v);
    v.requestVideoFrameCallback(next);
  };
  v.requestVideoFrameCallback(next);
}

/** A still picture is drawn on for this long after its last change (a video's frame can reach the page a little after its events)… */
const SETTLE_MS = 700;
/** …and then once in this while, whatever the events said. */
const REFRESH_MS = 1000;

export class Compositor {
  readonly gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private textures = new Map<string, TexEntry>();
  /** The colour tables on the graphics card, by grade key. */
  private luts = new Map<string, { tex: WebGLTexture; size: number; used: boolean }>();
  private frame = { width: 1080, height: 1920 };
  private background: [number, number, number] = [0, 0, 0];
  /** What the canvas shows, since when, and when it was last drawn. */
  private shown = "";
  private shownSince = 0;
  private drawnAt = 0;
  private ids = new WeakMap<object, number>();
  private nextId = 1;
  private lost = false;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, alpha: false, preserveDrawingBuffer: true, antialias: true });
    if (!gl) throw new Error(t("engine.noWebgl"));
    this.gl = gl;
    this.prog = this.setup();
    // The graphics process went away and came back (a driver reset, the computer waking up): without
    // this the preview stays frozen until the window is opened again.
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this.lost = true;
    });
    canvas.addEventListener("webglcontextrestored", () => {
      this.textures.clear();
      this.luts.clear();
      this.prog = this.setup();
      this.shown = "";
      this.lost = false;
    });
  }

  private setup(): WebGLProgram {
    const gl = this.gl;
    this.prog = this.link(VERT, FRAG);
    gl.useProgram(this.prog);
    for (const n of ["u_frame", "u_center", "u_size", "u_rot", "u_tex", "u_opacity", "u_chroma", "u_keyUV", "u_similarity", "u_blend", "u_keyStep", "u_blur", "u_uvRect", "u_quad", "u_feather", "u_flip", "u_lut", "u_lut2", "u_mix", "u_grade"]) {
      this.loc[n] = gl.getUniformLocation(this.prog, n);
    }
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(this.prog, "a_pos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    return this.prog;
  }

  /** Output frame size and canvas pixel size (preview resolution). */
  configure(frame: { width: number; height: number }, canvasW: number, canvasH: number, background: string): void {
    this.shown = "";
    this.frame = frame;
    if (this.canvas.width !== canvasW || this.canvas.height !== canvasH) {
      this.canvas.width = canvasW;
      this.canvas.height = canvasH;
    }
    this.background = [1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16) / 255) as [number, number, number];
  }

  /**
   * True when the canvas already shows these items: paused, nothing moved, no video has a new picture.
   * Each video drawn is a copy of its frame to the graphics card, up to 120 times a second: with the
   * preview still, that was the app's heaviest work.
   */
  private isShown(items: DrawItem[]): boolean {
    const now = performance.now();
    const id = (o: object) => this.ids.get(o) ?? (this.ids.set(o, this.nextId), this.nextId++);
    const key = JSON.stringify(
      items.map(({ source, ...it }) => {
        if (source instanceof HTMLVideoElement) {
          watchVideo(source);
          return [id(source), pictures.get(source), source.currentTime, source.readyState >= 2, source.seeking, source.videoWidth, source.videoHeight, it];
        }
        return [id(source), pictures.get(source) ?? 0, source.width, source.height, it];
      }),
    );
    if (key !== this.shown) {
      this.shown = key;
      this.shownSince = now;
      return false;
    }
    return now - this.shownSince > SETTLE_MS && now - this.drawnAt < REFRESH_MS;
  }

  /** `playing`: every frame is new. */
  draw(items: DrawItem[], playing = false): void {
    if (this.lost) return;
    if (playing) this.shown = "";
    else if (this.isShown(items)) return;
    this.drawnAt = performance.now();
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(...this.background, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(this.loc.u_frame, this.frame.width, this.frame.height);
    gl.uniform1i(this.loc.u_tex, 0);
    // Its own unit always: two kinds of sampler may never share one.
    gl.uniform1i(this.loc.u_lut, 1);
    gl.uniform1i(this.loc.u_lut2, 2);
    for (const t of this.textures.values()) t.used = false;
    for (const l of this.luts.values()) l.used = false;

    for (const it of items) {
      const tex = this.upload(it);
      if (!tex) continue;
      const p = it.placement;
      gl.uniform2f(this.loc.u_center, p.cx, p.cy);
      gl.uniform2f(this.loc.u_size, p.width, p.height);
      gl.uniform1f(this.loc.u_rot, (p.rotation * Math.PI) / 180);
      gl.uniform1f(this.loc.u_opacity, p.opacity);
      gl.uniform1i(this.loc.u_chroma, it.chroma ? 1 : 0);
      const r = it.uvRect ?? [0, 0, 1, 1];
      gl.uniform4f(this.loc.u_uvRect, r[0], r[1], r[2], r[3]);
      gl.uniform2f(this.loc.u_quad, p.width, p.height);
      gl.uniform1f(this.loc.u_feather, it.feather ?? 0);
      // Set for every item, or a mirrored clip would leak its flip into the next one.
      gl.uniform2f(this.loc.u_flip, it.flip?.[0] ? 1 : 0, it.flip?.[1] ? 1 : 0);
      gl.uniform2f(this.loc.u_blur, it.blur ? it.blur / p.width : 0, it.blur ? it.blur / p.height : 0);
      // Set for every item too: a graded clip must not colour the next one.
      gl.uniform1f(this.loc.u_grade, it.grade ? this.bindLut(it.grade, 1) : 0);
      const to = it.grade?.mix ? it.grade.to : undefined;
      if (to) this.bindLut(to, 2);
      gl.uniform1f(this.loc.u_mix, to ? it.grade!.mix! : 0);
      if (it.chroma) {
        const [u, v] = keyColorUV(it.chroma.color);
        gl.uniform2f(this.loc.u_keyUV, u, v);
        gl.uniform1f(this.loc.u_similarity, it.chroma.similarity);
        gl.uniform1f(this.loc.u_blend, it.chroma.blend);
        // ffmpeg samples chroma 2 source pixels apart (yuv420), at full resolution.
        gl.uniform2f(this.loc.u_keyStep, 2 / it.sourceSize.width, 2 / it.sourceSize.height);
      }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // Free textures of clips that left the screen.
    for (const [k, t] of this.textures) {
      if (!t.used) {
        gl.deleteTexture(t.tex);
        this.textures.delete(k);
      }
    }
    for (const [k, l] of this.luts) {
      if (!l.used) {
        gl.deleteTexture(l.tex);
        this.luts.delete(k);
      }
    }
  }

  /** Puts a grade's table on a texture unit (1: the table; 2: the one it is going to), made the first time it is drawn, and returns its points per side. */
  private bindLut(grade: GradeTable, unit: 1 | 2): number {
    const gl = this.gl;
    gl.activeTexture(unit === 1 ? gl.TEXTURE1 : gl.TEXTURE2);
    let l = this.luts.get(grade.key);
    if (!l) {
      const cube = grade.cube();
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_3D, tex);
      for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, side, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      // Half floats: finer than the picture's 8 bits, and read between points without an extension. Red runs along x.
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, cube.size, cube.size, cube.size, 0, gl.RGB, gl.FLOAT, cube.data);
      l = { tex, size: cube.size, used: true };
      this.luts.set(grade.key, l);
    } else gl.bindTexture(gl.TEXTURE_3D, l.tex);
    l.used = true;
    gl.activeTexture(gl.TEXTURE0);
    return l.size;
  }

  private upload(it: DrawItem): TexEntry | null {
    const gl = this.gl;
    const src = it.source;
    const w = src instanceof HTMLVideoElement ? src.videoWidth : src instanceof HTMLImageElement ? src.naturalWidth : src.width;
    const h = src instanceof HTMLVideoElement ? src.videoHeight : src instanceof HTMLImageElement ? src.naturalHeight : src.height;
    let t = this.textures.get(it.key);
    // A video that is seeking or loading has no picture now: the last one drawn stays
    // (a frame held for an instant, never a blink to the background).
    if (!w || !h || (src instanceof HTMLVideoElement && src.readyState < 2)) {
      if (!t?.w) return null;
      t.used = true;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      return t;
    }
    if (!t) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      t = { tex, w: 0, h: 0, source: null, used: true };
      this.textures.set(it.key, t);
    }
    t.used = true;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    if (it.dynamic || t.source !== src || t.w !== w || t.h !== h) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      t.w = w;
      t.h = h;
      t.source = src;
    }
    return t;
  }

  private link(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader error");
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link error");
    return p;
  }
}
