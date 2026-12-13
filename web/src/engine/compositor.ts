/**
 * WebGL2 compositor: draws the visible clips bottom-to-top into the preview
 * canvas, with transform (position/size/rotation), opacity and chroma key.
 *
 * Everything is expressed in OUTPUT FRAME pixels (e.g. 1080x1920) and mapped
 * to the canvas by the vertex shader, so placement matches the render exactly
 * (same placeClip() as src/render/plan.ts).
 */
import { CHROMA_GLSL, keyColorUV } from "../../../src/core/chroma.js";
import type { ClipPlacement } from "../../../src/core/layout.js";
import { t } from "../../../src/i18n/index.js";
import { perfCount } from "../perf.js";

export type Drawable = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | ImageBitmap;

export interface DrawItem {
  /** What the item is (clip id for videos, asset id for images): for debugging; the texture belongs to the source. */
  key: string;
  source: Drawable;
  /**
   * The picture the source holds: a different number each time it has a new
   * one (a video frame, a live capture). The texture is uploaded again only
   * then; a still image keeps the same number.
   */
  version: number;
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
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_opacity;
uniform bool u_chroma;
uniform vec2 u_blur;         // gaussian sigma in uv units (0 = sharp)
uniform vec4 u_uvRect;       // part of the texture drawn (crop): u0, v0, u1, v1
uniform vec2 u_quad;         // drawn size in output px
uniform float u_feather;     // soft edge in output px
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
  vec2 uv = mix(u_uvRect.xy, u_uvRect.zw, v_uv);
  vec4 c = u_blur.x > 0.0 ? blurred(uv) : texture(u_tex, uv);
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
  /** Version of the picture in the texture (NaN: nothing uploaded yet). */
  version: number;
  /** Draw in which the texture was last uploaded. */
  uploadedIn: number;
  used: boolean;
}

export class Compositor {
  readonly gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  /**
   * One texture per source, so a video drawn twice in a frame (the clip and
   * its blurred backdrop, the crop ghost) is uploaded once.
   */
  private textures = new Map<Drawable, TexEntry>();
  private frame = { width: 1080, height: 1920 };
  private background: [number, number, number] = [0, 0, 0];
  private draws = 0;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, alpha: false, preserveDrawingBuffer: true, antialias: true });
    if (!gl) throw new Error(t("engine.noWebgl"));
    this.gl = gl;
    this.prog = this.link(VERT, FRAG);
    gl.useProgram(this.prog);
    for (const n of ["u_frame", "u_center", "u_size", "u_rot", "u_tex", "u_opacity", "u_chroma", "u_keyUV", "u_similarity", "u_blend", "u_keyStep", "u_blur", "u_uvRect", "u_quad", "u_feather"]) {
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
  }

  /**
   * Output frame size and canvas pixel size (preview resolution). Changing the
   * pixel size empties the canvas: the caller draws right after.
   */
  configure(frame: { width: number; height: number }, canvasW: number, canvasH: number, background: string): void {
    this.frame = frame;
    if (this.canvas.width !== canvasW || this.canvas.height !== canvasH) {
      this.canvas.width = canvasW;
      this.canvas.height = canvasH;
    }
    this.background = [1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16) / 255) as [number, number, number];
  }

  /**
   * `fresh`: upload every video again whatever its version (right after a
   * seek, when the decoder may hand the frame over a moment after it says so).
   */
  draw(items: DrawItem[], fresh = false): void {
    const gl = this.gl;
    perfCount("engine.draw");
    this.draws++;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(...this.background, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(this.loc.u_frame, this.frame.width, this.frame.height);
    gl.uniform1i(this.loc.u_tex, 0);
    for (const t of this.textures.values()) t.used = false;

    for (const it of items) {
      const tex = this.upload(it, fresh);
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
      gl.uniform2f(this.loc.u_blur, it.blur ? it.blur / p.width : 0, it.blur ? it.blur / p.height : 0);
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
  }

  private upload(it: DrawItem, fresh: boolean): TexEntry | null {
    const gl = this.gl;
    const src = it.source;
    const video = src instanceof HTMLVideoElement;
    const w = video ? src.videoWidth : src instanceof HTMLImageElement ? src.naturalWidth : src.width;
    const h = video ? src.videoHeight : src instanceof HTMLImageElement ? src.naturalHeight : src.height;
    if (!w || !h) return null;
    // A video in the middle of a seek has no frame to give: its texture keeps the last one.
    const has = !video || src.readyState >= 2;
    let t = this.textures.get(src);
    if (!t) {
      if (!has) return null;
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      t = { tex, w: 0, h: 0, version: NaN, uploadedIn: 0, used: true };
      this.textures.set(src, t);
    }
    t.used = true;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    const stale = t.version !== it.version || t.w !== w || t.h !== h || (fresh && video);
    if (has && stale && t.uploadedIn !== this.draws) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      perfCount("engine.upload");
      t.w = w;
      t.h = h;
      t.version = it.version;
      t.uploadedIn = this.draws;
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
