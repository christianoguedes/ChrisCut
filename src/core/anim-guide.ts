/**
 * The animation guide of the assistant panel ("Create animation" on the timeline): sections of
 * options the person may mark before asking for an animation. Nothing is
 * required and nothing is a form: the marked options travel with the message
 * (`ChatContext.guide`) and reach the model as an `<animation-guide>` block of
 * hints; what is not marked is the model's to decide.
 *
 * Browser-safe: no Node imports. The labels shown on screen are in
 * `src/i18n/messages/animGuide.ts` (`animGuide.s.<section>`,
 * `animGuide.g.<section>.<group>`, `animGuide.o.<section>.<option>`); the
 * English phrases the model reads are here.
 */

export interface GuideGroup {
  /** Null: the section's only group (no heading). */
  id: string | null;
  /** Several options at once, or one. */
  multi: boolean;
  options: readonly string[];
  /** An option that clears the others of its group when marked (and is cleared by them). */
  exclusive?: string;
  /** Shown, and kept, only while this option of the section is marked. */
  needs?: string;
}
export interface GuideSection {
  id: string;
  groups: readonly GuideGroup[];
}

/** The option that turns the narration on (section `sound`). */
export const NARRATION = "narration";

export const GUIDE_SECTIONS: readonly GuideSection[] = [
  { id: "what", groups: [{ id: null, multi: false, options: ["title", "word", "number", "chart", "list", "compare", "timeline", "diagram", "story", "quote", "cta", "lowerThird", "transition", "logo"] }] },
  { id: "duration", groups: [{ id: null, multi: false, options: ["range", "clip", "s3", "s5", "s10", "s15", "s30"] }] },
  { id: "where", groups: [{ id: null, multi: false, options: ["full", "over", "top", "bottom", "strip", "corner"] }] },
  { id: "style", groups: [{ id: null, multi: true, options: ["d2", "d3", "flat", "cartoon", "handDrawn", "paper", "clay", "isometric", "minimal", "neon", "retro", "type"] }] },
  {
    id: "look",
    groups: [
      { id: "colors", multi: false, options: ["project", "light", "dark", "vivid", "pastel", "mono"] },
      { id: "mood", multi: true, options: ["calm", "dynamic", "fun", "serious", "dramatic", "elegant"] },
    ],
  },
  {
    id: "characters",
    groups: [
      { id: "who", multi: true, exclusive: "none", options: ["none", "person", "mascot", "animal", "robot", "object", "stick"] },
      { id: "count", multi: false, options: ["solo", "two", "group"] },
    ],
  },
  {
    id: "motion",
    groups: [
      { id: "text", multi: true, options: ["wordByWord", "typing", "highlighter", "bounce", "slide"] },
      { id: "data", multi: true, options: ["counter", "bars", "line", "pie", "progress"] },
      { id: "shapes", multi: true, options: ["icon", "pointer", "morph", "confetti", "particles"] },
      { id: "camera", multi: true, options: ["zoomIn", "zoomOut", "orbit", "travel", "shake"] },
    ],
  },
  { id: "text", groups: [{ id: null, multi: false, options: ["none", "keywords", "sentences", "numbers"] }] },
  {
    id: "sound",
    groups: [
      { id: "narration", multi: true, options: [NARRATION] },
      { id: "tone", multi: false, needs: NARRATION, options: ["toneCalm", "toneLively", "toneSerious", "toneCurious", "toneConfident", "toneWhisper"] },
      { id: "sfx", multi: true, options: ["sfx"] },
    ],
  },
];

/** The marked options: section id → option ids, in the catalog's order. Sections with nothing marked are absent. */
export type GuidePicks = Record<string, string[]>;

const sectionOf = (id: string): GuideSection | undefined => GUIDE_SECTIONS.find((s) => s.id === id);
const groupOf = (s: GuideSection, option: string): GuideGroup | undefined => s.groups.find((g) => g.options.includes(option));

