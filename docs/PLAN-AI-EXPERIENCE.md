# Plan: a better assistant (skills by flow, creativity, dynamic options, a memory that learns)

Status: **done.** Every phase (0.4 to 7) is in the code; what follows is kept as the record of the decisions and of how each part was meant. `docs/ARCHITECTURE.md` ("The assistant: skills, memory, learning") describes what was built.

What differs from the text below, and why:

- **1.2, the prompt's length.** The acceptance "the system prompt with the base skill is shorter than before" cannot hold: the base skill alone is about 14,800 characters. Measured on the sample project: 78,454 characters before, 86,317 after with the base skill, about 71,500 without it. `test/chat-flow.test.ts` asserts the part that can hold: the prompt without the base skill is at least 3,000 characters shorter than it was.
- **1.2b, the animation rule.** Done. The second bullet it names ("Texts editable per clip (variables)…") had already left the system prompt in 1.2 (the how is in the engine's skill), so the rule went in as a short bullet of its own that points at the skill, next to the one about simple animations. The `<animation-guide>` block ends with "bind every text on screen to a variable".
- **1.3, the 60,000-character budget** (66,000 since the audio skill gained level volume, sound effects and music made to order: `FLOW_SKILLS_BUDGET`)**.** A skill block that does not fit is left out and named in a "Read these too with read_skill: …" line, and the blocks after it that do fit still go (the text says "drop from the end"). With the Auto edit card this is what happens to `chriscut-subtitles` when the auto edit and footage skills (and audio) are already in the message.
- **2.3, `optionsFromLast`.** It takes the custom options that exist and show in the project (`custom: AutoEditCustom[]`), not their ids (`customIds`): the options it returns need their label and meaning. The card's marks are written to `learning.json` 300 ms after the last click (and on the way out of the page), not on every click.
- **3, two fixes to the skills** (a sentence wrong against the code, said in the commit title): two facts that were only in the system prompt moved to `chriscut-subtitles`.
- **5.5, the cap of 24 custom options.** The tool answers the assistant in English with the way out; the card's "＋" answers in the person's language (`autoEdit.chipsFull`, HTTP 409).
- **7, the guide.** No screenshots: the guide's pages have none of the Auto edit card or of the memories and the repository has no tooling to make them.
- **Terms.** `assets/terms/terms.txt` has the sentence about the automatic request after a conversation; the public site (`chriscut-site`: `terms.html`, `privacy.html`) needs the same one.

The original instruction to the agent that wrote the code: read all of it before the first change, then do the phases in order: each one ends with the repository green (`npm run typecheck`, `npm test`).

Decisions already taken with the user (do not reopen them):

| Subject | Decision |
|---|---|
| A base skill | Yes: `chriscut`, always in the assistant's instructions (never read with `read_skill` in normal use). |
| The other skills | Stay, complete and independent. A flow that already knows the subject (Auto edit button, Create animation, the Text screen) **injects** the specialist skill into the message, so the assistant does not spend a call reading it. |
| New specialist skills | `chriscut-framing`, `chriscut-audio`, `chriscut-footage`. |
| Creativity | Four levels on the Auto edit card. Default 2. The card always opens on the **last level the person used** (in any project). It is a prompt level, not a model temperature: the assistants' CLIs expose no temperature. |
| The marked options | The card opens with the options that were marked in the **last auto edit, in any project**, the same way as the creativity level. A new project no longer starts from the factory marks. |
| Memory | The assistant saves by itself, without asking. Every save shows in the chat as a card (undo, move to the other memory). Every use shows as "Memory applied". |
| Options (chips) | Dynamic: placed in the main row or behind "more…" by the person's use, hidden when they cannot apply, and new ones created **by the assistant by itself** (they appear without a confirmation; the person removes one with its ✕). |
| Auto reframe by the assistant | **Already built and finished** in the branch `claude/assistant-auto-reframe` (tools `reframe_people`, `auto_reframe`, "Who speaks"; last commit `7249f67`), not yet in `main` when this plan was written. Do not build it again: see phase 0. The skills of this branch were checked against that branch's final tool descriptions. |

---

## 0. Before anything

### 0.1 What is already in this branch

Written by the planning session, tested by `test/agent-skills.test.ts` (13 tests pass):

| File | State |
|---|---|
| `assets/agent-skills/chriscut/SKILL.md` | new: the base skill (routing table, when to use each feature, creativity in ordinary requests, **the memory rules**) |
| `assets/agent-skills/chriscut/references/styles.md` | new: nine styles (`reels`, `talking_head`, `interview`, `institutional`, `documentary`, `vlog`, `tutorial`, `event`, `promo`) |
| `assets/agent-skills/chriscut-framing/SKILL.md` | new |
| `assets/agent-skills/chriscut-audio/SKILL.md` | new |
| `assets/agent-skills/chriscut-footage/SKILL.md` | new |
| `assets/agent-skills/chriscut-auto-edit/SKILL.md` | rewritten: creativity levels, style, concept, learning, options it creates, auto reframe |
| `assets/agent-skills/chriscut-subtitles/SKILL.md` | one section added: "Which look for which video" |
| `test/agent-skills.test.ts`, `test/agents.test.ts` | skill lists updated; one new test for the new skills |

The skills already name things this plan builds: the tools `remember`, `forget`, `memory_applied`, `save_auto_edit_chip`; the `refinements` field of `auto_edit_progress`; the blocks `<since-last-turn>`, `<memory-candidates>`, `<skill>`; the `<auto-edit>` lines `creativity:`, `style=`, `custom`, `recent requests:`. Each of them is written as "when you have it / when the block has it", with a fallback, so the skills are correct today and become fully used as the phases land. **Use exactly these names.** If you must change one, change it in every skill and in the tests in the same commit.

Do not rewrite the skills. You may fix a sentence that turns out wrong against the code you write; say so in the commit title.

### 0.2 Merge order with the auto reframe branch

`claude/assistant-auto-reframe` changes `assets/agent-skills/chriscut-auto-edit/SKILL.md`, `src/core/capabilities.ts` and `test/agent-skills.test.ts`, which this branch changes too.

1. Wait until that branch is in `main` (ask the user if it is not), then merge `main` into this branch.
2. Conflict in `chriscut-auto-edit/SKILL.md`: **keep this branch's file whole.** It already contains that branch's rules (section `## Auto reframe`, with `follow: "speaker"`, `spread: 4`, `sure: false`, `<speaker-check>`, and "Every auto reframe is validated" inside `### 7. Check`), so its test assertions pass.
3. Conflict in `test/agent-skills.test.ts`: keep both sides' assertions (their lines about `reframe_people` / `auto_reframe` / `## Auto reframe`, and this branch's lists and new test).
4. `src/core/capabilities.ts`: take theirs; then, in the `reframe` entry, set `skill: "chriscut-framing"`.
5. Run `npx vitest run test/agent-skills.test.ts test/capabilities.test.ts`.

### 0.3 Rules of this repository you must not forget

Read `CLAUDE.md` at the root. The ones this plan touches all the time:

- `src/core/*.ts` named there (and every new pure file of this plan) import **no Node module**: the interface reuses them.
- Every text the person reads comes from `t()` with the four languages (en, pt, es, zh) in `src/i18n/messages/<area>.ts`. Prompts, tool descriptions and skills are English.
- **No text clutter in the interface**: tooltips (`data-tip`), icons, small marks. No explanatory sentences on screen.
- Every new `editor` tool goes in the capability catalog (`src/core/capabilities.ts`), or `test/capabilities.test.ts` fails.
- Tests never call a real assistant, a real ElevenLabs or a real model: `test/fake-agent.ts`, `test/fake-acp-agent.mjs`, `test/tool-caller.ts`.
- Files and folders the app creates are named with `folderName(kind)` / `localizedPath(parent, kind)`.
- A change to what leaves the computer needs `assets/terms/terms.txt` updated (phase 4.4 does).
- Do not bump `DOC_VERSION`: nothing in this plan changes the project file's schema.

### 0.4 The shared store: `learning.json`

Phases 2 to 5 all need a small per-user store that is not the project file and not `settings.json`. Build it first.

**New file `src/core/learning.ts`** (pure, no Node): the shape and the pure functions over it.

