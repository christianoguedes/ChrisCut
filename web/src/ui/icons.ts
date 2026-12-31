/**
 * The editor's icon set: outline glyphs on a 24×24 grid, 1.5 stroke in
 * currentColor, round caps and joins, no fill, so the button's color (muted,
 * hover, selected) drives them. Elements ask for one with `data-icon="name"`;
 * `applyIcons()` puts the SVG in. `spark` is the only filled one: the Claude mark.
 */

/** Gear: 8 rounded teeth around a ring, a hole in the middle. */
function gear(): string {
  const teeth = 8;
  const step = (Math.PI * 2) / teeth;
  const pt = (r: number, a: number) => `${(12 + r * Math.cos(a)).toFixed(2)} ${(12 + r * Math.sin(a)).toFixed(2)}`;
  let d = "";
  for (let i = 0; i < teeth; i++) {
    const a = i * step - Math.PI / 2;
    d += `${i ? "L" : "M"}${pt(6.9, a - step * 0.5 + 0.08)} L${pt(9.2, a - step * 0.2)} L${pt(9.2, a + step * 0.2)} L${pt(6.9, a + step * 0.5 - 0.08)} `;
  }
  return `<path d="${d}Z"/><circle cx="12" cy="12" r="2.8"/>`;
}

/** Claude's spark: 8 tapered rays around a small core, filled. */
function spark(): string {
  const rays = 8;
  let d = "";
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2 - Math.PI / 2 + (i % 2 ? 0.1 : 0);
    const len = i % 2 ? 7.6 : 9.6;
    const w = 0.34;
    const p = (r: number, da: number) => `${(12 + r * Math.cos(a + da)).toFixed(2)} ${(12 + r * Math.sin(a + da)).toFixed(2)}`;
    d += `M${p(1.6, -w * 1.6)} L${p(len, -0.04)} L${p(len, 0.04)} L${p(1.6, w * 1.6)} Z `;
  }
  return `<path d="${d}" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="2.3" fill="currentColor" stroke="none"/>`;
}