/** The picks in catalog order, without what the rules do not allow (unknown ids, two of a single-choice group, a tone without narration). */
function tidy(sectionId: string, marked: readonly string[]): string[] {
  const s = sectionOf(sectionId);
  if (!s) return [];
  const out: string[] = [];
  for (const g of s.groups) {
    if (g.needs && !marked.includes(g.needs)) continue;
    let mine = g.options.filter((o) => marked.includes(o));
    if (g.exclusive && mine.includes(g.exclusive)) mine = [g.exclusive];
    if (!g.multi) mine = mine.slice(0, 1);
    out.push(...mine);
  }
  return out;
}

/** Marks or unmarks an option, by the rules of its group (one or several, the exclusive option, what needs another). */
export function toggleGuide(picks: GuidePicks, sectionId: string, option: string): GuidePicks {
  const s = sectionOf(sectionId);
  const g = s && groupOf(s, option);
  if (!s || !g) return picks;
  const cur = picks[sectionId] ?? [];
  let next: string[];
  if (cur.includes(option)) next = cur.filter((o) => o !== option);
  else {
    // The new option replaces what it cannot live with in its group.
    const clash = (o: string) => g.options.includes(o) && (!g.multi || o === g.exclusive || option === g.exclusive);
    next = [...cur.filter((o) => !clash(o)), option];
  }
  next = tidy(sectionId, next);
  const out = { ...picks };
  if (next.length) out[sectionId] = next;
  else delete out[sectionId];
  return out;
}

/** The picks of a message as received from outside: only what the catalog and its rules allow. */
export function cleanGuide(raw: unknown): GuidePicks {
  const out: GuidePicks = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const s of GUIDE_SECTIONS) {
    const v = (raw as Record<string, unknown>)[s.id];
    if (!Array.isArray(v)) continue;
    const marked = tidy(s.id, v.filter((o): o is string => typeof o === "string"));
    if (marked.length) out[s.id] = marked;
  }
  return out;
}

export const guideIsEmpty = (picks: GuidePicks | undefined): boolean => !picks || !Object.keys(picks).length;
export const guideHasNarration = (picks: GuidePicks | undefined): boolean => !!picks?.sound?.includes(NARRATION);

/** Every marked option as `[section, option]`, in the catalog's order (the tags over the message box). */
export function guideTags(picks: GuidePicks): [section: string, option: string][] {
  return GUIDE_SECTIONS.flatMap((s) => (picks[s.id] ?? []).map((o): [string, string] => [s.id, o]));
}

// ------------------------------------------------------------------ what the model reads

const SECTION_NAMES: Record<string, string> = {
  what: "What it is",
  duration: "Length",
  where: "Where it shows",
  style: "Style",
  look: "Colors and mood",
  characters: "Characters",
  motion: "Motion",
  text: "Text on screen",
};