```ts
/** What ChrisCut learns about how the person works. One file per user, next to settings.json. */
export interface Learning {
  version: 1;
  /** Auto edit: the last creativity level used (1–4) and the last style id ("auto" or an id of AUTO_EDIT_STYLES). */
  autoEdit: {
    creativity: 1 | 2 | 3 | 4;
    style: string;
    /** The options as the person left them the last time, in any project (phase 2.3). Absent until they touch the card. */
    last?: LastOptions;
    /** One entry per auto edit sent from the card, newest last, at most 30. */
    runs: LearnedRun[];
    /** Options created by the assistant or the person. At most 24. */
    chips: CustomChip[];
  };
  /** What is known about each memory item: key `${scope}:${id}` for global, `${projectFile}:${id}` for a project's. */
  memory: Record<string, MemoryMeta>;
  /** Preferences saved in ONE project that may be general: shown to the assistant in other projects. At most 40. */
  candidates: MemoryCandidate[];
}

export interface LastOptions {
  on: string[];               // ids of the options that are on: built-in toggle ids and custom chip ids ("duration" is NOT here)
  duration: number | null;    // the target length when the Duration chip is on
  seconds: number;            // the last length typed, kept while the chip is off
  /** The format the "reframe" option pointed at when it was marked; it is only marked again in a project with the same target. */
  reframeTarget?: "9:16" | "16:9";
  more: boolean;              // the "more…" row was open
}

export interface LearnedRun {
  at: number;                 // ms
  project: string;            // absolute path of the project file
  on: string[];               // ids of the options that were on (built-in ids and custom chip ids)
  shown: string[];            // ids of the options the card showed (after hiding the ones that could not apply)
  text: string;               // what the person typed, at most 300 characters ("" when nothing)
  creativity: 1 | 2 | 3 | 4;
  style: string;
  refinements: string[];      // labels of the refinement buttons pressed after it, at most 10
  undone?: boolean;           // "Undo auto edit" was pressed
}

export interface CustomChip {
  id: string;                 // "x" + 6 base36 characters
  label: string;              // interface language, 2–40 characters
  meaning: string;            // English, for the <auto-edit> block, 10–300 characters
  scope: "global" | "project";
  project?: string;           // absolute project file path, when scope is "project"
  by: "assistant" | "person";
  at: number;
}

export interface MemoryMeta {
  kind: MemoryKind;
  evidence: "stated" | "corrected" | "repeated" | "inferred";
  at: number;                 // created
  applied: number;            // times memory_applied named it
  lastApplied?: number;
}
export type MemoryKind = "style" | "workflow" | "people" | "brand" | "voice" | "avoid" | "decision";

export interface MemoryCandidate {
  id: string;                 // "c" + 6 base36 characters
  text: string;
  kind: MemoryKind;
  projects: string[];         // project files it was saved in (1 or more)
  at: number;
}

export const LEARNING_DEFAULT: Learning = { version: 1, autoEdit: { creativity: 2, style: "auto", runs: [], chips: [] }, memory: {}, candidates: [] };
```

Also in that file: `LearningSchema` (zod, every array with `.max()` and `.catch(default)` so a broken file starts over field by field), and the pure helpers the phases name (`rankChips`, `candidateLines`, …: each phase says which).

**New file `src/server/learning.ts`** (Node):

```ts
export class LearningStore {
  constructor(private readonly file: () => string) {}      // path.join(path.dirname(settings.file), "learning.json")
  async read(): Promise<Learning>;                           // missing or invalid → LEARNING_DEFAULT (never throws)
  /** Read-modify-write, serialised (one promise chain: two tools in the same turn must not lose each other's write). Atomic: write `<file>.<pid>.tmp`, then rename. */
  async update(fn: (l: Learning) => Learning | void): Promise<Learning>;
}
```

Routes in `src/server/server.ts` (next to `/api/memory`):

- `GET /api/learning` → the whole `Learning` (the card needs creativity, style, runs, chips).
- `PATCH /api/learning/auto-edit` body `{ creativity?, style?, last? }` → validated (`last` with the `LastOptions` zod schema: `on` at most 60 ids of at most 40 characters), saved, returns `Learning`.
- `DELETE /api/learning/chips/:id` → removes a custom chip, returns `Learning`.
- After every write, `broadcast({ type: "learning" })`; add `| { type: "learning" }` to `ServerEvent` in `src/server/types.ts`.

`web/src/api.ts`: `learning()`, `setAutoEditPrefs(p)`, `removeChip(id)`.

Tests: `test/learning.test.ts` — default when the file is missing; a broken file starts over; two `update` calls at once both land; the caps (31st run drops the oldest; 25th chip is refused with an error message).

The file holds only what the person did inside the app; it is in the settings folder, so `test/setup-env.ts` already isolates it per worker (check that it does: the path comes from `settings.file`).

---

## Phase 1. Skills by flow

Goal: the base skill is in every conversation; the specialist skill of a flow arrives inside the message; the fixed prompt stops repeating what skills say.

### 1.1 The base skill in the system prompt

File: `src/server/chat.ts`, function `systemPrompt`.

1. Add to `SkillsHost` (same file) `base(): string` — the text of `chriscut/SKILL.md` **without its front matter**. Implement it where the host is built (`src/server/server.ts`, search `skills:`): `readFileSync(path.join(BUILTIN_SKILLS, "chriscut", "SKILL.md"), "utf8")` with the `---…---` block removed; cache it in a variable (the file does not change while the app runs).
2. In `systemPrompt`, right after the `## The project` list and before `enginesSection`, insert the base skill's text, with its `# ChrisCut: the base skill` title turned into `## The base skill (chriscut)` (replace only the first line).
3. In `skillsSection`, delete the bullets that only say "read X first" for subjects the base skill's routing table now covers (subtitles, auto edit, 3D). Keep: the first paragraph (how `list_skills` / `read_skill` work), the "editable or adjusted by the AI" bullet, and the HyperFrames and Remotion bullets (they also say which official commands not to run). Add one sentence: `A skill that arrives inside your message as a <skill name="…"> block is already read: do not read it again.`
4. `test/agent-skills.test.ts` and `test/auto-edit.test.ts` assert sentences of the prompt (`"read \`chriscut-auto-edit\` first"`, see lines 441–453 and 622 of `test/auto-edit.test.ts`). Update them to the new wording: the prompt must contain `## The base skill (chriscut)` and, in it, `chriscut-auto-edit`.

Engine rule: the base skill names no engine that may be off (the test `not.toMatch(/remotion/i)` guards it).

### 1.2 Trim the fixed prompt

The section `## HyperFrames animations` of `systemPrompt` repeats `chriscut-hyperframes` (sound, narration, variables) and `chriscut-subtitles` (the animated subtitles bullet, the dissolve bullet is in the manual). Reduce the section to these four bullets and delete the rest:

- where to create an animation (the path line, as it is);
- `hyperframes lint` / `snapshot`, then `add_hyperframes`; transparent background;
- "Libraries, sound, narration and per-clip texts: `chriscut-hyperframes` (read it before writing an animation).";
- nothing else.

Before deleting each bullet, open `assets/agent-skills/chriscut-hyperframes/SKILL.md` and `chriscut-subtitles/SKILL.md` and check that the same facts are there (sections "Sound inside the animation", "Narration (voice-over)", "Per-clip texts (variables)", "The subtitle model"). If a fact is only in the prompt, move the sentence into the skill instead of losing it.

Reduce `## Transcription and automatic cuts` and `## Subtitles and script (edit by text)` to: the two-line "TEXT is not CUT" rule, "ask before inserting or cutting", and "read `chriscut-subtitles`". The cut levels sentence stays (it interpolates `PAUSE_CUT_DEFAULT` and `LEVEL_KINDS`, and `test/chat-text.test.ts` may assert it: run it).