const PATHS: Record<string, string> = {
  // ----- top bar
  eyedropper: `<path d="m14.5 5.5 4 4"/><path d="M16.8 3.7a2.4 2.4 0 0 1 3.5 3.5l-2.1 2.1-3.5-3.5 2.1-2.1Z"/><path d="m14.7 7.8-9 9-.9 3.4 3.4-.9 9-9"/>`,
  globe: `<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17"/><path d="M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5s1.2-6.2 3.6-8.5Z"/>`,
  undo: `<path d="M9 14.5 4.5 10 9 5.5"/><path d="M4.5 10H14a5 5 0 0 1 0 10h-3"/>`,
  redo: `<path d="m15 14.5 4.5-4.5L15 5.5"/><path d="M19.5 10H10a5 5 0 0 0 0 10h3"/>`,
  portrait: `<rect x="7.25" y="3.5" width="9.5" height="17" rx="2"/><path d="M10.75 17.5h2.5"/>`,
  square: `<rect x="5" y="5" width="14" height="14" rx="2"/>`,
  portrait45: `<rect x="6" y="4" width="12" height="15" rx="2"/>`,
  landscape: `<rect x="3.5" y="7.25" width="17" height="9.5" rx="2"/><path d="M17.5 10.75v2.5"/>`,
  hq: `<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M7 9.5v5M7 12h3M10 9.5v5"/><circle cx="15.2" cy="12" r="2.4"/><path d="m16.6 13.4 1.4 1.4"/>`,
  settings: gear(),
  spark: spark(),
  cloudDown: `<path d="M7.5 18a4.5 4.5 0 0 1-.9-8.9A5.6 5.6 0 0 1 17.4 9.5 4.25 4.25 0 0 1 17 18"/><path d="M12 11.5v8"/><path d="m9.25 16.75 2.75 2.75 2.75-2.75"/>`,
  // Folder with an arrow up and out: export the project.
  exportProject: `<path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l2 2.2h7.4a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/><path d="M12 16.2v-5.4"/><path d="m9.6 13.1 2.4-2.4 2.4 2.4"/>`,
  // Dashed frame with a bolt: quick draft render.
  draft: `<rect x="3" y="5" width="18" height="14" rx="2.5" stroke-dasharray="2.4 2.1"/><path d="M12.9 8.2 9.6 12.6h2.8l-.9 3.2 3.3-4.4H12Z"/>`,
  // Solid frame with play: final render.
  render: `<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10.2 9.3v5.4l4.6-2.7Z"/>`,
  // ----- transport
  toStart: `<path d="M6.5 6v12"/><path d="M17.5 6.5 10 12l7.5 5.5Z"/>`,
  toEnd: `<path d="M17.5 6v12"/><path d="M6.5 6.5 14 12l-7.5 5.5Z"/>`,
  prevFrame: `<path d="m14.5 6.5-5.5 5.5 5.5 5.5"/>`,
  nextFrame: `<path d="m9.5 6.5 5.5 5.5-5.5 5.5"/>`,
  // Fast forward: the preview's speed (web/src/ui/preview-speed.ts).
  fastForward: `<path d="M4 6l6 6-6 6"/><path d="M13 6l6 6-6 6"/>`,
  // Brackets of the marked range (In, Out).
  markIn: `<path d="M15 4H9v16h6"/>`,
  markOut: `<path d="M9 4h6v16H9"/>`,
  play: `<path d="M8 5.6v12.8a.6.6 0 0 0 .9.5l10-6.4a.6.6 0 0 0 0-1L8.9 5.1a.6.6 0 0 0-.9.5Z"/>`,
  pause: `<rect x="7" y="5.5" width="3" height="13" rx=".8"/><rect x="14" y="5.5" width="3" height="13" rx=".8"/>`,
  stop: `<rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/>`,
  keyboard: `<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M9.8 10h.01M13.2 10h.01M16.5 10h.01M8 14h8"/>`,
  // ----- timeline toolbar
  split: `<path d="M12 3.5v17"/><path d="m8.5 9-3 3 3 3M15.5 9l3 3-3 3"/>`,
  flipH: `<path d="M12 2.5v19" stroke-dasharray="2.5 3"/><path d="M9 6 3 12l6 6Z"/><path d="m15 6 6 6-6 6Z" fill="currentColor"/>`,
  flipV: `<path d="M2.5 12h19" stroke-dasharray="2.5 3"/><path d="M6 9l6-6 6 6Z"/><path d="m6 15 6 6 6-6Z" fill="currentColor"/>`,
  reverse: `<path d="M11.5 6 4.5 12l7 6Z"/><path d="m19.5 6-7 6 7 6Z" fill="currentColor"/>`,
  freeze: `<path d="M12 2.5v19M3.8 7.2l16.4 9.6M20.2 7.2 3.8 16.8"/><path d="m9.5 4.5 2.5 2.2 2.5-2.2M9.5 19.5l2.5-2.2 2.5 2.2"/>`,
  select: `<path d="M6 4.5 18 11l-5.2 1.6L10.2 18Z"/>`,
  razor: `<circle cx="6.5" cy="7" r="2.5"/><circle cx="6.5" cy="17" r="2.5"/><path d="M8.6 8.4 19 16M8.6 15.6 19 8"/>`,
  duplicate: `<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>`,
  dissolve: `<rect x="3.5" y="6.5" width="11" height="11" rx="2"/><rect x="9.5" y="6.5" width="11" height="11" rx="2" stroke-dasharray="1.8 1.8"/>`,
  trash: `<path d="M4.5 7h15"/><path d="M9.5 7V5.5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V7"/><path d="M6.5 7l.8 11.2a2 2 0 0 0 2 1.8h5.4a2 2 0 0 0 2-1.8L17.5 7"/>`,
  magnet: `<path d="M6 4.5v7a6 6 0 0 0 12 0v-7"/><path d="M6 8.5h3.5M14.5 8.5H18"/><path d="M9.5 4.5v7a2.5 2.5 0 0 0 5 0v-7"/>`,
  addTrack: `<rect x="3.5" y="5.5" width="17" height="5" rx="1.5"/><path d="M3.5 15.5h8M3.5 18.5h5"/><path d="M17 13.5v6M14 16.5h6"/>`,
  caption: `<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M10.5 10.3a2.2 2.2 0 1 0 0 3.4M17 10.3a2.2 2.2 0 1 0 0 3.4"/>`,
  zoomIn: `<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 4.5 4.5M10.5 8v5M8 10.5h5"/>`,
  zoomOut: `<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 4.5 4.5M8 10.5h5"/>`,
  fit: `<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/>`,
  // ----- track header
  copy: `<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>`,
  paste: `<rect x="7" y="4" width="10" height="4" rx="1"/><path d="M8.5 6H6.5a1.5 1.5 0 0 0-1.5 1.5v11A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-11A1.5 1.5 0 0 0 17.5 6h-2"/>`,
  eye: `<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>`,
  eyeOff: `<path d="M9.9 5.8A9.6 9.6 0 0 1 12 5.5C18 5.5 21.5 12 21.5 12a16 16 0 0 1-2.6 3.4M6.4 7.3C3.9 9 2.5 12 2.5 12S6 18.5 12 18.5a9.3 9.3 0 0 0 4.4-1.1"/><path d="M4 4l16 16"/>`,
  volume: `<path d="M4.5 9.5v5h3.2l4.8 4V5.5l-4.8 4Z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18.2 6.5a7.7 7.7 0 0 1 0 11"/>`,
  mute: `<path d="M4.5 9.5v5h3.2l4.8 4V5.5l-4.8 4Z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>`,
  lock: `<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/>`,
  unlock: `<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 6.8-1.2"/>`,
  up: `<path d="m6.5 14.5 5.5-5.5 5.5 5.5"/>`,
  down: `<path d="m6.5 9.5 5.5 5.5 5.5-5.5"/>`,
  right: `<path d="m9.5 6.5 5.5 5.5-5.5 5.5"/>`,
  left: `<path d="m14.5 6.5-5.5 5.5 5.5 5.5"/>`,
  close: `<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>`,
  link: `<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>`,
  unlink: `<path d="M13.5 6.2l.4-.4a4 4 0 0 1 5.7 5.7l-1.8 1.8"/><path d="M10.5 17.8l-.4.4a4 4 0 0 1-5.7-5.7l1.8-1.8"/><path d="M8.5 3.5v2.5M3.5 8.5H6M15.5 20.5V18M20.5 15.5H18"/>`,
  attach: `<path d="M19.5 11.5l-7.1 7.1a4.5 4.5 0 0 1-6.4-6.4l7.6-7.6a3 3 0 0 1 4.2 4.2l-7.4 7.4a1.5 1.5 0 0 1-2.1-2.1l6.8-6.8"/>`,
  send: `<path d="M12 19V5.5M6.5 11 12 5.5l5.5 5.5"/>`,
  history: `<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3.5 4.5V9H8"/><path d="M12 7.5V12l3 2"/>`,
  ask: `<path d="M5.5 5.5h13a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2H11l-4.5 3.5V17H5.5a2 2 0 0 1-2-2V7.5a2 2 0 0 1 2-2Z"/><path d="M8 11.2h.01M12 11.2h.01M16 11.2h.01"/>`,
  newChat: `<path d="M12 20.5H6.5a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3V12"/><path d="M18 15v6M15 18h6"/>`,
  laneHeight: `<rect x="4" y="4.5" width="16" height="6" rx="1.5"/><rect x="4" y="13.5" width="16" height="6" rx="1.5"/><path d="M7 7.5h6M7 16.5h4"/>`,
  info: `<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><circle cx="12" cy="7.8" r=".6" fill="currentColor"/>`,
  sliders: `<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>`,
  // ----- media kinds and files
  video: `<rect x="3" y="6" width="13" height="12" rx="2.5"/><path d="m16 10.5 5-3v9l-5-3"/>`,
  image: `<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.7"/><path d="m4 17.5 5-4.5 3.5 3 3-2.5 4.5 4"/>`,
  audio: `<path d="M9 17.5V6l10-2v11.5"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/>`,
  transcript: `<path d="M6.5 3.5h7.5l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5h-10.5A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5Z"/><path d="M13.5 3.5V8h5M8.5 12h7M8.5 15.5h5"/>`,
  customSize: `<rect x="4" y="6" width="16" height="12" rx="2" stroke-dasharray="3 2.2"/><path d="M8.5 12h7M13.5 10l2 2-2 2M10.5 10l-2 2 2 2"/>`,
  credits: `<circle cx="12" cy="12" r="8.5"/><path d="M14.6 9.4a3.6 3.6 0 1 0 0 5.2"/>`,
  folder: `<path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l2 2.2h7.4a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/>`,
  folderUp: `<path d="M12 19V8M7.5 12.5 12 8l4.5 4.5"/><path d="M5 4.5h14"/>`,
  archive: `<rect x="4" y="3.5" width="16" height="17" rx="2.5"/><path d="M12 3.5v2M12 7.5v2M12 11.5v2"/><rect x="10.3" y="14" width="3.4" height="3.5" rx=".8"/>`,
  // ----- states and keyframes
  check: `<path d="m5 12.5 4.5 4.5L19 7.5"/>`,
  warning: `<path d="M10.3 4.6 2.9 17.5a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.6a2 2 0 0 0-3.4 0Z"/><path d="M12 9.5v4M12 17h.01"/>`,
  stopwatch: `<circle cx="12" cy="13.5" r="7"/><path d="M12 13.5V10M10 3h4M18.2 6.8l1.3-1.3"/>`,
  keyframe: `<path d="M12 4.5 19.5 12 12 19.5 4.5 12Z"/>`,
  keyPrev: `<path d="m11 7.5-4.5 4.5 4.5 4.5"/><path d="M15.5 9 18.5 12 15.5 15 12.5 12Z"/>`,
  keyNext: `<path d="m13 7.5 4.5 4.5-4.5 4.5"/><path d="M8.5 9 11.5 12 8.5 15 5.5 12Z"/>`,
  fadeIn: `<path d="M4 18.5 20 5.5v13Z"/>`,
  fadeOut: `<path d="M20 18.5 4 5.5v13Z"/>`,
  motion: `<circle cx="15" cy="12" r="5"/><path d="M3.5 9h4.5M2.5 12h5.5M3.5 15h4.5"/>`,
  refresh: `<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/>`,
  cloud: `<path d="M7.5 18.5a4.5 4.5 0 0 1-.9-8.9A5.6 5.6 0 0 1 17.4 10a4.25 4.25 0 0 1-.4 8.5Z"/>`,
  laptop: `<rect x="5" y="5.5" width="14" height="9.5" rx="1.5"/><path d="M3 18.5h18"/>`,
  download: `<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M4.5 19.5h15"/>`,
  upload: `<path d="M12 15.5v-11M7.5 9 12 4.5 16.5 9"/><path d="M4.5 19.5h15"/>`,
  dot: `<circle cx="12" cy="12" r="3" fill="currentColor"/>`,
  plus: `<path d="M12 5.5v13M5.5 12h13"/>`,
  window: `<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 8.5h17"/>`,
  dock: `<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M13.5 4.5v15"/>`,
  code: `<path d="m8.5 7.5-5 4.5 5 4.5M15.5 7.5l5 4.5-5 4.5M13.6 4.5l-3.2 15"/>`,
  // ----- caption line modes and "my default" style
  lineOne: `<path d="M4 12h16"/><path d="M4 7.5h16M4 16.5h16" opacity=".25"/>`,
  lineTwo: `<path d="M4 9.5h16M6.5 14.5h11"/><path d="M4 19h16" opacity=".25"/>`,
  lineWord: `<rect x="7" y="8.5" width="10" height="7" rx="1.6"/><path d="M3.5 12h1.5M19 12h1.5" opacity=".35"/>`,
  // ----- caption text toggles
  bold: `<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7Z"/><path d="M7 12h7a3.5 3.5 0 0 1 0 7H7Z"/>`,
  italic: `<path d="M10 5h8M6 19h8M15 5 9 19"/>`,
  caseUpper: `<path d="m3 17 4-10 4 10M4.4 13.5h5.2"/><path d="M14 7h4a2.5 2.5 0 0 1 0 5h-4Zm0 5h4.5a2.5 2.5 0 0 1 0 5H14Z"/>`,
  textShadow: `<path d="M8.5 8.5h11M14 8.5v12" opacity=".35" stroke-width="2.4"/><path d="M4.5 4.5h11M10 4.5v12"/>`,
  search: `<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 4.5 4.5"/>`,
  pencil: `<path d="M4.5 19.5 5.3 16 15.8 5.5a1.8 1.8 0 0 1 2.6 0l.1.1a1.8 1.8 0 0 1 0 2.6L8 18.7l-3.5.8Z"/><path d="m14 7.3 2.7 2.7"/>`,
  enter: `<path d="M19 5.5v6.5a2 2 0 0 1-2 2H6"/><path d="m9.5 10.5-3.5 3.5 3.5 3.5"/>`,
  star: `<path d="m12 3.8 2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8L12 3.8Z"/>`,
  bookmark: `<path d="M7 3.5h10a1.5 1.5 0 0 1 1.5 1.5v15.5L12 16.5l-6.5 4V5A1.5 1.5 0 0 1 7 3.5Z"/><path d="M9.5 8.5h5"/>`,
  cpu: `<rect x="6.5" y="6.5" width="11" height="11" rx="1.8"/><rect x="9.8" y="9.8" width="4.4" height="4.4" rx=".6"/><path d="M9.5 3.8v2.7M14.5 3.8v2.7M9.5 17.5v2.7M14.5 17.5v2.7M3.8 9.5h2.7M3.8 14.5h2.7M17.5 9.5h2.7M17.5 14.5h2.7"/>`,
  gpu: `<rect x="2.5" y="6" width="19" height="10.5" rx="1.8"/><circle cx="9" cy="11.25" r="2.7"/><circle cx="16" cy="11.25" r="2.7"/><path d="M5.5 16.5v2.7M8.5 16.5v2.7M11.5 16.5v2.7"/>`,
  gauge: `<path d="M4.6 17.5a8.5 8.5 0 1 1 14.8 0"/><path d="M12 14.2l3.6-4.4"/><circle cx="12" cy="14.5" r="1.3"/>`,
  balance: `<path d="M12 4.5v14.5M8 19h8M5.5 7.5h13"/><path d="M5.5 7.5 3 13h5ZM18.5 7.5 16 13h5Z"/>`,
  // ----- Text mode (docs/TEXT-JOURNEY.md)
  layers: `<path d="M12 4.5 20 8.8l-8 4.3-8-4.3Z"/><path d="m4 13.2 8 4.3 8-4.3"/>`,
  alignLeft: `<path d="M4.5 6.5h15M4.5 10.5h9M4.5 14.5h15M4.5 18.5h9"/>`,
  alignCenter: `<path d="M4.5 6.5h15M7.5 10.5h9M4.5 14.5h15M7.5 18.5h9"/>`,
  alignRight: `<path d="M4.5 6.5h15M10.5 10.5h9M4.5 14.5h15M10.5 18.5h9"/>`,
  textLines: `<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M7 9.5h10M7 12.5h10M7 15.5h6"/>`,
  arrowLeft: `<path d="M19 12H5.5"/><path d="m11 6.5-5.5 5.5 5.5 5.5"/>`,
  arrowRight: `<path d="M5 12h13.5"/><path d="m13 6.5 5.5 5.5-5.5 5.5"/>`,
  // Four arrows: move in any direction.
  move: `<path d="M12 3.5v17M3.5 12h17"/><path d="m9.5 6 2.5-2.5L14.5 6M9.5 18l2.5 2.5 2.5-2.5M6 9.5 3.5 12 6 14.5M18 9.5l2.5 2.5-2.5 2.5"/>`,
  // Six dots: a drag handle.
  grip: `<path d="M9 6.5h.01M15 6.5h.01M9 12h.01M15 12h.01M9 17.5h.01M15 17.5h.01" stroke-width="2.6"/>`,
  // Cut suggestions (never the spark, which is only the assistant).
  bulb: `<path d="M9.5 18h5M10.5 20.5h3"/><path d="M12 3.5a5.5 5.5 0 0 0-3.3 9.9c.5.4.8 1 .8 1.6V15.5h5V15c0-.6.3-1.2.8-1.6A5.5 5.5 0 0 0 12 3.5Z"/>`,
  wand: `<path d="m4.5 19.5 10-10"/><path d="m13 8 3 3"/><path d="M18 3.5v3M16.5 5h3M19.5 10.5v2M18.5 11.5h2M9.5 3.5v2M8.5 4.5h2"/>`,
  // Counter-clockwise arrow: put back what was cut.
  restore: `<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5v4h4"/>`,
  // Up and down chevrons: all the tracks.
  tracks: `<path d="m8 9.5 4-4 4 4M8 14.5l4 4 4-4"/>`,
  // The opposite of split: two pieces brought together.
  join: `<path d="M12 4.5v15"/><path d="M3.5 12h5.5M20.5 12H15"/><path d="m6.5 9 3 3-3 3M17.5 9l-3 3 3 3"/>`,
  film: `<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M8 3.5v17M16 3.5v17M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4"/>`,
  // ----- auto reframe: a crosshair (the camera follows a person)
  target: `<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1.6"/><path d="M12 2.5V6M12 18v3.5M2.5 12H6M18 12h3.5"/>`,
  // ----- clip inspector tabs (quick tiles and effect lines)
  crop: `<path d="M6.5 3v14.5H21"/><path d="M3 6.5h14.5V21"/>`,
  person: `<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>`,
  palette: `<path d="M12 4a8 8 0 1 0 0 16c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.8-1.7 1.8-1.7h1.9A3.5 3.5 0 0 0 20 10.7C20 7 16.4 4 12 4Z"/><circle cx="8" cy="11.2" r=".9"/><circle cx="10.8" cy="7.9" r=".9"/><circle cx="15" cy="8.4" r=".9"/>`,
  drop: `<path d="M12 3.5c3.8 4.6 5.8 7.7 5.8 10.6a5.8 5.8 0 0 1-11.6 0c0-2.9 2-6 5.8-10.6Z"/>`,
  waves: `<path d="M4 14v-4M8 17V7M12 14.5v-5M16 16V8M20 13.5v-3"/>`,
  // An outline sparkle (effects, "Improve voice"): the filled spark stays the assistant's.
  sparkle: `<path d="M11 4c.6 4.2 2 5.6 6.2 6.2-4.2.6-5.6 2-6.2 6.2-.6-4.2-2-5.6-6.2-6.2C9 9.6 10.4 8.2 11 4Z"/><path d="M18 15v4.5M15.75 17.25h4.5"/>`,
  // ----- frame markup (web/src/ui/markup/)
  markFrame: `<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M7.5 14.5c1.8-4.5 3-.5 4.6-3.6s2.2.8 4.4-.4"/>`,
  expand: `<path d="M14 4.5h5.5V10"/><path d="m19.5 4.5-6.5 6.5"/><path d="M10 19.5H4.5V14"/><path d="m4.5 19.5 6.5-6.5"/>`,
  shrink: `<path d="M19.5 10H14V4.5"/><path d="m14 10 6.5-6.5"/><path d="M4.5 14H10v5.5"/><path d="m10 14-6.5 6.5"/>`,
  shapeArrow: `<path d="M5 19 19 5"/><path d="M10 5h9v9"/>`,
  shapeLine: `<path d="M5 19 19 5"/>`,
  shapeRect: `<rect x="4" y="6" width="16" height="12" rx="1"/>`,
  shapeEllipse: `<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>`,
  highlighter: `<path d="m9 14 6-9 4 3-6 9-4 1Z"/><path d="M4 20h9"/>`,
  textTool: `<path d="M5 6h14"/><path d="M12 6v13"/><path d="M9 19h6"/>`,
};

