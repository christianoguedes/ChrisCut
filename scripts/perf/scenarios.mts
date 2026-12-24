/**
 * Performance bench, step 2: the projects. One folder (shared media and proxies), one .chris per
 * scenario; run it again to put them back as new (the interface bench edits them).
 *   npx tsx scripts/perf/scenarios.mts
 * See docs/PLAN-PERFORMANCE.md for what each scenario stands for.
 */
import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { MEDIA, PROJ } from "./lib.mts";

type Clip = Record<string, unknown>;
const ASSETS = [
  { id: "cam", type: "video", path: "media/cam_1080.mp4" },
  { id: "screen", type: "video", path: "media/screen_1080p60.mp4" },
  { id: "cam4k", type: "video", path: "media/cam_4k_h264.mp4" },
  { id: "phone", type: "video", path: "media/phone_4k_hlg.mov" },
  { id: "music", type: "audio", path: "media/music.mp3" },
  { id: "photo", type: "image", path: "media/photo.jpg" },
];
const SRC_DUR: Record<string, number> = { cam: 120, screen: 60, cam4k: 60, phone: 60 };

/** n back-to-back jump cuts of `asset` on a track, `total` seconds in all. */
function cuts(asset: string, n: number, total: number, extra: Clip = {}, track = "v1", prefix = "c"): Clip[] {
  const len = total / n;
  const room = SRC_DUR[asset]! - len;
  return Array.from({ length: n }, (_, i) => {
    const src = n === 1 ? 0 : Math.round(((room * i) / (n - 1)) * 30) / 30;
    return { id: `${prefix}${i}`, asset, track, start: +(i * len).toFixed(6), in: src, out: +(src + len).toFixed(6), ...extra };
  });
}

function subs(n: number, total: number) {
  const len = total / n;
  return Array.from({ length: n }, (_, i) => ({ start: +(i * len).toFixed(3), end: +((i + 1) * len - 0.02).toFixed(3), text: `Legenda número ${i + 1} do teste` }));
}

interface Scenario {
  aspect: "16:9" | "9:16";
  clips: Clip[];
  subtitles?: ReturnType<typeof subs>;
  tracks?: number;
}