Replace the `## Memories` section's instruction paragraph by: `The rules for saving and applying memories are in the base skill above ("Memories"). The files: global ${mf.global}; this project's ${mf.project}.` Keep the two `<global-memory>` / `<project-memory>` blocks.

Do **not** touch the project file manual at the end of the prompt.

Acceptance: `systemPrompt` output is shorter than before by at least 3,000 characters with the base skill included (write that as a test in `test/chat.test.ts`: build the prompt through `test/tool-caller.ts` `prompt()` and compare its length against a constant you measure before the change and note in a comment).

### 1.2b Animations: simple pieces editable, texts as variables (the user's rule)

The user found the assistant writing animation texts as fixed HTML and asking "editable or adjusted by the AI?" for trivial pieces. Two rules, already written in `chriscut-hyperframes` and `chriscut-remotion` ("First: how it will be adjusted", "Texts are variables" / "Per-clip texts (variables)") and in the base skill's feature table, and guarded by `test/agent-skills.test.ts` ("the animation skills make simple pieces editable…"):

1. **Text on screen is a variable whenever it can be**, not only when a second use is expected. Literal only when it cannot be bound (text drawn by code, part of the artwork).
2. **Simple animations (a banner or strip with text, lower third, title, label, dialog box / speech bubble, quote card, callout, simple end card) are always made editable in the editor, without the question.** The question stays only for complex one-off effects.

The fixed prompt in `src/server/chat.ts` still says the old thing and outweighs a skill, so change it in this phase (keep the engine-neutral wording):

- The bullet that starts "Before making a new animation, ask whether the user wants it editable in the editor…" becomes: "A simple animation (a banner or strip with text, a lower third, a title, a label, a dialog box or speech bubble, a callout, a simple end card) is always made editable in the editor, every piece a layer: do not ask. For a complex one-off effect (particles, generative motion, data-driven charts), ask whether the user wants it editable in the editor (slower to make, heavier) or adjusted by the AI (lighter and quicker, but each change is a request to you), unless they already said or a memory says; the ChrisCut skill of the engine explains both."
- The bullet that starts "Texts editable per clip (variables): when a text of the animation should change from one use to another…" starts instead: "Texts of an animation are variables whenever possible (every text a person reads: name, role, title, banner line, what a dialog box says, number), so the person changes a word in the inspector without code: declare the variable on the root element and bind the text to it: …" (the rest of the bullet stays).
- `src/core/anim-guide.ts`: read the `<animation-guide>` block's text; where it tells the model how to write text on screen, add "bind every text to a variable". Do not change the catalog or its labels.
- If `test/chat.test.ts` or `test/anim-guide.test.ts` compare those sentences, update them.

### 1.3 Inject the specialist skill by flow

New function in `src/server/chat.ts`:

```ts
/** The skills a message's flow needs, as <skill> blocks, once per conversation. */
async function flowSkills(h: ChatHost, sent: Set<string>, flow: { autoEdit?: AutoEditOptions; guide?: GuidePicks; screen?: ChatScreen; project: Project }): Promise<string>
```

Which skills, in this order:

| Condition | Skills |
|---|---|
| `flow.autoEdit` is set | `chriscut-auto-edit`; plus `chriscut-footage` when the project has at least one video clip; plus `chriscut-framing` when `autoEdit.reframe`; plus `chriscut-audio` when `autoEdit.music` or `autoEdit.narrator`; plus `chriscut-subtitles` when `autoEdit.captions` or `autoEdit.cutPauses`; plus the base skill's `references/styles.md` (as `<skill name="chriscut" file="references/styles.md">`) |
| `flow.guide` is not empty (the Create animation guide) | `chriscut-hyperframes` (or `chriscut-remotion` when the guide's engine pick says Remotion **and** `h.skills().remotion().installed`) |
| `flow.screen === "text"` | `chriscut-subtitles` |
| otherwise | none |

For each name not yet in `sent`: read it with `h.skills().read(name, file)` (a hidden or missing skill throws `SkillError`: skip it silently), add `<skill name="${name}" file="${path}">\n${text}\n</skill>\n\n` and put the key `${name}/${file}` in `sent`. The format is the same `read_skill` returns (see `read_skill` in `editorTools`), so the model sees one shape.

`sent` belongs to the conversation: a `private flowSent = new Set<string>()` on `ChatSession`, cleared wherever the conversation is reset or another one is opened (the same places that clear `this.items` / `this.sessionId`: `reset`, `open`, `continueWith`, `useScreen`, and after a handoff to another assistant, because the new assistant has not seen them). It is **not** saved to disk: after an app restart the skills are sent again once, which is harmless.

In `send()`: build `const skills = await flowSkills(…)` and put it in the prompt **after** `autoBlock` and before the attached-files note, for Claude and for ACP alike. Budget: if the blocks together exceed 60,000 characters, drop from the end of the list (never drop the first one) and add the line `Read these too with read_skill: <names>.`

In `src/core/auto-edit.ts`, `autoEditBlock`: change the first line from "Read the `chriscut-auto-edit` skill first (read_skill) and follow its steps." to "Follow the `chriscut-auto-edit` skill (in this message as a <skill> block the first time; otherwise read it with read_skill)." Update `test/auto-edit.test.ts` lines 130 and 441.

Tests (`test/chat.test.ts`, fake agent): an auto edit message's prompt contains `<skill name="chriscut-auto-edit"` exactly once; the second auto edit message of the same conversation contains none; a new conversation contains it again; with `reframe: true` it also contains `chriscut-framing`; a message from the Text screen contains `chriscut-subtitles`; an ordinary message contains no `<skill` block. The same for an ACP agent in `test/agents.test.ts` (the fake ACP agent echoes its prompt: see how the existing tests read it).

### 1.4 Capability catalog

`src/core/capabilities.ts`: set `skill` on the entries that now have one — `framing`, `crop`, `backdrop`, `cutout`, `reframe`, `keyframes` → `chriscut-framing`; `volume`, `voice`, `ducking`, `music`, `narration`, `beats` → `chriscut-audio`; `visualLog`, `footageSearch` → `chriscut-footage`. `test/capabilities.test.ts` checks that a named skill exists: run it.

### 1.5 Notes for agents

`CLAUDE.md`, the "Animation engines for the assistants" bullet: add that `chriscut` is the base skill, always in the prompt (`SkillsHost.base`), that `chriscut-framing`, `chriscut-audio`, `chriscut-footage` are always visible and must be kept current with their features, and that `flowSkills` injects skills by flow.

---

## Phase 2. Creativity and style on the Auto edit card

### 2.1 Core (`src/core/auto-edit.ts`, pure)

```ts
export type AutoEditCreativity = 1 | 2 | 3 | 4;
export const AUTO_EDIT_CREATIVITY: readonly { level: AutoEditCreativity; key: string; meaning: string }[] = [
  { level: 1, key: "faithful", meaning: "do exactly what is on; an option that is off means do not do it; keep the material as it is" },
  { level: 2, key: "balanced", meaning: "the story's order and invisible craft; an option that is off is not done, but may be suggested in the report" },
  { level: 3, key: "creative", meaning: "choose a concept and a style and build for them; a free option that is off may be used when it serves the concept" },
  { level: 4, key: "bold", meaning: "you may reinterpret the material (cold open, non-linear order, montage on the beat, a caption animation made for this video)" },
];
export const AUTO_EDIT_STYLES = ["reels", "talking_head", "interview", "institutional", "documentary", "vlog", "tutorial", "event", "promo"] as const;
export type AutoEditStyle = (typeof AUTO_EDIT_STYLES)[number] | "auto";
```

- `AutoEditOptions` gains `creativity: AutoEditCreativity` (schema: `z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).default(2)`) and `style: AutoEditStyle` (`z.enum(["auto", ...AUTO_EDIT_STYLES]).default("auto")`). `ToggleId` must exclude both (`Exclude<AutoEditChipId, "duration">` is built from the chip ids, so it is not affected: creativity and style are **not** chips).
- `autoEditBlock`: after the `priority:` line add
  `creativity: ${level} (${key}) — ${meaning}. Paid features and a format change are never done by yourself at any level.`
  and append ` style=${options.style}` to the `options:` line.
- Change the `priority:` line to: `priority: the person's text > the options that are on (and the style) > the project memory > the global memory > the creativity level > the style's recipe and the skill's defaults.`
- `test/agent-skills.test.ts` has a local `AUTO_EDIT_STYLE_IDS`: delete it and import `AUTO_EDIT_STYLES` instead.

### 2.2 The card (`web/src/ui/auto-edit.ts`, `web/src/styles/auto-edit.css`)

Under the chips, one compact row (no sentences on screen):

- **Creativity**: a segmented control of four buttons (reuse the `seg` class the inspector uses). Each button: a short label (`autoEdit.creativity.1` … `.4`) and a tooltip (`autoEdit.creativityTip.1` … `.4`) that says in one sentence what the level does. Before the control, the `sparkle`/wand icon with `data-tip` = `autoEdit.creativity`.
- **Style**: a `<select>` styled like the card's other controls: first option `autoEdit.style.auto`, then one per `AUTO_EDIT_STYLES` (`autoEdit.style.<id>`), each `title` = `autoEdit.styleTip.<id>`.

Where the values live:

- The card reads `api.learning()` when it opens and on the `learning` socket event. The control shows `learning.autoEdit.creativity` and `.style`: **the last used, whatever the project**. A first-time user sees 2 and "auto".
- Changing either one calls `api.setAutoEditPrefs({ creativity })` / `({ style })` at once (so it is remembered even if the person closes the card without sending) and is included in the options sent with the message.
- The marks of the toggles follow the same idea, with their own rules: 2.3.

The person's message keeps showing the options as tags: add two tags, the creativity label (only when it is not 2) and the style label (only when it is not "auto"). The function is `tags…` near line 82 of `web/src/ui/auto-edit.ts`.

Labels (pt in brackets, write all four languages): 1 Faithful (Fiel), 2 Balanced (Equilibrado), 3 Creative (Criativo), 4 Bold (Ousado). Tooltips, pt: 1 "Faz só o que está marcado, sem inventar"; 2 "Monta a história e sugere ideias, sem aplicar o que não foi pedido"; 3 "Escolhe um conceito e pode usar recursos gratuitos que não foram marcados"; 4 "Pode reinventar a ordem e o estilo; tudo continua desfazível". Style labels, pt: Automático, Reels/Shorts, Pessoa falando, Entrevista, Institucional, Documentário, Vlog, Tutorial, Evento, Promo.

### 2.3 The marked options stay for the next edit

Today the marks are remembered **per project** in `localStorage` (`chrisCut.autoEdit`, keyed by the project file: `readSaved` / `save` in `web/src/ui/auto-edit.ts`), so every new project starts again from the factory marks (captions and cut pauses). The user wants the same behaviour as the creativity level: **what was marked last time is marked next time, whatever the project.**

Rule: there is one remembered set of marks per user, `learning.autoEdit.last` (0.4). The card always opens on it.

1. **Reading.** `readSaved()` becomes: `learning.autoEdit.last` when present → `options` built from it (below); otherwise, **once**, migrate: the current project's entry of the old `localStorage` key when it exists, else `autoEditDefaults()`. Delete the per-project read after that (keep `localStorage.removeItem("chrisCut.autoEdit")` out: leave the old key alone, simply stop reading it once `last` exists).
2. **Building the options from `last`** (a pure function in `src/core/auto-edit.ts`, so it is tested without a browser):