// Names the Text workspace spec uses for drawings the set already has.
PATHS.chevronRight = PATHS.right;
PATHS.chevronDown = PATHS.down;
PATHS.warn = PATHS.warning;
PATHS.chip = PATHS.cpu;
PATHS.speaker = PATHS.volume;

export const ICON_NAMES = Object.keys(PATHS);

export function icon(name: string, size = 18): string {
  const body = PATHS[name] ?? "";
  return `<svg class="ico" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

/** Fills every `[data-icon]` element under `root` with its SVG. */
export function applyIcons(root: ParentNode = document): void {
  for (const el of root.querySelectorAll<HTMLElement>("[data-icon]")) el.innerHTML = icon(el.dataset.icon!);
}

/** Changes the icon of one element (e.g. play ↔ pause). */
export function setIcon(el: HTMLElement, name: string): void {
  if (el.dataset.icon === name) return;
  el.dataset.icon = name;
  el.innerHTML = icon(name);
}

/**
 * An icon button: the icon, a tooltip (`tip`, plus the shortcut `key`) and the
 * same text as its accessible name. `cls` adds classes ("sm", "flat", "on"…).
 */
export function iconButton(
  name: string,
  tip: string,
  onclick?: (e: MouseEvent) => void,
  o: { cls?: string; key?: string; disabled?: boolean; label?: string; data?: Record<string, string> } = {},
): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `ib${o.cls ? ` ${o.cls}` : ""}`;
  b.dataset.icon = name;
  b.innerHTML = icon(name);
  b.dataset.tip = tip;
  if (o.key) b.dataset.key = o.key;
  b.setAttribute("aria-label", o.label ?? tip.split("\n")[0]);
  if (o.disabled) b.disabled = true;
  Object.assign(b.dataset, o.data);
  if (onclick) b.onclick = onclick;
  return b;
}

/** A small inline icon (for labels and badges). */
export function inlineIcon(name: string, size = 14, tip?: string): HTMLSpanElement {
  const s = document.createElement("span");
  s.className = "ii";
  s.innerHTML = icon(name, size);
  if (tip) s.dataset.tip = tip;
  return s;
}

/** A small ⓘ that explains something in its tooltip (instead of a paragraph of hint text). */
export function info(tip: string): HTMLSpanElement {
  const s = inlineIcon("info", 13, tip);
  s.className = "ii info";
  s.tabIndex = 0;
  s.setAttribute("aria-label", tip);
  return s;
}