const PHRASES: Record<string, Record<string, string>> = {
  what: {
    title: "a title or opening",
    word: "a word or phrase in emphasis",
    number: "a number or data point",
    chart: "a chart",
    list: "a list or steps",
    compare: "a comparison (two sides)",
    timeline: "a timeline",
    diagram: "an explanation with a diagram",
    story: "a short story with characters",
    quote: "a quote",
    cta: "a call to action",
    lowerThird: "a name lower third",
    transition: "a transition",
    logo: "a logo sting",
  },
  duration: {
    range: 'the marked range (see "marked range" in the editor block; none there: ask which range)',
    clip: "as long as the selected clip (see the selection in the editor block; none there: ask which clip)",
    s3: "about 3 seconds",
    s5: "about 5 seconds",
    s10: "about 10 seconds",
    s15: "about 15 seconds",
    s30: "about 30 seconds",
  },
  where: {
    full: "full screen (it covers the video)",
    over: "over the video (transparent background)",
    top: "the top half of the frame",
    bottom: "the bottom half of the frame",
    strip: "a strip at the bottom",
    corner: "a corner of the frame",
  },
  style: {
    d2: "2D",
    d3: "3D",
    flat: "flat",
    cartoon: "cartoon",
    handDrawn: "hand-drawn lines",
    paper: "paper cut-out",
    clay: "clay",
    isometric: "isometric",
    minimal: "minimal",
    neon: "neon",
    retro: "retro",
    type: "typography only",
  },
  look: {
    project: "the colors already used in this project",
    light: "light colors",
    dark: "dark colors",
    vivid: "vivid colors",
    pastel: "pastel colors",
    mono: "black and white",
    calm: "calm",
    dynamic: "dynamic",
    fun: "fun",
    serious: "serious",
    dramatic: "dramatic",
    elegant: "elegant",
  },
  characters: {
    none: "no characters",
    person: "a person",
    mascot: "a mascot",
    animal: "an animal",
    robot: "a robot",
    object: "an object with a face",
    stick: "a stick figure",
    solo: "one character",
    two: "two characters",
    group: "a group",
  },
  motion: {
    wordByWord: "text word by word",
    typing: "text being typed",
    highlighter: "a highlighter over the text",
    bounce: "bouncing letters",
    slide: "text sliding in",
    counter: "a number counting up",
    bars: "bars growing",
    line: "a line being drawn",
    pie: "a pie filling",
    progress: "a progress bar",
    icon: "icons popping in",
    pointer: "an arrow or circle pointing at something",
    morph: "one shape turning into another",
    confetti: "confetti",
    particles: "particles",
    zoomIn: "camera pushing in",
    zoomOut: "camera pulling out",
    orbit: "camera turning around in 3D",
    travel: "camera travelling",
    shake: "camera shake",
  },
  text: {
    none: "no text on screen",
    keywords: "key words only",
    sentences: "whole sentences",
    numbers: "numbers only",
  },
  tone: {
    toneCalm: "calm",
    toneLively: "lively",
    toneSerious: "serious",
    toneCurious: "curious",
    toneConfident: "confident",
    toneWhisper: "whispered",
  },
};

/**
 * The `<animation-guide>` block that goes with the message, or "" with nothing
 * marked. It carries its own rules, so they cost nothing in the conversations
 * that never open the guide.
 */
export function guideBlock(picks: GuidePicks | undefined): string {
  if (guideIsEmpty(picks)) return "";
  const p = picks!;
  const lines = ["The person opened the animation guide and marked these options for a new animation. They are hints, not a form: follow them, decide yourself what is not marked, and where the message says otherwise the message wins."];
  for (const s of GUIDE_SECTIONS) {
    if (s.id === "sound" || !p[s.id]?.length) continue;
    lines.push(`- ${SECTION_NAMES[s.id]}: ${p[s.id]!.map((o) => PHRASES[s.id]?.[o] ?? o).join("; ")}`);
  }
  const sound = p.sound ?? [];
  if (sound.includes(NARRATION)) {
    const tone = sound.find((o) => PHRASES.tone?.[o]);
    lines.push(
      `- Narration: an ElevenLabs voice-over${tone ? `, ${PHRASES.tone![tone]} tone` : ""} (the narrate tool). If the message brings no narration text, write it yourself in the script (one short line per beat, in the video's language) and say it is your suggestion. In the script, name the voice you would use (and its tone and pace) and play its sample (the voice_sample tool, free) so the person hears it in the chat before approving. Generate the speech only after the person approves the text: it spends their ElevenLabs credits.`,
    );
  } else lines.push("- Narration: off (no voice-over; do not offer one)");
  if (sound.includes("sfx")) lines.push("- Sound effects: yes");
  lines.push(
    "Before building, show a short script for approval: the beats with their times, what is seen in each, the text on screen and, with narration, the line said in each. Build right away only if the person asked for that. Make it editable in the editor unless they say otherwise (do not ask which), and bind every text on screen to a variable.",
  );
  return `<animation-guide>\n${lines.join("\n")}\n</animation-guide>\n\n`;
}