const S: Record<string, Scenario> = {
  // --- Baselines: one clip, no effects
  "a-1080-1clip": { aspect: "16:9", clips: cuts("cam", 1, 60) },
  "a-4k264-1clip": { aspect: "16:9", clips: cuts("cam4k", 1, 30) },
  "a-hdr-1clip": { aspect: "16:9", clips: cuts("phone", 1, 30) },
  // --- How the number of cuts scales (same 60 s of picture)
  "b-cuts-010": { aspect: "16:9", clips: cuts("cam", 10, 60) },
  "b-cuts-050": { aspect: "16:9", clips: cuts("cam", 50, 60) },
  "b-cuts-150": { aspect: "16:9", clips: cuts("cam", 150, 60) },
  "b-cuts-300": { aspect: "16:9", clips: cuts("cam", 300, 60) },
  "b-4k264-cuts-050": { aspect: "16:9", clips: cuts("cam4k", 50, 30) },
  "b-hdr-cuts-050": { aspect: "16:9", clips: cuts("phone", 50, 30) },
  // --- Effects, one at a time, 30 s
  "c-vertical-cover": { aspect: "9:16", clips: cuts("cam", 1, 30, { transform: { fit: "cover" } }) },
  "c-vertical-backdrop": { aspect: "9:16", clips: cuts("cam", 1, 30, { backdrop: { blur: 0.5 } }) },
  "c-zoom-keyframes": { aspect: "16:9", clips: cuts("cam", 1, 30, { keyframes: { scale: [{ t: 0, v: 1 }, { t: 30, v: 1.3 }] } }) },
  "c-reframe-pan": {
    aspect: "9:16",
    clips: cuts("cam", 1, 30, { transform: { fit: "cover" }, keyframes: { x: Array.from({ length: 31 }, (_, i) => ({ t: i, v: 540 + 300 * Math.sin(i / 3) })) } }),
  },
  "c-subs-300": { aspect: "16:9", clips: cuts("cam", 1, 60), subtitles: subs(300, 60) },
  "c-pip-logo-music": {
    aspect: "16:9",
    clips: [
      ...cuts("cam", 1, 30),
      { id: "pip", asset: "screen", track: "v2", start: 0, in: 0, out: 30, transform: { scale: 0.35, x: 1500, y: 800 }, audio: { muted: true } },
      { id: "logo", asset: "photo", track: "v3", start: 0, duration: 30, transform: { scale: 0.15, x: 200, y: 150 } },
      { id: "mus", asset: "music", track: "v3", start: 0, in: 0, out: 30, audio: { volume: 0.3 } },
    ],
  },
  "c-dissolves-20": {
    aspect: "16:9",
    clips: cuts("cam", 20, 30).map((c, i) => (i ? { ...c, transitionIn: { type: "dissolve", duration: 0.5 } } : c)),
  },
  // --- A whole vertical edit, as a person makes it: phone footage, cuts by text, b-roll, photo, music, captions
  "d-full-edit": {
    aspect: "9:16",
    clips: [
      ...cuts("phone", 100, 60, { transform: { fit: "cover" } }),
      ...Array.from({ length: 8 }, (_, i) => ({ id: `br${i}`, asset: i % 2 ? "screen" : "cam4k", track: "v2", start: 3 + i * 7, in: i * 5, out: i * 5 + 3, backdrop: { blur: 0.5 }, audio: { muted: true } })),
      { id: "ph", asset: "photo", track: "v2", start: 57, duration: 3, transform: { fit: "cover" } },
      { id: "mus", asset: "music", track: "v3", start: 0, in: 0, out: 60, audio: { volume: 0.25 } },
    ],
    subtitles: subs(150, 60),
  },
  // The same edit from 1080p H.264 footage
  "d-full-edit-1080": {
    aspect: "9:16",
    clips: [
      ...cuts("cam", 100, 60, { transform: { fit: "cover" } }),
      ...Array.from({ length: 8 }, (_, i) => ({ id: `br${i}`, asset: "screen", track: "v2", start: 3 + i * 7, in: i * 5, out: i * 5 + 3, backdrop: { blur: 0.5 }, audio: { muted: true } })),
      { id: "ph", asset: "photo", track: "v2", start: 57, duration: 3, transform: { fit: "cover" } },
      { id: "mus", asset: "music", track: "v3", start: 0, in: 0, out: 60, audio: { volume: 0.25 } },
    ],
    subtitles: subs(150, 60),
  },
  // --- For the interface: a long edit (10 minutes, 300 cuts, 800 captions, b-roll on two more tracks)
  "e-ui-long": {
    aspect: "9:16",
    clips: [
      ...Array.from({ length: 300 }, (_, i) => ({ id: `c${i}`, asset: i % 3 === 2 ? "cam4k" : "cam", track: "v1", start: i * 2, in: (i * 0.37) % 50, out: ((i * 0.37) % 50) + 2, transform: { fit: "cover" } })),
      ...Array.from({ length: 60 }, (_, i) => ({ id: `br${i}`, asset: "screen", track: "v2", start: 4 + i * 10, in: (i * 0.9) % 50, out: ((i * 0.9) % 50) + 3, audio: { muted: true } })),
      ...Array.from({ length: 3 }, (_, i) => ({ id: `mus${i}`, asset: "music", track: "v3", start: i * 180, in: 0, out: 180, audio: { volume: 0.25 } })),
    ],
    subtitles: subs(800, 600),
  },
  "e-ui-small": {
    aspect: "9:16",
    clips: [...cuts("cam", 10, 60, { transform: { fit: "cover" } }), { id: "mus", asset: "music", track: "v3", start: 0, in: 0, out: 60, audio: { volume: 0.25 } }],
    subtitles: subs(20, 60),
  },
};

await mkdir(PROJ, { recursive: true });
// The projects' own `media` folder is the shared one.
await symlink(MEDIA, path.join(PROJ, "media"), "junction").catch(() => {});
for (const [name, s] of Object.entries(S)) {
  const project = {
    name,
    format: { aspect: s.aspect, fps: 30 },
    assets: ASSETS,
    tracks: [
      { id: "v1", name: "Base" },
      { id: "v2", name: "B-roll" },
      { id: "v3", name: "Top" },
    ],
    clips: s.clips,
    subtitles: { items: s.subtitles ?? [] },
    render: { output: `out/${name}.mp4` },
  };
  await writeFile(path.join(PROJ, `${name}.chris`), JSON.stringify(project, null, 1) + "\n");
}
console.log(Object.keys(S).join("\n"));