```ts
/** The card's options for this project from what was marked last time. */
export function optionsFromLast(last: LastOptions, ctx: { format: { width: number; height: number }; customIds: string[] }): { options: AutoEditOptions; seconds: number; more: boolean }
```

   - every built-in toggle: on when its id is in `last.on`; ids that no longer exist are ignored; the excluding pair (`calmPace` / `dynamicPace`) can never both be on (`parseAutoEditOptions` already resolves it);
   - `duration`: `last.duration` (a number means the chip is on with that value), `seconds`: `last.seconds`;
   - **`reframe` is the one exception**: it is on only when `last.on` has it **and** `reframeTarget(ctx.format).aspect === last.reframeTarget`. Reason: the option flips the format (horizontal → 9:16, vertical → 16:9); marked for a horizontal project, it must not silently turn the next, already vertical, project into 16:9;
   - custom chips (phase 5.5): on when their id is in `last.on` and in `ctx.customIds` (the chips that exist and show in this project);
   - `creativity` and `style` are not part of `last`: they come from `learning.autoEdit.creativity` / `.style` as in 2.2.
3. **Writing.** Every change on the card (a toggle, the duration field, the "more…" row) calls `api.setAutoEditPrefs({ last })` with the whole new `LastOptions`, debounced by 300 ms; sending the request writes it once more without waiting for the debounce. `last.on` is written from the person's marks **before** phase 5.3 hides inapplicable options: an option hidden because this timeline has no speech keeps its remembered state for the next project (it is sent as off for this one, not forgotten). `reframeTarget` is written only when `reframe` is on.
4. **Two windows.** The card listens to the `learning` socket event and re-reads `last`, unless the person is typing in the duration field (do not steal the focus: skip the re-render while `document.activeElement` is inside the card's inputs).
5. **Paid options.** `narrator` stays marked like the others when it was marked last time: the person asked for the marks to stay. Because it spends credits, a remembered-on `narrator` chip shows the small coin/warning mark with the tooltip `autoEdit.tip.narrator` (it already says it uses ElevenLabs credits). No dialog, no extra sentence.
6. **"Reset" affordance.** With marks that persist, the person needs one click back to the factory set: a small icon button at the end of the chips row (`data-tip` `autoEdit.resetMarks`: "Factory options" / "Opções de fábrica") that sets the marks to `autoEditDefaults()` (creativity 2, style auto included) and writes them.

Tests:

- `test/auto-edit.test.ts` (pure): `optionsFromLast` — marks come back; an unknown id is ignored; both paces in `last.on` give one; `reframe` marked with target `9:16` is on for a 1920×1080 project and **off** for a 1080×1920 one; duration and seconds; custom ids.
- `test/learning.test.ts`: `PATCH /api/learning/auto-edit` with `last` saves it; an invalid `last` (an `on` of 61 ids) is refused with 400.
- `test/auto-edit-ui.test.ts` (Playwright): mark Music and Hook in project A, send; open project B (another folder): Music and Hook are marked, and the request body sent from B has them on. Mark nothing else, press the reset button: only the factory marks are on. A project that had old per-project marks in `localStorage` and no `last` opens with those marks once (migration).

### 2.4 Server

`POST /api/chat` already validates `autoEdit` with `parseAutoEditOptions`: nothing to add for the two fields. In `AutoEdit.request` (`src/server/auto-edit.ts`), after `begin`, also record the run in the learning store (phase 5.1 gives the exact entry; in this phase write only `creativity` and `style` back: `learning.update(l => { l.autoEdit.creativity = options.creativity; l.autoEdit.style = options.style; })`). `AutoEditHost` gains `learning: LearningStore`.

### 2.5 "More creative" as a refinement

Add two refinement ids to `REFINEMENTS` in `web/src/ui/auto-edit.ts`: `creative` ("More creative" / "Mais criativo": message "Redo this edit one creativity level up: take more liberties with the opening, the pace and the graphics.") and `simpler` ("Simpler" / "Mais simples": "Redo this edit one creativity level down: closer to the material, fewer effects."). The skill's "Refinements and undo" already tells the assistant what to do with them.

### 2.6 Tests

- `test/auto-edit.test.ts`: `parseAutoEditOptions({})` gives `creativity: 2, style: "auto"`; `creativity: 5` and `style: "x"` are refused naming the field; the block contains `creativity: 3 (creative)` and `style=reels`.
- `test/auto-edit-ui.test.ts` (Playwright): the control starts on 2; choosing 3 and sending puts `creativity: 3` in the request body; opening **another project** shows 3; the style select the same.
- `test/agent-skills.test.ts` already checks that the skill explains the four levels.

---

## Phase 3. Memory: tools, storage, and the cards in the chat

Why memory is not saved today (keep these in mind; each item below fixes one): the instruction was one sentence inside a very long prompt (fixed in phase 1: the rules are a whole section of the base skill); saving meant editing a Markdown file with a generic file tool, with no moment for it and nothing shown to the person; items had no identity, so nothing could say "this one was applied".

### 3.1 Item format (pure: new file `src/core/memory.ts`)

The memory files stay Markdown the person can read and edit in Settings. An **item** is a line that starts with `- ` (or `* `). The assistant's items carry an id:

```
- [g7] Always end with my logo, bottom right, for the last 3 s.
- [p2] The interviewee is Dr. Paulo Reis, cardiologist.
```

```ts
export type MemoryScope = "global" | "project";
export interface MemoryItem { id: string; text: string; line: number }   // line: index in the file's lines
export interface ParsedMemory { items: MemoryItem[]; lines: string[] }

/** Every bullet line is an item. A bullet without an id gets one (returned in `adopted`), so hand-written lines become items too. */
export function parseMemory(text: string, scope: MemoryScope): ParsedMemory & { adopted: boolean };
/** The file's text again, with the ids written. Non-bullet lines (headings, free text) are kept where they are. */
export function serializeMemory(m: ParsedMemory): string;
export function addItem(m: ParsedMemory, scope: MemoryScope, text: string): { memory: ParsedMemory; id: string };
export function replaceItem(m: ParsedMemory, id: string, text: string): ParsedMemory;   // throws when the id is not there
export function removeItem(m: ParsedMemory, id: string): ParsedMemory;                   // throws when the id is not there
/** Same preference? Compare after lower-casing, trimming, collapsing spaces and dropping the final punctuation. */
export function sameText(a: string, b: string): boolean;
```

- Id: the scope's letter (`g` or `p`) plus the smallest integer above every number already used in that file. Regex of an item line: `/^\s*[-*]\s+(?:\[([gp]\d+)\]\s+)?(.+)$/`.
- `text` is one line: replace line breaks by spaces; cut at 300 characters.
- At most 200 items per file: `addItem` throws `"the memory is full (200 items): forget or merge some first"`.

`src/server/memory.ts`: keep `readMemory`, `writeMemory`, `memoryForPrompt`. In `readMemory`'s callers nothing changes: the text already carries the ids, so the model sees them. Add `export async function editMemory(file, scope, fn: (m: ParsedMemory) => ParsedMemory): Promise<ParsedMemory>` (read, parse, apply, serialize, `writeMemory`).

Adoption: the first time a file with id-less bullets is read for the prompt (in `ChatHost.readMemory`, `src/server/server.ts`), parse it and, when `adopted` is true, write it back, so the ids the model sees exist in the file.

Tests `test/memory-core.test.ts`: parse/serialize round trip keeps headings and blank lines; ids are assigned once and stay; `addItem` numbering after deletions (`g1, g3` → next is `g4`); `sameText`; the 200 cap; a 400-character text is cut.

### 3.2 The tools (new file `src/server/memory-tools.ts`, a `ChatExtension`)

```ts
export interface MemoryToolsHost {
  files(): MemoryFiles;                      // memoryFiles(settingsDir, projectDir)
  projectFile(): string;                     // absolute path, the key of a project's metadata
  learning: LearningStore;
  /** Adds an item to the open conversation (see 3.3). */
  show(item: Extract<ChatItem, { kind: "memory" }>): void;
  changed(): void;                           // broadcast({ type: "memory" })
}
export function memoryExtension(h: MemoryToolsHost): ChatExtension
```

**`remember`**

- Description (English, use this text): `Saves something lasting about how the person works or about this video, by yourself and without asking: the person sees a card in the chat and can undo it or move it. scope "global": true for their next video too, whatever its subject (how they like to cut, what they always or never want, who they are). scope "project": belongs to this video's subject, brand, people or material (palette, names and roles, the voice or music chosen, a settled decision). Not sure: "project". text: one self-contained sentence with the value in it (the hex colour, the font, the seconds, the name), at most 300 characters. kind: style, workflow, people, brand, voice, avoid (something they rejected) or decision. evidence: stated (they said it), corrected (they changed your work), repeated (seen twice) or inferred. replaces: the id of an item this one updates. promotes: the id of a line of <memory-candidates> this confirms (then scope must be "global"). Do not save one-off instructions, what the project file already holds, or the state of your work.`
- Shape: `scope: z.enum(["global","project"])`, `text: z.string().min(3).max(300)`, `kind: z.enum([...])`, `evidence: z.enum([...]).optional()` (default `"inferred"`), `replaces: z.string().regex(/^[gp]\d+$/).optional()`, `promotes: z.string().regex(/^c[a-z0-9]{6}$/).optional()`.
- Run:
  1. `replaces` given: its letter must match the scope (`g` ↔ global), else `errorResult("replaces names a ${other} memory: forget it there and remember here, or use the same scope")`. `replaceItem` → id stays.
  2. Otherwise, if an item of that file is `sameText` → change nothing, answer `{ ok: true, id, already: true }` (no card).
  3. Otherwise `addItem`.
  4. Metadata: `learning.update` sets `memory[key] = { kind, evidence, at: Date.now(), applied: 0 }` (for a replace keep `applied`).
  5. Candidates (the promotion mechanism of 4.2): scope `project` and kind in `style | workflow | avoid | voice | brand` → add or update a `MemoryCandidate` (`sameText` against existing ones: push this project file into `projects` when not there; otherwise a new candidate). Scope `global` with `promotes` → delete that candidate.
  6. `h.show({ kind: "memory", action: replaces ? "updated" : "saved", scope, id, text, memoryKind: kind })`, `h.changed()`.
  7. Answer `{ ok: true, id, scope }`.

**`forget`**

- Description: `Removes a memory item that is wrong or that the person contradicted. id: as written in your instructions ([g4], [p2]: pass "g4").`
- Shape: `id: z.string().regex(/^[gp]\d+$/)`. Run: `removeItem` from the file its letter names (unknown id → `errorResult` listing the ids that exist), delete its metadata, `h.show({ kind: "memory", action: "removed", scope, id, text })`, `h.changed()`.

**`memory_applied`**

- Description: `Tells the editor which memories are shaping what you do in this turn, so the person sees their preferences at work. ids: the ids from your instructions (["g4","p2"]). Call it once per turn, as soon as you know which ones you are following; not for memories you merely read.`
- Shape: `ids: z.array(z.string().regex(/^[gp]\d+$/)).min(1).max(12)`.
- Run: resolve each id to its current text (unknown ids are dropped; none left → `errorResult`); `learning.update` increments `applied` and sets `lastApplied`; `h.show({ kind: "memory", action: "applied", items: [{ scope, id, text }] })`; if an auto edit run is running, also attach them to the run (3.4). Answer `{ ok: true, applied: n }`.

Label (`ChatExtension.label`, i18n in `src/i18n/messages/assistTools.ts`): `memory.toolRemember` "Saving to memory" / "Salvando na memória", `memory.toolForget` "Removing a memory" / "Removendo uma memória", `memory.toolApplied` "Using your preferences" / "Usando suas preferências".

Register it in `src/server/server.ts`: `chatExtensions.push(memoryExtension({ … show: (item) => chat.note(item) … }))`. The chat is created after the extensions list: use a closure over the `chat` variable (it is only called during a turn).

`src/core/capabilities.ts`: a new entry, `extension: true`:

```ts
{
  id: "memory",
  title: "Memories",
  what: "What the person prefers and what was settled for this video, kept between conversations: save by yourself what you learn, and say which memories you are applying.",
  how: { tools: ["remember", "forget", "memory_applied"], skill: "chriscut", note: "the rules are in the base skill (Memories): global for how they always work, project for this video's own facts; not sure: project" },
  ways: instant,
  extension: true,
},
```

### 3.3 The chat items

`src/server/types.ts`, add to `ChatItem`:

```ts
  /** A memory the assistant saved, changed, removed or applied (src/server/memory-tools.ts). */
  | { kind: "memory"; action: "saved" | "updated" | "removed"; scope: "global" | "project"; id: string; text: string; memoryKind?: string; undone?: boolean }
  | { kind: "memory"; action: "applied"; items: { scope: "global" | "project"; id: string; text: string }[] }
```

`src/server/chat.ts`: `ChatSession` gets a public `note(item: ChatItem): void` that calls the private `push` (only while a turn runs: `if (!this.abort) return;`) and `void this.save()`.

Every place that turns `items` into text for a model must skip `kind: "memory"` (search for `conversationSummary`, `handoffText`, `titleOf`).

`web/src/ui/chat.ts`, `renderItem` (near line 675; follow how `permission` and `audio` are drawn):

- **saved / updated**: one compact line with a left border in the accent colour: the memory icon, a small scope mark ("Project" / "General": `memory.scopeProject`, `memory.scopeGlobal`), the text (one line, ellipsis, full text in `data-tip`), and two icon buttons at the right: **undo** (`data-tip` `memory.undo`) and **move** (`data-tip` `memory.moveToGlobal` or `memory.moveToProject`). After undo the line stays, struck through, without buttons (`undone: true`).
- **removed**: the same line, struck through, no buttons.
- **applied**: one line: the memory icon, "Memory applied" (`memory.applied`) and one small tag per item with the scope mark and the first 40 characters of the text (full text in `data-tip`). A click on a tag opens Settings on its Memories section (section id `"memorias"`; read `openSettings` in `web/src/ui/settings.ts` for how a section is chosen, and add an optional section argument if it has none). The memory icon: add one to `web/src/ui/icons.ts` if none fits (a small bookmark or note shape, same stroke style as the others).

No explanatory sentence anywhere. Styles in `web/src/style.css` next to the other chat items (or a new `web/src/styles/memory.css` imported like `auto-edit.css`).

Routes for the two buttons (`src/server/server.ts`, next to `/api/memory`):

- `DELETE /api/memory/items/:id` → the same as `forget` (shared function in `memory-tools.ts`), and marks the chat item `undone` (give `ChatSession` a `markMemory(id, patch)` that finds the last `memory` item with that id and `update`s it).
- `POST /api/memory/items/:id/move` → removes it from its file, `addItem` in the other one (new id), moves its metadata, updates the chat item's `scope` and `id`. Moving to global also deletes a candidate with the same text.

Settings › Memories (`web/src/ui/settings.ts`) keeps its two text areas. Change `settings.memoriesLead` only if it is no longer true. The `memory` socket event already reloads them.

### 3.4 Memory applied on the Auto edit card

`AutoEditRun` (`src/core/auto-edit.ts`) gains `memories?: { scope: "global" | "project"; id: string; text: string }[]`. `AutoEdit` (`src/server/auto-edit.ts`) gains `async addMemories(items)` (merge by id, cap 12, `save()`), called by `memory_applied` when `autoEdit.running`. The card (`web/src/ui/auto-edit.ts`), in its run and done faces: under the steps, a row of small tags, same look as the chat's "applied" tags, preceded by the memory icon with `data-tip` `memory.applied`. Nothing when the list is empty.

### 3.5 Other assistants (ACP)

- The tools reach them already (the `editor` MCP over HTTP serves every tool of `this.tools`).
- Today an ACP conversation gets the memories only in its first message (`st.fresh`). Add to `ChatSession` a `private memorySeen = ""`: when the agent is not Claude and the conversation is not fresh, compare `memory.global + "\n" + memory.project` with `memorySeen`; when different, prepend to the message `<memories-now>\n<global-memory>…</global-memory>\n<project-memory>…</project-memory>\n</memories-now>\n\n` and store the new value. (Claude's system prompt is rebuilt for every message, so it needs nothing.)

### 3.6 Tests

`test/memory-tools.test.ts`, through `test/tool-caller.ts`:

- `remember` global → the global file has `- [g1] …`, the chat has a `memory` item `saved`, `GET /api/learning` has the metadata.
- The same text again → `already: true`, no second line, no second card.
- `replaces` → same id, new text, item `updated`; `replaces` with the wrong scope → error, nothing written.
- `forget` → line gone, item `removed`; unknown id → error naming the existing ids.
- `memory_applied` → item `applied` with the texts; `applied` counter is 1; during an auto edit run, `GET /api/auto-edit` shows them in `run.memories`.
- `DELETE /api/memory/items/g1` → gone and the chat item is `undone`; `POST …/move` → in the other file with a new id.
- A hand-written file (`- prefers jump cuts`) → after one chat message the file reads `- [g1] prefers jump cuts`.
- `test/capabilities.test.ts`: the three tools are in the catalog.
- Playwright (`test/memory-ui.test.ts`): the saved line with its two buttons; undo strikes it; the applied line shows the tags.

---

## Phase 4. Learning by itself

The skills tell the assistant when to save. This phase gives it the **signals** it cannot see today, and a safety net for when it forgets.

### 4.1 What the person changed by hand: the `<since-last-turn>` block

The strongest signal of a preference is the person fixing the assistant's work in the interface. Today the assistant never sees it.

**New pure file `src/core/project-diff.ts`:**

```ts
/** What changed between two versions of the project, as short English lines for the assistant. At most `max` lines (default 20), most telling first. */
export function projectChanges(before: Project, after: Project, o?: { max?: number }): string[]
```

Compare, in this order, and write one line per finding:

1. **Caption style** (`subtitles.style`): for each key whose value differs: `caption style: fontFamily "Inter" → "Bebas Neue"`. Skip `custom.path`.
2. **Format**: `format: 16:9 → 9:16`.
3. **Clips removed** (id in `before`, not in `after`): `removed clip "c7" (animation "Title", 0.00–3.00 s)`. Describe the asset by type and name; for an asset whose path is inside a music folder (`likelyMusic` from `src/core/auto-edit.ts`) say `music`.
4. **Clips added**: `added clip "c12" (video "b-roll.mp4") at 12.40 s on track "v2"`.
5. **Clips changed** (same id), one line per clip listing the changed groups: `clip "c3": moved 4.20 → 6.00 s; trimmed (in 1.00 → 2.50); volume 0.3 → 0.15; transform (scale 1 → 1.2); muted; speed 1 → 1.5; voice cleaning turned off; ducking turned off; dissolve removed; keyframes changed (scale); crop changed; backdrop on; cutout off; variables changed (name: "Ana" → "Ana Souza")`. Compare `start`, `in`, `out`, `duration`, `track`, `speed`, `audio.*`, `transform.*`, `keyframes` (by property name only), `crop`, `backdrop`, `cutout`, `transitionIn/Out`, `variables`.
6. **Captions**: counts only: `captions: 3 texts edited, 2 removed, 1 added`; `captions hidden`.
7. **Tracks**: `track "v2" hidden` / `muted` / removed / added.

Ignore: the whole `editor` field (screen state), `render`, `assets` added without a clip, and numeric differences under 0.005. More findings than `max`: keep the first `max - 1` and end with `… and N more changes`. No difference: `[]`.

**In `ChatSession` (`src/server/chat.ts`):**

- `private afterTurn: Project | null = null` — set to a deep copy (`structuredClone(this.host.project())`) at the end of every turn (the `finally` of `send`, after the agent finished). Reset to `null` wherever the conversation changes (same places as `flowSent`).
- At the start of `send`, when `afterTurn` is not null: `const changes = projectChanges(afterTurn, this.host.project())`. When not empty, put before the person's text:

```
<since-last-turn>
The person changed these by hand since your last turn (in the interface, not through you):
- caption style: fontFamily "Inter" → "Bebas Neue"
- removed clip "c7" (animation "Title", 0.00–3.00 s)
What they changed your work TO is a preference; what they removed is something to avoid. Save what is lasting with remember (base skill, "Memories"), then answer the message.
</since-last-turn>
```

- "Undo auto edit" between two turns restores the checkpoint, which would show as a huge diff. When the auto edit run has `undone: true` and its `at` is later than the last turn's end, replace the whole list by the single line `- pressed "Undo auto edit": the whole automatic edit was discarded`.
- Background work also writes the project (auto reframe keyframes started by the person, a transcription inserting clips). That is acceptable noise: those are the person's actions too.

Tests: `test/project-diff.test.ts` (each rule, the cap, the ignored fields, no difference); `test/chat.test.ts`: send a message, `PUT /api/project` with a new caption font, send another → the second prompt contains `<since-last-turn>` and the font line; a first message never has the block; after `reset` neither.

### 4.2 Project or general: the candidates

The rule the assistant follows is in the base skill: "would this still be right in the next video, about another subject?" Yes → global; no → project; not sure → project. The app helps with the "not sure" case by **promotion**:

- Phase 3.2 step 5 records every project-scoped preference of kind `style`, `workflow`, `avoid`, `voice` or `brand` as a `MemoryCandidate` with the project file it came from.
- `systemPrompt` (`src/server/chat.ts`) gets a new block after `<project-memory>`, built by the pure `candidateLines(learning, currentProjectFile)` of `src/core/learning.ts`: the candidates whose `projects` do **not** include the current project, newest first, at most 12:

```
<memory-candidates>
Preferences the person showed in OTHER projects. When this project shows the same one (they ask for it, or correct your work toward it), save it as global with remember({ scope: "global", promotes: "<id>", … }).
- [c4k2m9x] Captions in capitals, one line at a time (style; 1 project)
- [c9d0aa1] No music under interviews (workflow; 2 projects)
</memory-candidates>
```

  Omit the block when there are none. `ChatHost` gains `learning(): Promise<Learning>`; `systemPrompt` receives the lines as a parameter (it is a sync function: read the learning before calling it, where `readMemory` is awaited).
- Automatic promotion without the model: in `remember`, when a project-scoped save makes a candidate reach **three** different projects, also add it to the global memory (evidence `repeated`), delete the candidate and show a second `saved` card with scope global. Two projects is the assistant's call (it sees the line above); three is certain enough.
- Moving an item to global with the card's button deletes its candidate.

Tests in `test/memory-tools.test.ts`: a project save creates a candidate; the prompt of **another** project lists it and the prompt of the same project does not; `promotes` removes it; the third project promotes by itself.

### 4.3 The safety net: a reflection pass

Even with the rules in the prompt, a model in the middle of a long edit forgets to save. After a turn ends, the server may run one small extra request that only looks for memories.

When to run (all must hold): the turn ended normally (not stopped, no error); the turn called neither `remember` nor `forget`; and one of: (a) the message had a `<since-last-turn>` block; (b) the message was a refinement of an auto edit (a run existed and was not started by this message); (c) the person's text matches, case-insensitively, one of the lasting-preference markers of the four languages (keep the list in `src/core/learning.ts` as `PREFERENCE_MARKERS`: en `always, never, from now on, i prefer, i like, don't … again, every time`; pt `sempre, nunca, de agora em diante, daqui pra frente, prefiro, gosto de, não … de novo, toda vez`; es `siempre, nunca, de ahora en adelante, prefiero, me gusta, cada vez`; zh `总是, 永远, 从现在起, 以后都, 我喜欢, 我更喜欢, 每次`).

How: a new file `src/server/memory-reflect.ts`. Copy the one-shot pattern of `src/server/visual-log-ai.ts` (Claude through the Agent SDK with no tools; an ACP agent with a fresh session): read that file first and reuse its runner rather than writing a second one. Model: for Claude, the cheapest id of `CHAT_MODELS`; for ACP, the conversation's agent with its default model. Input (English):

```
You look for lasting preferences in one exchange between a person and a video-editing assistant. Answer ONLY with JSON: {"memories":[{"scope":"global"|"project","text":"…","kind":"style"|"workflow"|"people"|"brand"|"voice"|"avoid"|"decision","evidence":"stated"|"corrected"|"repeated"}]}. At most 3. An empty list is the usual answer.
Rules: <the "Which memory" and "What a good item looks like" sections of assets/agent-skills/chriscut/SKILL.md, read from the file at run time>
Already saved (do not repeat): <both memories>
The person changed by hand: <the since-last-turn lines, or "nothing">
The person wrote: <their text>
The assistant answered: <its last assistant text, at most 2,000 characters>
```

Parse with zod; on any error do nothing (never show an error for this pass). For each memory call the same function `remember` uses (so dedupe, candidates and the chat card all work); the cards appear under the turn. Run it in the background lane? **No**: it is a few seconds and must land while the person still looks at the chat. Run it right after the turn, without marking the chat busy (the person can type meanwhile), abort it if a new message is sent, and never run two at once.

Setting: `memoryAuto: z.boolean().default(true)` in `SettingsSchema` (`src/server/settings.ts`), a switch in Settings › Memories labelled `settings.memoryAuto` ("Learn by itself" / "Aprender sozinho") with the tooltip "After a conversation, looks once more for preferences worth saving (uses the assistant)". When off, the pass never runs; the assistant's own `remember` calls still work.

Tests (`test/memory-reflect.test.ts`): a scripted one-shot runtime (follow how `test/visual-log.test.ts` injects `visualLog: { query }`; add a `memoryReflect: { query }` server option, and make the pass **off in every other test**: `CHRISCUT_MEMORY_REFLECT=off` in `test/setup-env.ts`, as is done for `CHRISCUT_VISUAL_LOG_AUTO`). Cases: runs after a turn with a `<since-last-turn>` block and saves what the fake answered; does not run when the turn called `remember`; does not run for an ordinary message; a malformed answer saves nothing and shows nothing; `memoryAuto: false` never runs.

### 4.4 Terms

The reflection pass sends the person's message, the assistant's answer and the memories to the AI provider. `assets/terms/terms.txt` already says conversations and memories go to the assistant; read the paragraph and, if it does not cover "an automatic extra request after a conversation", add one sentence. Then `npm run terms` (it copies the file; `test/about.test.ts` fails when the copy differs) and tell the user the public site (`chriscut-site`: `terms.html`, `privacy.html`) needs the same sentence.

---

## Phase 5. Dynamic options (chips)

Today: 18 options fixed in `AUTO_EDIT_CHIPS`, 7 of them behind "more…", 6 fixed refinement buttons. Which options are **marked** is already settled by phase 2.3 (the last marks stay). This phase decides which options **exist and where they sit**.

### 5.1 Record every run

In `AutoEdit.request` (`src/server/auto-edit.ts`), push a `LearnedRun` (see 0.4) into `learning.autoEdit.runs`: `on` = ids of the options that are on (for `duration`, the id `duration`), `shown` = the ids the card showed (the card sends them: add `shown?: string[]` next to `autoEdit` in the `POST /api/chat` body, validated as an array of at most 60 short strings; missing → every built-in id), `text` = the person's text when `hasText`, else `""`.

`POST /api/auto-edit/undo` sets `undone: true` on the newest run of this project. A refinement button press: `POST /api/chat` body gets `refine?: string` (the label), which is appended to the newest run's `refinements`.

### 5.2 Main row or "more…", by use (pure, `src/core/learning.ts`)

The marks themselves are not computed from statistics: they are the last ones the person used (2.3). Use decides only the **row** an option sits in.

```ts
export interface ChipRank { id: string; uses: number; shown: number; rate: number }
/** For each option id: how often it was on in the last 10 runs that showed it. */
export function chipStats(runs: LearnedRun[]): Map<string, ChipRank>
/** Ids behind "more…" that go to the main row: on in at least 3 of the last 10 runs. Ids of the main row that go behind "more…": shown 8 times or more and never on. `captions`, `duration` and `music` never leave the main row. An option that is on right now is always drawn in the main row, whatever its statistics, so a remembered mark is never hidden. */
export function chipPlacement(runs: LearnedRun[], chips: { id: string; more?: boolean }[], on: string[]): { main: string[]; more: string[] }
```

The card (`web/src/ui/auto-edit.ts`): the order inside each row stays the built-in order (people find buttons by position); only the row changes, by `chipPlacement`. Replace the current rule that opens "more…" when a hidden option is on (`AUTO_EDIT_CHIPS.some((c) => c.more && chipOn(options, c.id))` in `readSaved`) by the "on is always in the main row" rule above.

### 5.3 Hide what cannot apply (pure, `src/core/auto-edit.ts`)

```ts
/** Options that make no sense for this timeline: hidden on the card and sent as off. */
export function inapplicableChips(ctx: AutoEditContext): AutoEditChipId[]
```

- No clip with speech (no clip with `hasAudio` that is not `music`): `captions`, `cutPauses`, `lowerThirds`, `bestTakes`, `speechZoom`, `voice`. (`hook` stays: a strong shot can open a video without speech.)
- No video or image clip: `reframe`, `removeBackground`, `speechZoom`, `calmPace`, `dynamicPace`.
- `ctx.offTimeline === 0`: `libraryMedia`.
- Only one clip on the timeline: `keepOrder`.

The card removes those chips (they come back when the timeline changes: it already re-renders on project changes) and sends them as `false`. Their remembered mark in `learning.autoEdit.last` is **not** cleared (2.3, step 3). `shown` (5.1) is the list after this filter, so a hidden option does not count as "shown and never used".

Needing something that is missing is different from not applying: `narrator` without an ElevenLabs key stays visible with a small warning mark and the tooltip `autoEdit.needsKey`. The card can know it from `GET /api/auto-edit`: add `capabilities: { narration: boolean }` to its answer, from `capabilitiesNow` (`src/server/capabilities.ts`): the `narration` capability's `ready`.

### 5.4 Two new built-in options

Add to `AUTO_EDIT_CHIPS` (and to `AutoEditChipId`), both `more: true`, default off:

```ts
{ id: "broll", kind: "toggle", default: false, more: true, key: "broll", meaning: "cover speech with shots that show what is said, and hide the jump cuts with them (from the timeline's footage; the library's too when library_media is on)" },
{ id: "beatCuts", kind: "toggle", default: false, more: true, key: "beat_cuts", meaning: "cut the shots without speech on the beats of the music" },
```

Labels: `autoEdit.chip.broll` "B-roll over speech" / "Cobrir falas com imagens"; `autoEdit.chip.beatCuts` "Cut on the beat" / "Cortar na batida"; tooltips likewise. `inapplicableChips`: `broll` needs speech and at least two video files; `beatCuts` is always applicable. In `flowSkills` (1.3): `broll` adds `chriscut-footage`, `beatCuts` adds `chriscut-audio`.

`test/agent-skills.test.ts` requires every chip `key` to appear in the auto edit skill as `` `key ``: add one bullet for each in `### 6. Build` of `assets/agent-skills/chriscut-auto-edit/SKILL.md` — under "B-roll and framing": ``- `broll` on: cover the speech with shots that show what is said (`chriscut-footage` › "B-roll over speech"): the jump cuts first, then the sentences that name something the footage shows; never the first sentence someone says.`` — under "Music last": ``- `beat_cuts` on: with the music placed, move the cuts of shots without speech to its beats (`chriscut-audio` › "Cutting on the beat").``

### 5.5 Options the assistant creates

**Tool `save_auto_edit_chip`** (add it to `AutoEdit.extension()` in `src/server/auto-edit.ts`):

- Description: `Adds an option to the Auto edit card for next time, by yourself, when the person's request repeats something they asked for before (see "recent requests" in the <auto-edit> block) or when they ask for a button. label: two or three words in the interface language ("Logo in the corner"). meaning: what the option asks of the assistant, in English, as precise as a built-in one ("the person's logo from the resources in the top right corner for the whole video, 80% opacity"). scope "global": useful in any video; "project": only for this video's material. Not for one-off requests.`
- Shape: `label: z.string().min(2).max(40)`, `meaning: z.string().min(10).max(300)`, `scope: z.enum(["global","project"])`.
- Run: refuse when a custom chip with the same label (case-insensitive) exists in that scope, or when the label equals a built-in option's label in the app's language (`t("autoEdit.chip.<id>")`): answer `{ ok: true, already: true }`. Refuse the 25th with a clear error. Otherwise add the `CustomChip` (`by: "assistant"`, `project` = the project file when scope is project), broadcast `learning`, answer `{ ok: true, id }`.

Add it to the `autoEdit` capability's `tools` in `src/core/capabilities.ts` and to the label function.

**The person creates one too:** on the card, a small "＋" chip at the end of the "more…" row (`data-tip` `autoEdit.newChip`). It opens an inline two-field form (label; what it should do) and a scope toggle (this project / every project). `POST /api/learning/chips` → `by: "person"`. The `meaning` may be in the person's language: it goes into the block as written.

**On the card:** custom chips are drawn after the built-in ones of the main row, with the small sparkle mark the "✦ … · AI" caption animations use, the `meaning` as tooltip, and a ✕ that appears on hover (`DELETE /api/learning/chips/:id`, no confirmation; the person can undo by adding it again). A project-scoped chip shows only in its project. They are toggles like the others and their marks are remembered in `learning.autoEdit.last.on` by id (2.3). A project-scoped chip that is marked simply does not apply in another project (`optionsFromLast` drops ids that do not show there).

**In the request:** `AutoEditOptions` gains `custom: { id: string; label: string; meaning: string }[]` (zod: at most 12, same length limits; default `[]`) — the custom chips that are **on**. `autoEditBlock`: under `on:`, one line each: `- custom "${label}": ${meaning}`; and in the `options:` line `custom=${n}` when n > 0. The server does not trust the body's `meaning`: in `AutoEdit.request`, replace each entry by the stored chip with that id (drop ids that do not exist).

**Recent requests:** `autoEditBlock` gets a new optional input `recent: string[]` (the `text` of the last 5 runs whose text is not empty, any project, newest first, each cut at 160 characters, this run excluded) and writes, when not empty:

```
recent requests (what the person typed in earlier auto edits; when this message repeats one of them in substance, save it as an option with save_auto_edit_chip):
- "always put the logo top right and end with the sting"
- "no music"
```

### 5.6 Refinements made for the edit

`auto_edit_progress` (`src/server/auto-edit.ts`): add to its shape `refinements: z.array(z.object({ label: z.string().min(2).max(40), message: z.string().min(5).max(300) })).max(4).optional()`. `AutoEditRun` gains `refinements?: { label: string; message: string }[]`; `progress()` stores them when given with the report (a later call without the field keeps the earlier ones). Extend the tool's description with one sentence: `refinements (with the report): two to four follow-ups made for this edit, each a short label and the full request it sends, in the interface language.`

The card's done face: the run's own refinements first (each a button that sends its `message`, with `refine: label` in the body), then the fixed ones the run did not cover, at most 6 buttons in all (drop fixed ones from the end; always keep "Shorter" and, from phase 2.5, "More creative").

### 5.7 Tests

- `test/learning.test.ts`: `chipStats`, `chipPlacement` (promotion at 3 of 10; demotion at 8 shown and never on; the three that never leave; an option that is on is in the main row).
- `test/auto-edit.test.ts`: `inapplicableChips` for a timeline of only music and photos, only one clip, no library files; the block with a custom chip, with `recent requests`; `save_auto_edit_chip` through the tool caller (saved, duplicate, the cap); the server replaces a forged `meaning` by the stored one; `refinements` stored on the run; a run is recorded with `on`, `shown`, `text`; undo marks it.
- `test/auto-edit-ui.test.ts`: after three runs with `bestTakes` on, that option is in the main row; a timeline without speech shows no Captions chip, and Captions is marked again in the next project that has speech; a custom chip appears after the tool call, with its mark, and ✕ removes it; the done card shows the run's refinement buttons and a press sends the message.
- `test/capabilities.test.ts`: `save_auto_edit_chip` is in the catalog.

---

## Phase 6. The chat's start screen

`web/src/ui/chat.ts`, `empty()`: four fixed examples (`chat.example1`–`4`), none about auto edit, the footage search, narration or cutting by text.

1. A pool of examples in `src/i18n/messages/chat.ts`, each with a condition, in a pure list (`src/core/chat-examples.ts`):

| id | Shown when | Example (pt) |
|---|---|---|
| `autoEdit` | the timeline has at least one clip | "Edita esse material para mim: um vídeo de 40 s com legenda" |
| `cutText` | a clip with speech | "Corta as pausas e os vícios de fala" |
| `vertical` | the format is 16:9 and there is a video clip | "Deixa esse vídeo vertical, seguindo quem fala" |
| `broll` | speech and two or more video files | "Cobre a parte em que falo do produto com imagens dele" |
| `findShot` | two or more video files | "Onde aparece o pôr do sol?" |
| `music` | no music clip | "Coloca uma música calma de fundo" |
| `lowerThird` | a clip with speech | (today's example 1) |
| `captionLook` | the project has captions | (today's example 2) |
| `narration` | no speech at all, and the narration capability is ready | "Escreve e grava uma narração de 20 s para essas imagens" |
| `check` | always | (today's example 4) |
| `whatsHere` | the timeline is empty and the library has files | "O que tem nesses vídeos?" |

2. `empty()` shows the first four whose condition holds, in the table's order. The conditions use what the page already has (`store.project`, the snapshot's media and transcripts).
3. Keep the existing `chat.can*` list and the notice as they are.

Test: `test/chat-examples.test.ts` (pure): each condition; never more than four; an empty project shows `check` and nothing that needs media.

---

## Phase 7. Finish

1. **Docs**: `docs/ARCHITECTURE.md` — a section "The assistant: skills, memory, learning" (the three layers of skills and `flowSkills`; the memory files, ids, tools and cards; `learning.json`; the `<since-last-turn>`, `<memory-candidates>` and `<skill>` blocks; the reflection pass). `docs/guide` — the Auto edit page (creativity, style, options that appear by themselves, the ＋ chip) and the Memories page (the cards, undo, move, "Learn by itself"). Screenshots only if the guide's other pages have them and the tooling to make them is in the repository.
2. **`CLAUDE.md`**: update the Auto edit bullet (creativity, style, custom chips, `save_auto_edit_chip`, `refinements`, `inapplicableChips`, `learning.json`); add a bullet "Memory and learning" (`src/core/memory.ts`, `src/server/memory-tools.ts`, `src/server/memory-reflect.ts`, `src/core/project-diff.ts`, `src/core/learning.ts`, `src/server/learning.ts`, the tests, `CHRISCUT_MEMORY_REFLECT=off`); add the new pure files to the "must not import Node modules" list.
3. **This file**: set the status line to done, with what was left out and why.
4. `npm run typecheck`, `npm test` (on Linux `xvfb-run -a npm test`).
5. Do **not** create a release or a draft: the user asks for those.

---

## Appendix A. Files by phase

| Phase | New | Changed |
|---|---|---|
| 0.4 | `src/core/learning.ts`, `src/server/learning.ts`, `test/learning.test.ts` | `src/server/server.ts`, `src/server/types.ts`, `web/src/api.ts` |
| 1 | — | `src/server/chat.ts`, `src/server/server.ts`, `src/core/auto-edit.ts`, `src/core/capabilities.ts`, `CLAUDE.md`, tests `chat`, `auto-edit`, `agent-skills`, `agents`, `capabilities` |
| 2 | — | `src/core/auto-edit.ts`, `src/server/auto-edit.ts`, `web/src/ui/auto-edit.ts`, `web/src/styles/auto-edit.css`, `src/i18n/messages/autoEdit.ts`, tests `auto-edit`, `auto-edit-ui`, `agent-skills` |
| 3 | `src/core/memory.ts`, `src/server/memory-tools.ts`, `web/src/styles/memory.css`, `src/i18n/messages/memory.ts`, tests `memory-core`, `memory-tools`, `memory-ui` | `src/server/memory.ts`, `src/server/chat.ts`, `src/server/server.ts`, `src/server/types.ts`, `src/server/auto-edit.ts`, `src/core/auto-edit.ts`, `src/core/capabilities.ts`, `web/src/ui/chat.ts`, `web/src/ui/auto-edit.ts`, `web/src/api.ts`, `src/i18n/messages/assistTools.ts` |
| 4 | `src/core/project-diff.ts`, `src/server/memory-reflect.ts`, tests `project-diff`, `memory-reflect` | `src/server/chat.ts`, `src/server/server.ts`, `src/server/settings.ts`, `web/src/ui/settings.ts`, `src/i18n/messages/settings.ts`, `src/core/learning.ts`, `assets/terms/terms.txt`, `test/setup-env.ts` |
| 5 | — | `src/core/auto-edit.ts`, `src/core/learning.ts`, `src/server/auto-edit.ts`, `src/server/server.ts`, `src/core/capabilities.ts`, `web/src/ui/auto-edit.ts`, `web/src/styles/auto-edit.css`, `src/i18n/messages/autoEdit.ts`, `assets/agent-skills/chriscut-auto-edit/SKILL.md` (two bullets), tests |
| 6 | `src/core/chat-examples.ts`, `test/chat-examples.test.ts` | `web/src/ui/chat.ts`, `src/i18n/messages/chat.ts` |
| 7 | — | `docs/ARCHITECTURE.md`, `docs/guide`, `CLAUDE.md`, this file |

## Appendix B. Names the skills already use (do not rename)

| Name | Kind | Built in |
|---|---|---|
| `remember({ scope, text, kind, evidence, replaces, promotes })` | tool | 3.2 |
| `forget({ id })` | tool | 3.2 |
| `memory_applied({ ids })` | tool | 3.2 |
| `save_auto_edit_chip({ label, meaning, scope })` | tool | 5.5 |
| `refinements` (`[{ label, message }]`) | field of `auto_edit_progress` | 5.6 |
| `reframe_people`, `auto_reframe` | tools | the auto reframe branch (0.2) |
| `<skill name="…" file="…">` | block in the message | 1.3 |
| `<since-last-turn>` | block in the message | 4.1 |
| `<memory-candidates>` | block in the system prompt | 4.2 |
| `<speaker-check>` | block in the message | the auto reframe branch |
| `creativity:` line; `style=`; `custom` lines; `recent requests:` | lines of the `<auto-edit>` block | 2.1, 5.5 |
| memory ids `[g4]`, `[p2]`; candidate ids `[c……]` | in the prompt | 3.1, 4.2 |
| memory kinds `style`, `workflow`, `people`, `brand`, `voice`, `avoid`, `decision` | values | 3.2 |
| style ids `reels`, `talking_head`, `interview`, `institutional`, `documentary`, `vlog`, `tutorial`, `event`, `promo` | values | 2.1 |
| `learning.autoEdit.last` (the marks that stay) | field of `learning.json` | 2.3 |
| option keys `broll`, `beat_cuts` | lines of the `<auto-edit>` block | 5.4 |
| `cut_time_ranges` | tool | cuts that respect the sound (`docs/PLAN-AUDIO-CUTS.md`) |
| `seams`, `rough` (with `suggest`), `roughCuts`; the `word‖`, `word|` and `word=` marks of `get_script` | fields of the cut tools' and `patch_project`'s answers; a mark in the script | cuts that respect the sound |
| `<frame-marks>` | block in the message | frame markup (`docs/PLAN-FRAME-MARKUP.md`) |
| `<journey-plan id="…" kind="…" scope="…">` (decisions, `done in code` line, `order:` line) | block in the message | Edit with AI (`docs/AI-JOURNEY.md`, `docs/PLAN-AI-JOURNEY-MEMORY.md` 9.9) |
| `<recent-edits>`, `<this-edit>`, `<style-profile>` | blocks in the system prompt | the edit digest (`docs/PLAN-AI-JOURNEY-MEMORY.md` 8) |
| `list_edits`, `read_edit` | tools | the edit digest |
| `<speech>` | block of the plan request | Edit with AI (`docs/AI-JOURNEY.md` 7.3) |

## Appendix C. Why no external memory library

Considered: Mem0, Letta, Zep/Graphiti, LangMem, and Claude Code's own auto-memory. Not used because: ChrisCut is a desktop app with no server of its own, and those need a vector store or a service; the person must be able to read and fix their memories as plain text in Settings; the volume is tiny (tens of items), so the whole memory fits in the prompt and no retrieval is needed; and the same memory must serve four assistants (Claude, Codex, Gemini, OpenCode), while Claude Code's auto-memory serves one (it is turned off on purpose: `autoMemoryEnabled: false` in `src/server/chat.ts`). What this plan takes from those tools is their pattern: extract (the `remember` tool and the reflection pass), consolidate (`replaces`, dedupe, the 200-item cap), scope (global / project with promotion), and show the person what was learned. This judgement comes from general knowledge of those libraries, not from testing their current versions.
