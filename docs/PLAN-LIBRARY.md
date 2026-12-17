# Plan: the Library (a generic resources folder, files that come ready)

Status: **implemented** (phases 1 to 5, branch `claude/library`). This document is the work order. It is written for an
implementing agent that has not seen the conversation that produced it: every
decision is stated, every file to touch is named, and each phase ends with the
checks that prove it is done.

Mock-ups of the four screens (Portuguese, by the product owner's request):
https://claude.ai/artifact/LUjJUysaj8XraSJWzhiBDc (boards 1 to 4). Where this
document and a mock-up differ, **this document wins** (section 2.3 lists the
known differences).

---

## 0. How to work through this plan

1. Read `CLAUDE.md` at the repository root first. Its rules apply to every
   line you write. The ones this work touches most:
   - user-visible text only through `t()` / `tn()`, with the four languages
     (`en`, `pt`, `es`, `zh`) in `src/i18n/messages/<area>.ts`;
   - no explanatory text on screen: tooltips (`data-tip`), icons, badges;
   - paths with Node's `path`, never string concatenation with `/`;
   - folders the app creates are named with `folderName(kind)` /
     `localizedPath(parent, kind)`;
   - files listed as "pure" must not import Node modules;
   - tests never call a real service, real model or real assistant.
2. Do the phases **in order**. Each phase is one pull request. Each phase
   leaves the app working, `npm run typecheck` clean and `npm test` green
   (on Linux: `xvfb-run -a npm test`). To run one file while working:
   `npx vitest run test/recursos.test.ts`.
3. Inside a phase, do the steps in the order written. Each step says which
   file, what to add or change, and why.
4. Do not rename anything this plan does not tell you to rename. In
   particular the code keeps the word **recursos** (routes, classes, files,
   the `recursosDir` setting, the `recursos` server event, the CSS classes
   `rec-*`, the tool names). Only user-visible labels change.
5. The project file format (`.chris`) does **not** change in any phase. Do not
   touch `src/schema/doc-version.ts`, `schema/doc-versions.json` or the
   "Format version" table. If `test/doc-version.test.ts` fails, you changed
   the schema by accident: undo it.
6. Nothing new leaves the computer in any phase, so `assets/terms/terms.txt`
   does not change.
7. When a step says "find X", use search (`grep -n`) before assuming a line
   number: line numbers in this document are from commit `9cee60b` and drift.
8. When something in the code contradicts this plan (a function was renamed,
   a helper no longer exists), stop guessing: read the code around it, keep
   the plan's **behaviour**, adapt the mechanics, and say so in the pull
   request description.

---

## 1. What exists today

The left panel has three tabs: **Media** (this project's files), **Resources**
(a folder shared by all projects) and **Music** (free catalogs).

The Resources feature is built around four fixed categories:

| Piece | File | What it does today |
| --- | --- | --- |
| Folder and listing | `src/server/recursos.ts` | class `Recursos(dir, probes)`. `CATEGORIES` = transitions, logos, bumpers, music (ids `transicoes`, `logos`, `vinhetas`, `musicas`). `list()` reads **only** those four subfolders, not recursively. `addFiles(category, files)` copies files in. `.recursos.json` at the root keeps `credit`, `license`, `source`, `catalogId` per file. |
| Placement rules | `src/core/place-recurso.ts` (pure) | `placeRecurso(project, sources, { category, … })`: a transition gets a chroma key and is centred on the cut nearest the playhead; a logo goes top right for the whole video; a bumper goes at the start (pushing the edit) or the end; music goes from 0 to the end at 30 % with ducking and a 2 s fade. |
| Panel | `web/src/ui/recursos.ts` | `RecursosPanel`: four sections, each with a hint sentence, an "Add…" button and "Use" buttons. Drag payload `application/x-chris-recurso` = `{ path, category }`. |
| Routes | `src/server/server.ts` (search `// ---------- recursos and music catalog`) | `GET /api/recursos`, `GET /api/recursos/file`, `POST /api/recursos/add {category, paths}`, `POST /api/recursos/upload?category=&name=`, `POST /api/recursos/from-asset {assetId, category}`, `DELETE /api/recursos?path=`, `POST /api/recursos/import {path}`. |
| Types | `src/server/types.ts` | `RecursoCategory`, `RecursoItem`, `RecursosState { dir, categories[] }`, event `{ type: "recursos" }`. |
| Assistant | `src/server/chat.ts` | tools `list_recursos` (no input) and `use_recurso({ path, category, where? })`; `use_music` downloads a catalog track and calls the same placement with `category: "musicas"`. |
| Catalog of capabilities | `src/core/capabilities.ts` | entry `resources` with tools `list_recursos`, `use_recurso`. |
| Skills | `assets/agent-skills/chriscut/SKILL.md` and others | describe the four categories and their placement (sections 5.6 and 7.6 list every line). |
| Folder setting | `src/server/settings.ts` (`recursosDir`), `web/src/ui/settings.ts` | the folder can already be changed in Settings; `CHRISCUT_RECURSOS` and `serve --recursos` override it. |
| Media tab | `web/src/ui/library.ts` (`saveToRecursos`) | "Keep in:" menu with the four categories. |
| Music tab | `web/src/ui/music.ts` | downloads into the music folder and calls `useRecurso(…, "musicas")`. |
| Tests | `test/recursos.test.ts` | catalog, the four placements, the panel. |
| Docs | `docs/guide/resources-and-music.md`, `docs/ARCHITECTURE.md` (search "resources folder") | describe all of the above. |

Problems the product owner wants solved:

- The four categories are hardcoded. A file outside them does not exist for
  the app; subfolders are ignored.
- What a file "is" (a keyed transition, a corner logo) is decided by which of
  the four folders it sits in, and cannot be changed per file.
- The assistant cannot add anything to the folder, and only learns what is in
  it by calling a tool.
- Animations (HyperFrames, Remotion) cannot be kept there.

---

## 2. What we are building

### 2.1 Decisions (all final; do not reopen them)

| # | Decision | Why |
| --- | --- | --- |
| D1 | **The folder is the library.** The app shows the folder tree exactly as it is on disk, to any depth. A subfolder made in the file manager appears in the app; a folder made in the app is a real folder. | Asked for by the owner. |
| D2 | The folder is **any folder the person chooses** (the existing `recursosDir` setting), changeable from the panel itself. | Asked for by the owner. |
| D3 | **Adding always copies** the file into the library folder (the chosen subfolder). The original is never moved or linked. | Asked for by the owner. |
| D4 | A file (or a whole folder) can carry a **preset**: clip properties that are applied when it is used, for example a chroma key in the file's exact background colour. A file inherits its folders' presets. | Asked for by the owner ("built-in capabilities"). |
| D5 | **No placement intelligence.** "Use" puts one clip at the playhead on a new track. Dragging puts it where it is dropped. Nothing looks for the nearest cut, the start, the end or the whole video. | The owner removed this explicitly. |
| D6 | The four old folders keep working because, once, their old behaviour is written into the sidecar as ordinary **folder presets** (transitions: green key + cover; logos: top right, 22 % wide, 90 % opacity; bumpers: cover; music: 30 %, ducking, 2 s fade out). After that they are folders like any other. | Nobody loses what they had; no hidden special cases. |
| D7 | The **Music tab** and the assistant's `use_music` keep their own behaviour (background track from 0 to the end of the video). That is a feature of the music catalog, not of the library. A music file used from the Library tab goes at the playhead like everything else. | D5 applies to the library; the catalog flow was not part of the request. |
| D8 | On adding, the app **measures the background colour without AI** (one ffmpeg frame, the four corners) and offers the chroma key with that exact colour. | Confirmed by the owner. |
| D9 | The assistant can **add** to the library and **edit** a file's preset and description (`add_recurso`, `update_recurso`), besides listing and using. It never deletes library files with a tool. | Asked for; deleting stays behind the existing approval prompt. |
| D10 | The assistant always knows the library exists: a **short `<resources>` summary** (folders, counts, notes) is in every system prompt; the full list comes from `list_recursos`; in an auto edit the full list is inside the `<auto-edit>` block. All of it is generated by the app from the folder, never written by the model. | Agreed with the owner (cheap in every message, complete when it matters). |
| D11 | **No new skill.** The base skill `chriscut` (always in the prompt) gets a "Resources" section; the specialist skills get their lines corrected. | The skills were restructured; a sixth always-visible skill is not worth it. |
| D12 | For the assistant the feature keeps the name **resources** and the tool names `*_recurso`. In the interface the tab is called **Library**. | "library" already means "the project's media" in tools and prompts (`library_media`, `search_footage` `scope: "library"`). |
| D13 | The library can hold **animations** (a HyperFrames folder, or a Remotion folder). Using one copies it into the project's animations folder. A Remotion item is disabled, and invisible to the assistant, while Remotion is not installed. | Asked for by the owner; the engine-visibility rule of `CLAUDE.md`. |
| D14 | The `.chris` format does not change. Everything new lives in `.recursos.json` inside the library folder. | No `DOC_VERSION` bump, no migration of projects. |

### 2.2 Not in this work (do not build)

- Placement rules of any kind (nearest cut, "at every cut", start/end,
  "whole video"). See D5.
- A keyed "as it will look on the timeline" preview inside the item dialog.
- Rendered thumbnails for animation items (an icon is used).
- Downloading from arbitrary URLs by a tool. The assistant may download a file
  with its own shell and then call `add_recurso` with the path.
- A tool that deletes library files.
- Sync between computers, sharing libraries, cloud.
- Background scanning or watching the folder for changes. The list is read
  when the tab opens, when the `recursos` event arrives, and on the reload
  button.
- Changing the Music tab.

### 2.3 Where the mock-ups differ from this plan

- Board 2 shows a large preview of the file: build the dialog without a
  keyed preview; a plain thumbnail (the same element the list uses) is enough.
- Board 2's "Copiar do clipe" and board 4's "save as model" are the same
  mechanism (section 6.3).
- Board 3 shows one file; the dialog must also work for several files added
  at once (one line per file).
- The boards show Portuguese labels; the real labels are in section 10.

### 2.4 The phases at a glance

| Phase | Section | What the person gets | Depends on |
| --- | --- | --- | --- |
| 1 | 5 | The folder tree as it is on disk, add (copies), folders, search, change folder; Use = one clip at the playhead with the folder's preset | — |
| 2 | 6 | Per file and per folder: what a clip comes with, tags, description; copy from a clip; save a clip to the library | 1 |
| 3 | 7 | The assistant knows the library (outline in every prompt, full list in an auto edit), lists, uses, adds, edits | 2 |
| 4 | 8 | The background colour measured on adding (no AI), no duplicates, renamed files keep their settings, a sound that plays together | 2 (3 for the tools' extras) |
| 5 | 9 | Animations as library items (models) | 2 (3 for the tools' extras) |

Phases 4 and 5 are independent of each other. If phase 3 is not merged when
4 or 5 is done, skip the steps that name `recursos-chat.ts` and the skills,
and list them as pending in the pull request.

---

## 3. Names

| Where | Name |
| --- | --- |
| Tab label | en `Library`, pt `Biblioteca`, es `Biblioteca`, zh `素材库` |
| Code, routes, events, settings, CSS, tool names | `recursos` / `recurso` (unchanged) |
| Prompts, skills, tool descriptions (English) | "resources", "the resources folder". Say once, in the summary block, that the interface calls it "the Library tab". |
| The four starter folders | `folderName("transitions" \| "logos" \| "bumpers" \| "music")` (unchanged) |

Because the tab is now called Library, three existing interface texts that
say "library" for **the project's media** must be reworded so the two are not
confused (keys stay; only the four translations change). Do it in phase 1:

| Key (file) | New en | New pt |
| --- | --- | --- |
| `autoEdit.chip.libraryMedia` (`src/i18n/messages/autoEdit.ts`) | `Use the project's other media too` | `Usar também as outras mídias do projeto` |
| `autoEdit.tip.libraryMedia` (same) | `Files of the Media tab that are not on the timeline may be used too` | `Arquivos da aba Mídia que não estão na linha do tempo também podem ser usados` |
| `export.unused` (`src/i18n/messages/export.ts`) | ` Also include project media that are not on the timeline` | ` Incluir também mídias do projeto que não estão na timeline` |

Write the matching `es` and `zh`. Then search the messages for any other text
where "library" / "biblioteca" / "媒体库" means the project's media
(`grep -rni "librar\|bibliotec\|媒体库" src/i18n/messages`) and reword those too.
Do **not** change `chatSrv.toolLibs` / `chatSrv.toolAddLibs` (they are about
animation code libraries). Do **not** change model-facing text: the chip's
`key` (`library_media`) and `meaning` in `src/core/auto-edit.ts` stay.

---

## 4. The data model

### 4.1 The sidecar file, `.recursos.json` (version 2)

One JSON file at the root of the library folder. Today it is
`{ "files": { "<rel>": { credit, license, source, catalogId } } }` with no
version. Version 2 is a superset:

```jsonc
{
  "version": 2,
  "files": {
    // key: path relative to the library root, ALWAYS with "/" separators
    "Transitions/wipe azul.mp4": {
      "credit": "…", "license": "…", "source": "…", "catalogId": "…",   // as today
      "fingerprint": "5f0c…",            // fileFingerprint() of the file (phase 4)
      "tags": ["transition", "blue"],    // phase 2
      "description": "Blue wipe that covers the screen",   // phase 2
      "preset": { "chromaKey": { "color": "#0200F3" } },   // phase 2, section 4.2
      "with": "Sounds/whoosh.mp3"        // phase 4: a sound that plays together
    }
  },
  "folders": {
    // key: folder path relative to the root, "/" separators; "" is the root itself
    "Transitions": {
      "note": "Wipes on a chroma background",          // phase 2: one line, for people and for the assistant
      "preset": { "chromaKey": { "color": "green" }, "fit": "cover" }
    }
  }
}
```

Rules:

- **Keys always use `/`.** Convert with
  `rel.split(path.sep).join("/")` when writing a key and
  `path.join(dir, ...key.split("/"))` when turning a key into a disk path.
  A Windows library must open on a Mac and the other way round.
- An old sidecar (no `version`) is read as it is; its `files` entries are
  valid version 2 entries. The first time the app reads one, it runs the
  migration of section 4.5 and writes `"version": 2`.
- Unknown keys in an entry are kept when the file is rewritten (read the
  object, change what you need, write it back; do not rebuild it from a list
  of known fields). A newer app may have written them.
- A missing or unreadable sidecar is the same as `{ version: 2, files: {}, folders: {} }`
  **after** the migration ran. Never throw because the sidecar is broken:
  log once and start from empty (and do not overwrite the broken file until
  something must be saved; then save a copy of the broken one next to it as
  `.recursos.broken.json` first).
- Writes are serialised: all sidecar changes go through one
  `private change(fn: (s: Sidecar) => void | Promise<void>): Promise<void>`
  method on `Recursos` that chains on a promise (`this.queue = this.queue.then(…)`),
  reads the file, applies `fn`, and writes with a temporary file + `rename`.
  Two requests at once must not lose each other's changes.
- An entry with nothing in it is deleted (as `setMeta` already does).

### 4.2 The preset

A preset says what a clip made from this file gets. New pure file
**`src/core/resource-preset.ts`** (no Node imports; it may import `zod`,
`src/schema/project.ts`, `src/core/layout.ts`, `src/core/chroma.ts`).

```ts
import { z } from "zod";

export const PLACE_ANCHORS = ["top-left", "top", "top-right", "left", "center", "right", "bottom-left", "bottom", "bottom-right"] as const;
export type PlaceAnchor = (typeof PLACE_ANCHORS)[number];

/** Where the picture sits, in a way that works in any frame size. */
export const ResourcePlaceSchema = z.strictObject({
  anchor: z.enum(PLACE_ANCHORS).default("center"),
  /** Width of the picture as a fraction of the FRAME width (0.01 to 2). Absent: the size `fit` gives. */
  width: z.number().min(0.01).max(2).optional(),
  /** Gap to the frame's edges as a fraction of the FRAME WIDTH (the same pixels on both axes). */
  margin: z.number().min(0).max(0.45).default(0.04),
});

export const ResourcePresetSchema = z.strictObject({
  /** Chroma key. Same fields as a clip's `chromaKey`. */
  chromaKey: ChromaKeyPresetSchema.nullable().optional(),
  /** `transform.fit` of the clip. */
  fit: z.enum(["contain", "cover", "fill", "none"]).nullable().optional(),
  /** Size and corner; when present it decides `transform.fit`, `scale`, `x`, `y`. */
  place: ResourcePlaceSchema.nullable().optional(),
  opacity: z.number().min(0).max(1).nullable().optional(),
  rotation: z.number().min(-360).max(360).nullable().optional(),
  /** Seconds an IMAGE clip lasts (default: the editor's 5 s). Ignored for video, audio, animations. */
  duration: z.number().positive().max(3600).nullable().optional(),
  speed: z.number().min(MIN_SPEED).max(MAX_SPEED).nullable().optional(),
  audio: z
    .strictObject({
      volume: z.number().min(0).max(4).optional(),
      muted: z.boolean().optional(),
      fadeIn: z.number().min(0).max(60).optional(),
      fadeOut: z.number().min(0).max(60).optional(),
      /** true: automatic ducking (`audio.duck = {}`). */
      duck: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  /** Fade in / fade out of the picture and sound (a `dissolve` transition of this many seconds). */
  fadeIn: z.number().positive().max(30).nullable().optional(),
  fadeOut: z.number().positive().max(30).nullable().optional(),
  crop: CropPresetSchema.nullable().optional(),
  /** true: the blurred backdrop behind the clip (`clip.backdrop` with its defaults). */
  backdrop: z.boolean().nullable().optional(),
  /** true: "Remove background" (`clip.cutout` with its defaults). */
  cutout: z.boolean().nullable().optional(),
  /** "tarja": the clip is a lower third. */
  role: z.enum(["tarja"]).nullable().optional(),
  /** Animation items: default values of the animation's variables (`clip.variables`). */
  variables: z.record(z.string(), z.string()).nullable().optional(),
});
export type ResourcePreset = z.infer<typeof ResourcePresetSchema>;
/** A preset after inheritance: no key is null. */
export type ResolvedPreset = { [K in keyof ResourcePreset]?: NonNullable<ResourcePreset[K]> };
```

Notes for the implementer:

- `ChromaKeyPresetSchema` and `CropPresetSchema` must accept exactly what
  `clips[].chromaKey` and `clips[].crop` accept. Reuse the project schema:
  `ChromaKeySchema` is already exported from `src/schema/project.ts`. The
  crop object is written inline inside `ClipSchema`; export it as a named
  constant (`export const CropSchema = z.object({ … })`) and use
  `crop: CropSchema.optional().describe(…)` in `ClipSchema`. That refactor
  must not change the schema: `test/doc-version.test.ts` and
  `npm run dev -- schema --out schema/project.schema.json` (no diff) prove it.
- `MIN_SPEED` / `MAX_SPEED` are exported from `src/schema/project.ts`; if
  they are not, export them.
- `null` means "this level switches off what a parent folder set". A key that
  is absent means "inherit".
- `backdrop` and `cutout` are booleans here on purpose: the preset only turns
  the effect on with the editor's own defaults. Look at how
  `web/src/ui/inspector.ts` turns each on (search `backdrop` and `cutout` in
  that file) and write exactly the same object the switch writes.
- The preset has **no** time, track, start, end or "where" key. See D5.

### 4.3 Inheritance (`resolvePreset`)

```ts
/**
 * chain: presets from the outermost folder to the file itself (root folder
 * first, the file's own preset last). undefined entries are skipped.
 * fileName: the item's file name, for the colour hint (rule R3).
 */
export function resolvePreset(chain: (ResourcePreset | undefined)[], fileName?: string): ResolvedPreset
```

- **R1.** Go through the chain in order. For each top-level key of each
  preset: if the value is `null`, delete the key from the result; otherwise
  the value **replaces** the result's value for that key (no deep merge:
  a file that sets `audio: { volume: 1 }` drops the folder's `audio.duck`).
- **R2.** The result never contains `null`.
- **R3 (colour hint, only for inherited keys).** If the result has a
  `chromaKey` that came from a **folder** (not from the last entry of the
  chain) and its `color` is one of the preset names, look at `fileName`
  lower-cased: `/azul|blue/` → `"blue"`, `/magenta|rosa|pink/` → `"magenta"`,
  `/verde|green/` → `"green"`. Export this as
  `chromaColorFromName(name: string): "green" | "blue" | "magenta" | undefined`.
  This keeps today's behaviour for files dropped into the transitions folder
  from the file manager. A file's own `chromaKey` is never touched.

The chain for the file `A/B/x.mp4` is
`[folders[""]?.preset, folders["A"]?.preset, folders["A/B"]?.preset, files["A/B/x.mp4"]?.preset]`.

### 4.4 Applying a preset to a clip (`applyPreset`)

```ts
/**
 * Returns the clip with the preset applied. `source`: the media's width and
 * height (0 for audio); `frame`: frameSize(project); `kind`: the media kind.
 */
export function applyPreset(clip: Clip, preset: ResolvedPreset, o: { source: { width: number; height: number }; frame: { width: number; height: number }; kind: "video" | "image" | "audio" }): Clip
```

Apply in this order on a `structuredClone` of the clip:

1. `chromaKey` (video and image only): `clip.chromaKey = { enabled: true, similarity: 0.15, blend: 0.08, ...preset.chromaKey }`
   (parse it with `ChromaKeySchema` so defaults fill in).
2. `fit`: `clip.transform.fit = preset.fit`.
3. `place` (video and image only, and only when `source.width > 0`):
   - `W = frame.width`, `H = frame.height`, `m = Math.round(place.margin * W)`.
   - If `place.width` is set: `clip.transform.fit = "none"`,
     `scale = (place.width * W) / source.width`, rounded to 3 decimals
     (`Number(scale.toFixed(3))`). Drawn size: `w = source.width * scale`,
     `h = source.height * scale`.
   - Else: the drawn size is what the current fit gives:
     `const box = placeClip(source, frame, { ...clip.transform })` → `w = box.width`, `h = box.height`
     (`placeClip` is in `src/core/layout.ts`).
   - `x`: anchor contains `left` → `m + w / 2`; contains `right` → `W - m - w / 2`; otherwise `W / 2`.
   - `y`: anchor starts with `top` → `m + h / 2`; starts with `bottom` → `H - m - h / 2`; otherwise `H / 2`.
   - Write `clip.transform.x = Math.round(x)`, `clip.transform.y = Math.round(y)`.
     For anchor `center` write neither `x` nor `y` (leave them undefined: the
     frame centre is the default and survives a format change).
   - Check with the old logo numbers: a 400×200 image in a 1080×1920 frame
     with `{ anchor: "top-right", width: 0.22, margin: 0.04 }` gives scale
     0.594, `x = 1080 - 43 - 118.8 = 918`, `y = 43 + 59.4 = 102`.
4. `opacity`, `rotation` → `clip.transform.opacity` / `.rotation`.
5. `duration` (image only): `clip.duration = preset.duration` (and delete `clip.out`).
6. `speed` (video, audio): `clip.speed = preset.speed`. The clip's length on
   the timeline changes by itself (`in`/`out` stay in source time).
7. `audio`: `volume`, `muted`, `fadeIn`, `fadeOut` copied onto `clip.audio`;
   `duck: true` → `clip.audio.duck = {}`; `duck: false` → delete `clip.audio.duck`.
8. `fadeIn` → `clip.transitionIn = { type: "dissolve", duration: preset.fadeIn }`;
   `fadeOut` → `clip.transitionOut = { type: "dissolve", duration: preset.fadeOut }`.
   Clamp each to half the clip's length (use `lengthOf` from `src/core/edit.ts`
   if it is available without the sources; otherwise clamp in `placeRecurso`,
   which has the sources).
9. `crop` → `clip.crop`. 10. `backdrop: true` / `cutout: true` → the same
   objects the inspector's switches write. 11. `role` → `clip.role`.
   12. `variables` → `clip.variables = { ...preset.variables }`.

The result must pass `ClipSchema.parse`. Add a unit test that applies every
key and parses the clip.

### 4.5 The starter folders and the one-time migration

```ts
/** What the four old categories did, as presets (D6). */
export const STARTER_PRESETS: Record<"transitions" | "logos" | "bumpers" | "music", ResourcePreset> = {
  transitions: { chromaKey: { enabled: true, color: "green", similarity: 0.15, blend: 0.08 }, fit: "cover" },
  logos: { place: { anchor: "top-right", width: 0.22, margin: 0.04 }, opacity: 0.9 },
  bumpers: { fit: "cover" },
  music: { audio: { volume: 0.3, duck: true }, fadeOut: 2 },
};
```

In `Recursos` (server), one method `private async prepare(): Promise<void>`,
called at the start of `list()` and of every method that writes, and run only
once per `Recursos` object (keep its promise in a field):

1. `mkdir(dir, { recursive: true })`.
2. **Seed.** If the folder has no entry at all besides names starting with
   `.` : create the four starter folders with
   `localizedPath(dir, kind)` (kinds `transitions`, `logos`, `bumpers`,
   `music`) exactly as `ensureFolders()` does today. If the folder already
   has anything in it, create nothing. (Today the four folders are created in
   every case; from now on a folder the person chose and already filled is
   left alone.)
3. **Migrate.** Read the sidecar. If it has no `"version": 2`: for each
   directory directly under the root whose name satisfies
   `isFolderName(kind, name)` for one of the four kinds (this matches the
   name in any of the four languages; `isFolderName` is in
   `src/core/folder-names.ts`), and for which `folders[name]` does not exist,
   set `folders[name] = { preset: STARTER_PRESETS[kind] }`. Then set
   `version: 2` and write.
4. Delete `ensureFolders()` and `folderOf(category)`; replace the one use that
   still needs a folder (music downloads) with
   `async musicFolder(): Promise<string>`: `localizedPath(dir, "music")`,
   `mkdir` it, and if `folders[<its name>]` does not exist in the sidecar set
   it to `{ preset: STARTER_PRESETS.music }`. Returns the absolute path.

Test (phase 1): a folder with `Transitions/a.mp4` and an old sidecar gets
`folders.Transitions.preset.chromaKey.color === "green"` and `version: 2`; a
second `list()` does not write the sidecar again (compare `mtimeMs`); a folder
named `Transições` (pt) on an English app gets the same preset; a sidecar
that already has `folders.Transitions = { preset: {} }` is left as it is.

### 4.6 What the server sends to the page (`src/server/types.ts`)

Replace `RecursoCategory`, `RecursoItem` and `RecursosState` with:

```ts
export interface RecursoItem {
  /** Path relative to the library root, "/" separators. */
  path: string;
  /** File name (for an animation: its folder's name). */
  name: string;
  /** Path of the folder it is in, "/" separators; "" = the root. */
  folder: string;
  /** undefined: the file could not be read as media. */
  kind?: "video" | "image" | "audio" | "animation";
  /** Animations (phase 5). */
  engine?: "hyperframes" | "remotion";
  /** Animations whose engine is not installed (phase 5). */
  unavailable?: "remotion";
  size: number;
  duration?: number;
  width?: number;
  height?: number;
  hasAudio?: boolean;
  /** The picture has transparency of its own (a PNG with alpha, an alpha video). */
  alpha?: boolean;
  credit?: string;
  license?: string;
  source?: string;
  catalogId?: string;
  tags?: string[];
  description?: string;
  /** The file's own preset, as stored (what the item dialog edits). */
  own?: ResourcePreset;
  /** What a clip gets: the folders' presets and the file's, merged (section 4.3). Absent when empty. */
  preset?: ResolvedPreset;
  /** A sound of the library that plays together (phase 4). */
  with?: string;
  /** Asset id if this file is already in the open project. */
  assetId?: string;
}

export interface RecursoFolder {
  /** "" for the root. */
  path: string;
  /** Last segment; for the root, the folder's own name on disk. */
  name: string;
  note?: string;
  /** The folder's own preset, as stored. */
  own?: ResourcePreset;
  folders: RecursoFolder[];
  items: RecursoItem[];
}

export interface RecursosState {
  /** Absolute path of the library folder. */
  dir: string;
  /** The folder is the default one (Documents/ChrisCut/<Resources>). */
  isDefault: boolean;
  /** The folder was given on the command line or by a test (`recursosDir` option): the panel cannot change it. */
  fixed: boolean;
  root: RecursoFolder;
  /** Files in the whole tree. */
  total: number;
  /** The scan stopped at a limit (section 5.1, step 2). */
  truncated?: boolean;
}
```

`src/server/types.ts` must not import Node; importing the **types**
`ResourcePreset` / `ResolvedPreset` from `src/core/resource-preset.ts` is fine.

---

## 5. Phase 1 — the folder is the library

**Goal.** The Library tab shows the real folder tree. Files can be added to
any folder (always copied), folders can be made, renamed, moved and deleted,
files searched by name, the library folder changed from the panel. "Use" puts
the clip at the playhead with the inherited preset. The four old folders
behave as before in what they *apply* (key, corner, volume) but no longer in
*where* they go. Presets cannot be edited in the app yet (phase 2); they
exist in the sidecar through the migration.

### 5.1 Server: `src/server/recursos.ts`

Rewrite the class. Keep: `RecursosError`, `defaultRecursosDir()`,
`resolve(rel)` (the refusal of paths outside the folder), `freeName`,
`addStream`, `meta(rel)`, `downloaded()`, `download(catalog, id)`.

1. **Header comment**: describe the new model (tree, sidecar v2, presets).
2. **`list(assetOf)`** returns `RecursosState` (without `isDefault` / `fixed`,
   which the server adds; make the method return
   `Omit<RecursosState, "isDefault" | "fixed">`):
   - call `prepare()`;
   - walk the tree with `readdir(folder, { withFileTypes: true })`,
     depth-first. Skip every name starting with `.` (this hides
     `.recursos.json`, `.catalogo`, `.DS_Store`), `node_modules`,
     `Thumbs.db`, `desktop.ini`. Follow only real directories and real files
     (`dirent.isDirectory()` / `dirent.isFile()`; a symbolic link is neither
     and is skipped: never follow links, a link to `C:\` would hang the app).
   - Limits, as exported constants: `MAX_DEPTH = 8` (folders deeper than
     that are not opened), `MAX_ITEMS = 5000` (files in total). When either
     stops the walk set `truncated: true`.
   - A file is an item when `MEDIA_EXT` matches (the regex that exists
     today). Other files are ignored (not listed, not counted).
   - For each item: `stat` for `size`; `this.probes.get(file)` for kind,
     duration, size in pixels, `hasAudio`, `alpha` (wrapped in `.catch(() => undefined)`,
     as today: an unreadable file is listed with `kind: undefined`). Probe at
     most 4 files at a time (write a small `mapLimit(items, 4, fn)` helper in
     this file; `ProbeCache` already remembers results by path, size and
     modification time, so only the first listing is slow).
   - Sidecar entry of the file → `credit`, `license`, `source`, `catalogId`,
     `tags`, `description`, `with`, `own` (its `preset`).
   - `preset` = `resolvePreset(chain, name)` (section 4.3); omit when it has
     no keys. Validate each stored preset with
     `ResourcePresetSchema.safeParse`; one that does not parse is treated as
     absent (never fail the listing because of a hand-edited sidecar).
   - `assetId = assetOf(file)`.
   - Sort inside each folder: folders first, then files, both with
     `a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })`.
   - Empty folders **are** listed (the person needs them as a target).
3. **`addFiles(folder: string, files: string[])`**: `folder` is a relative
   path (`""` = root). Resolve it with `resolve(folder)`; `mkdir` recursive;
   for each file: refuse when missing (`recursos.notFound`), when it is a
   directory, or when `MEDIA_EXT` does not match (`recursos.badType`); then
   `copyFile(src, path.join(dest, freeName(dest, basename)))`. Returns the new
   relative paths with `/`. If `src` is already inside the library folder,
   still copy (the person asked to add it to *that* folder).
4. **`addStream(folder, name, body)`**: same change (`folder` instead of
   `category`).
5. **`mkdir(rel: string)`**: validate each segment with `safeSegment` (below);
   `resolve`; refuse with 409 when it exists; `mkdir` recursive. Returns the
   path with `/`.
6. **`move(from: string, to: string)`**: both relative. Refuse: `from`
   missing (404); `to` exists (409, message key `recursos.exists`); `to`
   inside `from` (400, `recursos.moveInside`); either outside the folder
   (403, existing `recursos.outside`); a bad segment (400). `mkdir` the
   parent of `to`, then `rename`. Then fix the sidecar inside `change()`:
   for a file, move `files[from]` to `files[to]`; for a folder, every key of
   `files` and of `folders` equal to `from` or starting with `from + "/"`
   gets the prefix replaced; every entry's `with` that points at a moved
   path is rewritten the same way.
7. **`remove(rel: string, o: { recursive?: boolean } = {})`**: a file →
   `rm` it and delete its sidecar entry (as today), and delete any `with`
   that pointed at it. A folder → if it has anything inside and
   `recursive` is not true, refuse with 409 (`recursos.notEmpty`); otherwise
   `rm(…, { recursive: true })` and delete every sidecar key equal to it or
   under it. Never allow `rel === ""` (the root): 400.
8. **`safeSegment(name)`** (exported, used by `mkdir`, `move` and later by the
   tools): trims; refuses empty names, `.` and `..`, names starting with `.`,
   names containing any of `\ / : * ? " < > |` or a control character, names
   ending in a space or a dot, and the Windows reserved names (`CON`, `PRN`,
   `AUX`, `NUL`, `COM1`…`COM9`, `LPT1`…`LPT9`, case-insensitive, with or
   without an extension); longest 120 characters. Error key `recursos.badName`.
9. **`download(catalog, id)`**: replace `this.folderOf("musicas")` with
   `await this.musicFolder()`. Nothing else changes.
10. **`setMeta`** stays but goes through `change()`.

### 5.2 Pure placement: `src/core/place-recurso.ts`

Rewrite the file (it stays pure). New exports:

```ts
export interface PlaceOptions {
  assetId: string;
  /** Where the clip starts when `start` is not given. */
  playhead: number;
  /** What the item carries (RecursoItem.preset). */
  preset?: ResolvedPreset;
  /** Name for the new track (the item's folder name); undefined: unnamed. */
  trackName?: string;
  /** Explicit track / time (a drop on the timeline, or the assistant's choice). */
  trackId?: string;
  start?: number;
}

/** One clip at the playhead (or where it was dropped), with the preset applied. */
export function placeRecurso(p0: Project, sources: Sources, o: PlaceOptions): { project: Project; clipId: string }

/** The Music tab and `use_music`: a background track for the whole video (D7). */
export function placeMusic(p0: Project, sources: Sources, o: { assetId: string; duration: number }): { project: Project; clipId: string }
```

`placeRecurso`:

1. `start = o.start ?? o.playhead`.
2. Track: if `o.trackId` is given, use it (throw the existing
   `server.noTrack` error if it does not exist). Otherwise make a new track:
   for a source whose `kind` is `"audio"`, insert it at the **bottom**
   (`tracks.unshift`, as the old `trackFor` did for music); for anything
   else use `addTrack(p, o.trackName)` from `src/core/edit.ts` (top). Always
   a new track: never reuse one by name (two clips could overlap).
3. `addClip(p, sources, { assetId, trackId, start, duration: imageDuration })`
   where `imageDuration` is `o.preset?.duration` for images, else undefined.
4. `applyPreset(clip, o.preset ?? {}, { source, frame: frameSize(p), kind })`
   and write the clip back.
5. Delete `nearestCut`, `trackNames`, the `category` switch, `where`, and the
   use of `insertGap`. Nothing in this function reads other clips.

`placeMusic` is the old `musicas` branch, kept word for word in behaviour:
the track named `t("cat.music")`, reused when it exists, else created at the
bottom; the clip from 0; its length the smaller of the file's and the
video's (`o.duration > 0.5`); `audio.volume = 0.3`, `audio.duck = {}`,
`transitionOut = { type: "dissolve", duration: 2 }`.

### 5.3 Server routes and wiring: `src/server/server.ts`

Search for `// ---------- recursos and music catalog`.

1. `GET /api/recursos` → `{ ...(await recursos.list(assetOf)), isDefault: !settings.value.recursosDir && !opts.recursosDir, fixed: !!opts.recursosDir }`.
2. `POST /api/recursos/add` body `{ folder?: string, paths: string[] }`
   (`folder` default `""`). Response `{ paths: string[] }`.
3. `POST /api/recursos/upload?folder=&name=`.
4. `POST /api/recursos/from-asset` body `{ assetId, folder?: string }`.
5. New `POST /api/recursos/folder` body `{ path }` → 201 `{ path }`.
6. New `POST /api/recursos/move` body `{ from, to }` → `{ path: to }`.
7. `DELETE /api/recursos?path=&recursive=1`.
8. Every one of them calls `recursosChanged()` after it succeeds and is
   wrapped in `rwrap` (which already turns `RecursosError` into the HTTP
   status).
9. Update the route list in the comment at the top of the file.
10. The chat host (search `useRecurso: async (o) =>`):
    - `useRecurso` now takes `{ path, playhead, start?, track? }`: import the
      file (`importRecurso`), find the item's preset and folder
      (add `async item(rel): Promise<RecursoItem | undefined>` to `Recursos`:
      it builds the one item without walking the tree: stat, probe, sidecar,
      chain), then `placeRecurso(project, snapshot().media, { assetId, playhead, preset, trackName, start, trackId })`
      inside `updateProject(…, "chat")`.
    - add `placeMusic: async (rel) => …` that does what `useRecurso` did for
      `category: "musicas"`: `importRecurso(rel)`, then `placeMusic(project, media, { assetId, duration: snapshot().timeline?.duration ?? 0 })`
      in `updateProject`.
11. `src/server/chat.ts`:
    - `ChatHost.useRecurso(o: { path: string; playhead: number; start?: number; track?: string })`,
      new `ChatHost.placeMusic(path: string): Promise<{ clipId: string }>`;
      remove the import of `RecursoCategory`.
    - `list_recursos`: shape `{ folder: z.string().optional(), query: z.string().optional(), limit: z.number().int().min(1).max(500).optional() }`
      and the description of Appendix B. `ChatHost.listRecursos` becomes
      `listRecursos(o: { folder?: string; query?: string; limit?: number }): Promise<unknown>`.
      The server builds the answer with the pure `resourcesList` of
      section 5.4.
    - `use_recurso`: shape `{ path: z.string().min(1), start: z.number().min(0).optional(), track: z.string().optional() }`,
      description of Appendix B. Result
      `{ ok: true, clip, applied: <the resolved preset or {}>, summary: h.describe() }`.
    - `use_music`: call `h.placeMusic(p)` instead of `h.useRecurso({ …, category: "musicas" })`.
    - In the system prompt's "How to answer" paragraph replace
      "For background music, transitions, logos and stings, use the resources (list_recursos, use_recurso) and the free music catalog (search_music, use_music)"
      with
      "For background music use the free catalog (search_music, use_music); the person's own reusable media (logos, transitions, stings, music, anything they keep) is in the resources folder (list_recursos, use_recurso)".

### 5.4 The pure text of the library: `src/core/resources-text.ts` (new, pure)

This file turns a `RecursosState` into the texts the assistant reads. Phase 1
needs only `resourcesList`; phase 3 adds the summary. No Node imports.

```ts
export interface ResourceListOptions { folder?: string; query?: string; limit?: number; /** Hide items the assistant cannot use (animations of an engine that is off). */ engines?: { remotion: boolean } }
export interface ResourceListResult {
  dir: string;
  folders: { path: string; files: number; note?: string; preset?: string }[];
  files: { path: string; kind?: string; duration?: number; width?: number; height?: number; tags?: string[]; description?: string; comes_with?: string; with?: string; license?: string; credit?: string; in_project?: string }[];
  /** Files that matched but were left out by `limit`. */
  more?: number;
}
export function resourcesList(state: RecursosState, o?: ResourceListOptions): ResourceListResult
/** A preset in a few words for the model: "keyed #0200F3 · cover · 30% · ducked". "" when empty. */
export function presetText(p: ResolvedPreset | ResourcePreset | undefined): string
/** Every item of the tree, depth-first, in listing order. */
export function flatItems(root: RecursoFolder): RecursoItem[]
/** Every folder of the tree (the root included, path ""), depth-first. */
export function flatFolders(root: RecursoFolder): RecursoFolder[]
```

- `folder`: only items whose `path` starts with `folder + "/"` (`""` or
  absent: everything). Compare case-sensitively; strip a trailing `/`.
- `query`: split on whitespace, lower-case; an item matches when **every**
  word is found in `path + " " + tags.join(" ") + " " + description`,
  lower-cased and with accents removed
  (`s.normalize("NFD").replace(/\p{M}/gu, "")`).
- `limit`: default 200.
- `folders`: every folder under `folder` with its **own** file count, its
  note and `presetText(own)`.
- `presetText` wording, in this order, joined with `" · "`:
  `keyed <color>` · `<fit>` · `<anchor>, <round(width*100)>% wide` ·
  `opacity <n>%` · `<duration>s` (images) · `speed <n>×` · `<round(volume*100)>%` ·
  `ducked` · `muted` · `fade in <n>s` · `fade out <n>s` · `cropped` ·
  `blurred backdrop` · `background removed` · `lower third` ·
  `variables: a, b`.

### 5.5 The page

#### `web/src/api.ts`

```ts
recursos: () => req<RecursosState>("GET", "/api/recursos"),
recursoUrl: (path: string) => `/api/recursos/file?path=${encodeURIComponent(path)}`,
recursosAdd: (folder: string, paths: string[]) => req<{ paths: string[] }>("POST", "/api/recursos/add", { folder, paths }),
recursosFromAsset: (folder: string, assetId: string) => req<{ paths: string[] }>("POST", "/api/recursos/from-asset", { folder, assetId }),
recursosFolder: (path: string) => req<{ path: string }>("POST", "/api/recursos/folder", { path }),
recursosMove: (from: string, to: string) => req<{ path: string }>("POST", "/api/recursos/move", { from, to }),
recursosRemove: (path: string, recursive = false) => req<{ ok: true }>("DELETE", `/api/recursos?path=${encodeURIComponent(path)}${recursive ? "&recursive=1" : ""}`),
recursosImport: …unchanged…,
recursosUpload(folder: string, file: File) → `/api/recursos/upload?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(file.name)}`
```

#### `web/src/ui/recursos.ts` — rewrite `RecursosPanel`

Structure of the DOM (keep the `rec-` prefix; the selectors named here are
used by the tests):

```
div.rec
  div.rec-head
    input[type=search].rec-search          placeholder: t("recursos.search")
    button.rec-add  (iconButton "plus")    data-tip: t("recursos.addTip2")   → the "+" menu
    button.rec-dir  (iconButton "folder")  data-tip: the full path + "\n" + t("recursos.dirTip") → the folder menu
  div.rec-body
    div.rec-folder[data-path="Transitions"]            one per folder, nested by indentation (padding-left = depth × 14px)
      button.rec-toggle[aria-expanded]                 chevron + folder name
      span.count
      (on hover) iconButton "plus" .rec-folder-add     data-tip: t("recursos.addHere")
    div.rec-item[data-path="Transitions/a.mp4"][draggable]
      thumbnail (as today) · div.txt (div.name, div.meta) · div.acts ("Use" button, iconButton "more")
    p.rec-empty                                         only when the whole library has no file
```

Behaviour:

1. **State kept in the panel**: `state: RecursosState | null`,
   `open: Set<string>` (folder paths that are expanded; stored in
   `localStorage` key `chrisCut.recOpen` as a JSON array; when the key is
   missing, the folders directly under the root start open),
   `target: string` (the folder new things go into: the folder row last
   clicked, shown with the class `sel`; `""` at the start),
   `query: string`.
2. **Rendering**: with an empty query, render the tree (a folder's children
   only when it is in `open`). The root's own files come after the folders,
   with no header row. With a query, render a flat list of the items for
   which every word of the query is in the item's `path` (lower-cased,
   accents removed, same rule as `resourcesList`; import and reuse a small
   exported `matches(item, query)` from `src/core/resources-text.ts`), and
   show the item's folder in its meta line.
3. **Item row**: thumbnail exactly as today (image, hover-to-play video,
   play button for audio). `div.meta`: duration · `W×H` · license ·
   `t("recursos.inProject")` when `assetId`. Tooltip of the row: the path and
   the credit (existing `recursos.itemTip`). One **Use** button
   (text `t("music.use")`, class `btn sm`, disabled when `!it.kind`). The
   `more` icon button and a right click on the row open the same menu
   (`openMenu` from `web/src/ui/menu.ts`): **Use**, **Rename…**, **Delete**
   (danger). Nothing else in phase 1.
4. **Folder row**: click on the toggle expands/collapses **and** makes it the
   target. Right click or its `more` button: **Add files…**, **New folder…**,
   **Rename…**, **Delete** (danger).
5. **The "+" menu** (button in the head): **Files…** (`pickFiles`, then
   `api.recursosAdd(target, paths)`), **New folder…** (`prompt(t("recursos.newFolderName"))`,
   then `api.recursosFolder(join(target, name))` and open the parent),
   **Free music…** (switches to the Music tab: add `showTab(tab: string): void`
   to `RecursosEnv` and implement it in `web/src/main.ts` with the function
   the tab buttons already call).
6. **The folder menu** (button `rec-dir`): **Show in the file manager**
   (only when the desktop bridge can do it: search `web/src/desktop.ts` for a
   "show item in folder" / "open path" function; if there is none, leave the
   entry out, do not add a new bridge function in this phase),
   **Change folder…** and **Use the default folder** (both hidden when
   `state.fixed`; the second also hidden when `state.isDefault`).
   Change folder: `pickFolder({ title: t("recursos.chooseDir"), ok: t("common.choose"), start: state.dir })`
   from `web/src/ui/filebrowser.ts` (it already uses the system dialog in the
   desktop app), then `api.saveSettings({ recursosDir: chosen })`. Default:
   `api.saveSettings({ recursosDir: "" })`. The server already swaps the
   `Recursos` object and sends the `recursos` event when the setting changes
   (search `settings.on((s) =>` in `server.ts`); the panel reloads on that
   event. Nothing is moved or copied when the folder changes; projects that
   already use files of the old folder keep working because they point at
   the files themselves.
7. **Rename**: `prompt(t("recursos.renameTo"), currentName)`; for a file keep
   the extension if the person removed it; then
   `api.recursosMove(path, join(parent, newName))`.
8. **Move by dragging inside the panel**: dragging an item row onto a folder
   row (or onto the head area = the root) moves it:
   `api.recursosMove(item.path, join(folder.path, item.name))`. Use the
   existing `RECURSO_MIME` payload to recognise an internal drag. Folders are
   not draggable in phase 1 (rename moves them: a name may not contain `/`,
   so moving a folder to another parent is not offered yet).
9. **Delete**: a file → the existing `confirm(t("recursos.deleteConfirm", …))`.
   A folder → when it is empty, delete without asking; otherwise
   `confirm(tn("recursos.deleteFolderConfirm", count, { name, count }))` and
   `api.recursosRemove(path, true)`.
10. **Files dropped from the system** on a folder row, on an item row (its
    folder) or on the body (the target): highlight the folder row with the
    class `dropping`. In the desktop app take the path of each file from the
    bridge, the way `web/src/ui/import-drop.ts` does
    (`desktop?.pathForFile?.(file)`), and call `api.recursosAdd(folder, paths)`;
    for a file with no path (a browser), `api.recursosUpload(folder, file)`.
    Both paths must work.
11. **Drag to the timeline**: the payload becomes
    `JSON.stringify({ path: it.path })` (no category).
12. **`useRecurso(store, env, item, extra)`** (exported; the signature changes:
    it receives what it needs from the item instead of a category):

    ```ts
    export async function useRecurso(store, env, it: { path: string; preset?: ResolvedPreset; folder: string }, extra: Pick<PlaceOptions, "trackId" | "start"> = {}): Promise<void>
    ```

    `await store.flush()` → `api.recursosImport(it.path)` → `waitForMedia` →
    `placeRecurso(store.project, store.media, { assetId, playhead: env.time(), preset: it.preset, trackName: lastSegment(it.folder) || undefined, ...extra })`
    → `store.apply(project)` and select the clip. One `store.apply` = one undo.
    Also export
    `useMusic(store, env, path)` that does the same with `placeMusic(…, { assetId, duration: env.duration() })`.
13. A drop on the timeline only knows the path. In `web/src/main.ts`,
    `dropRecurso(path, trackId, start)` asks the panel for the item
    (`recursos.itemOf(path)`, which looks in the loaded state; if the state
    is not loaded, `await recursos.load()` first) and calls `useRecurso`.
14. **Empty library**: one line, `p.rec-empty`, `t("recursos.emptyAll")`.
    No hint sentences per folder (delete `recursos.hintTransicoes`,
    `hintLogos`, `hintVinhetas`, `hintMusicas`, `emptyMusic` and their uses).
15. **Truncated**: when `state.truncated`, a small warning badge in the head
    (`inlineIcon("warning", 14, t("recursos.truncated"))`); no sentence.
16. Icon names: use only names that exist in `ICON_NAMES`
    (`web/src/ui/icons.ts`). `plus`, `folder`, `search`, `pencil`, `trash`,
    `warning`, `refresh`, `eyedropper`, `sparkle`, `motion` exist. If there
    is no icon for "more" (three dots), add one to `PATHS` in that file.

#### Other page files

- `web/src/ui/timeline.ts`: `TimelineEnv.dropRecurso(path: string, trackId: string | undefined, start: number): void`;
  in `onDrop` read `{ path }` from the payload.
- `web/src/main.ts`: update `dropRecurso`; pass `showTab` in `recursosEnv`.
- `web/src/ui/music.ts`: replace the two `useRecurso(…, "musicas")` calls
  with `useMusic(this.store, this.env, path)`.
- `web/src/ui/library.ts` (`saveToRecursos`): the menu lists the library's
  folders instead of the four categories: load `api.recursos()`, then one
  entry per folder of the first two levels (indent the second level with two
  spaces in the label) plus a first entry for the root labelled with the
  root's name; on click `api.recursosFromAsset(folder.path, assetId)` and the
  message `t("library.kept", { label: folder.name })`. Change `library.kept`
  to say "Library" (`Saved in Library › {label}.` / pt `Guardado em Biblioteca › {label}.`).
- `web/index.html`: the tab button keeps `data-tab="recursos"`; change its
  label key to a new `recursos.tab` and its title key `top.recursosTab` to
  the new text of section 10.
- `web/src/ui/settings.ts` and `web/src/onboarding.ts`: the label
  `settings.recursosDir` becomes "Library folder" (section 10). No logic change.
- CSS: find the stylesheet with the `.rec-` rules
  (`grep -rn "\.rec-cat" web/src/styles`) and adapt: remove `.rec-cat*`,
  add `.rec-head`, `.rec-folder` (`.sel`, `.dropping`), `.rec-search`.
  Follow the look of the Media tab's list; no new colours (use the existing
  CSS variables).

### 5.6 Skills and catalog texts that would become false in this phase

The placement rules are gone, so every text that describes them must change
**in this phase** (the full rewrite of the skills comes in phase 3; here only
remove what stopped being true):

- `src/core/capabilities.ts`, entry `resources`: title
  `"Resources (the person's own reusable media)"`; `what`:
  `"The person's own reusable media, shared between projects, in a folder they organise as they like (logos, transitions, stings, music, anything): each file can come with clip settings already applied (a chroma key in its background colour, a size and corner, a volume). It is placed at the playhead or at a time you give."`.
  Also the `chromaKey` entry that says "it is also how the chroma-key
  transitions of the resources work": keep it (still true).
- `assets/agent-skills/chriscut/SKILL.md`: the table row
  "The person's own logo, sting or transition" → third column
  `their resources folder is shared between projects: look there before drawing a new one; a file comes with its own settings (key, size, volume)`;
  the paragraph "**The person's resources** (`list_recursos`, `use_recurso`): transitions (a clip on a green or blue background, keyed over the cut nearest the playhead), …" →
  `- **The person's resources** (\`list_recursos\`, \`use_recurso\`): reusable media of their own, in folders they organise. \`use_recurso\` puts the file at the playhead, or at the \`start\` you give, with the settings the file carries (the result's \`applied\`). It does not choose the moment: a transition goes over a cut because you give the cut's time minus half the clip's length; a logo lasts the whole video because you set the clip's \`duration\` after placing it. Their own material beats anything you would draw.`
- `assets/agent-skills/chriscut-audio/SKILL.md`, the line with
  "category music; `use_recurso` places it" →
  "in the person's resources (`list_recursos` with `query` or their music folder; `use_recurso` places it at the time you give, then set its length)".
- `assets/agent-skills/chriscut-framing/SKILL.md`, "**A logo**": keep, and
  add "(`use_recurso` applies the size and corner the file carries)".
- Check `test/agent-skills.test.ts`: the strings it asserts
  (`list_recursos` in the audio skill, and so on) must still be present.

### 5.7 Tests for phase 1

Edit **`test/recursos.test.ts`**:

1. `describe("placing recursos")` — replace the four tests with:
   - `"a file goes at the playhead on a new track, with its preset"`: preset
     `{ chromaKey: { color: "blue" }, fit: "cover" }`, playhead 4.6 →
     `clip.start` is 4.6 snapped to the frame, `chromaKey.color === "blue"`,
     `similarity` 0.15, `transform.fit === "cover"`, the track is new, on top
     and named after `trackName`.
   - `"place: a corner and a width, in any frame"`: the 400×200 image with
     `STARTER_PRESETS.logos` in 1080×1920 → `scale` ≈ 0.594, `x` 918 ± 1,
     `y` 102 ± 1, `opacity` 0.9; the same preset in 1920×1080 → the right
     edge of the picture is `1920 - round(0.04 * 1920)` ± 1.
   - `"an explicit track and time are respected"`.
   - `"audio goes on a new track at the bottom"`.
   - `"nothing else moves"`: the other clips and the subtitles are deep-equal
     before and after.
   - `"placeMusic: whole video, 30% volume, ducking, fade out"` (the old
     music test, calling `placeMusic`).
2. New `describe("resource presets")` (pure): `resolvePreset` rules R1 to R3
   (replace, `null` removes, the name hint only for inherited colours);
   `applyPreset` with every key → `ClipSchema.parse` passes;
   `ResourcePresetSchema` refuses an unknown key.
3. New `describe("the resources folder")` (server only, `Recursos` object and
   `startServer` with `recursosDir`):
   - the tree: nested folders, an empty folder, a dot folder that is hidden,
     a `.txt` that is ignored, sorting;
   - the migration (section 4.5's test);
   - seeding: an empty folder gets the four starter folders; a folder with
     one file gets none;
   - `add` copies into a nested folder (the original is still there, the
     copy has a free name on a clash);
   - `folder`, `move` (file, folder with sidecar keys rewritten), `DELETE`
     (file, empty folder, non-empty without and with `recursive`);
   - refusals: `..`, an absolute path, a reserved name, moving a folder into
     itself, overwriting; each with its status;
   - a symbolic link to a directory is not followed (skip the test on
     Windows: `it.skipIf(process.platform === "win32")`).
4. `describe("resources and music in the editor")` (Playwright):
   - replace "creates the category folders" with "shows the folder tree":
     the four starter folders are rows (`.rec-folder .rec-toggle` texts, in
     alphabetical order), expanded;
   - keep the three music tests unchanged (they must pass as they are: the
     Music tab still places with `placeMusic`; the folder on disk is still
     `Music`);
   - replace "a logo and a transition … go where they belong" with
     "a file is used at the playhead with its folder's preset": copy the
     green transition into `Transitions/`, seek to 1.9, click Use → a clip
     with `start` 1.9 (± one frame), `chromaKey.color === "green"`,
     `transform.fit === "cover"`; the logo in `Logos/` → `transform.fit === "none"`,
     `opacity` 0.9, `x` right of the centre; the playhead did not move;
   - new: "a new folder, a file added into it, renamed, deleted" through the
     page's menus (accept the `prompt` with `page.on("dialog", d => d.accept("Stings"))`
     for that test only);
   - new: "search filters by name";
   - new: "the folder can be changed from the panel": start a second server
     **without** the `recursosDir` option (it then uses the worker's
     `CHRISCUT_RECURSOS` folder), `PATCH` the setting through the page's menu
     is hard to drive (system dialog), so call
     `fetch(url + "/api/settings", { method: "PATCH", … { recursosDir: other } })`
     (look at how another test saves a setting for the exact route and verb)
     and `expect.poll` that the panel shows the other folder's files; then
     set `""` and poll for the first folder again.
5. `test/capabilities.test.ts`, `test/agent-skills.test.ts`,
   `test/auto-edit*.test.ts`, `test/chat-flow.test.ts`: run them; fix only
   what this phase's text changes broke.

Wait for states with `expect.poll` / `waitForFunction`, never a fixed sleep.
Use `freshDir("recursos")` (already there) for every folder.

### 5.8 Documentation for phase 1

- `docs/guide/resources-and-music.md`: rewrite the Resources half as
  "Library": the folder, subfolders, adding (copies), changing the folder,
  Use and drag, what the four starter folders come with. Replace
  `docs/screenshots/resources.png` only if you can take a real screenshot of
  the built app; otherwise leave the old image and say so in the pull request.
- `docs/ARCHITECTURE.md`: the lines for `core/place-recurso.ts`,
  `server/recursos.ts`, `src/ui/recursos.ts`, the "resources folder is
  global" paragraph and the routes list; add `core/resource-preset.ts` and
  `core/resources-text.ts` to the list of pure files.
- `CLAUDE.md`: add `src/core/resource-preset.ts` and
  `src/core/resources-text.ts` to the list of files that must not import
  Node, and add this paragraph after the "Google Drive" one:

  > - Library (the "Resources" of the code: `recursos`): the folder the person chose (`recursosDir`) is shown as it is on disk, to any depth (`src/server/recursos.ts`; `.recursos.json` at its root keeps credits, tags, descriptions and **presets**, per file and per folder; keys always with `/`). A preset (`src/core/resource-preset.ts`, pure) is what a clip made from the file gets (chroma key, fit, corner and width as fractions of the frame, volume…); folders pass theirs down (`resolvePreset`). "Use" and a drop put **one clip where asked, with the preset** (`src/core/place-recurso.ts`): no placement rules. Adding always copies into the folder. The Music tab places with `placeMusic`. For the assistant it stays "resources" (`list_recursos`, `use_recurso`, …; plan: `docs/PLAN-LIBRARY.md`). Covered in `test/recursos.test.ts`.

### 5.9 Done when

- [ ] A folder made in the file manager inside the library, three levels
      deep, shows in the tab with its files after a reload.
- [ ] "+" › Files… copies into the selected folder; the original stays.
- [ ] Use on a file of `Transitions` gives a keyed, covering clip at the
      playhead; on a file of a brand-new folder gives a plain clip.
- [ ] The Music tab's "Download and use" behaves exactly as before.
- [ ] Changing the folder from the panel shows the other folder's content.
- [ ] No sentence of explanation is on screen in the tab.
- [ ] `npm run typecheck`, `npm test`, `npm run build` pass.
- [ ] `git grep -n "RecursoCategory\|transicoes\|vinhetas"` finds nothing in
      `src/` and `web/` except i18n keys `cat.*` still used for track and
      folder names.

---

## 6. Phase 2 — a file that comes ready (presets in the app)

**Goal.** The person can say, per file or per folder, what a clip made from it
comes with; can describe and tag files; can turn the selected clip of the
timeline into a library item that reproduces it.

### 6.1 Server

1. `Recursos.update(rel: string, patch: MetaPatch): Promise<void>` in
   `src/server/recursos.ts`:

   ```ts
   export interface MetaPatch {
     tags?: string[] | null;
     description?: string | null;
     /** Folders only. */
     note?: string | null;
     /** Replaces the item's OWN preset. {} or null: no preset of its own. */
     preset?: ResourcePreset | null;
     credit?: string | null;
     license?: string | null;
     source?: string | null;
   }
   ```

   - `rel` must exist (404). A directory → the entry is `folders[rel]`
     (`""` = the root is allowed here); a file → `files[rel]`.
   - A key that is `undefined` is left as it is; `null` or an empty value
     removes it.
   - Limits (export them as constants; refuse with 400 and the key
     `recursos.badMeta`): at most 12 tags, each 1 to 40 characters after
     trimming, no line breaks, duplicates (ignoring case) removed;
     `description` at most 300 characters and `note` at most 200, both with
     whitespace runs collapsed to one space; `credit` 500, `license` 80,
     `source` 500.
   - `preset` goes through `ResourcePresetSchema.parse` (a zod error becomes
     a 400 with the first issue's path and message). A preset with no keys is
     stored as absent.
   - `note` on a file and `tags` / `description` on a folder are refused (400).
   - All through `change()`.
2. Route `PATCH /api/recursos/meta` body `{ path: string } & MetaPatch` →
   `{ ok: true }`, `recursosChanged()`.
3. `POST /api/recursos/from-asset` accepts an optional `clip` (a clip id of
   the open project that plays `assetId`; 400 when it does not) and an
   optional `name` (a file name for the copy, checked with `safeSegment`,
   the original extension forced). After copying, when `clip` is given, the
   server stores `presetFromClip(clip, …)` (section 6.2) as the new file's
   own preset. Response `{ paths: [rel] }` as before.

### 6.2 `presetFromClip` (pure, in `src/core/resource-preset.ts`)

```ts
export function presetFromClip(clip: Clip, o: { source: { width: number; height: number }; frame: { width: number; height: number }; kind: "video" | "image" | "audio" }): ResourcePreset
```

It is the inverse of `applyPreset`. Write a key only when the clip differs
from a fresh clip's default:

| Clip | Preset |
| --- | --- |
| `chromaKey` present and `enabled !== false` | `chromaKey: { color, similarity, blend }` |
| picture (video, image), `source.width > 0` | see "geometry" below |
| `transform.opacity !== 1` | `opacity` |
| `transform.rotation !== 0` | `rotation` |
| image clip | `duration: clip.duration` |
| `speed` set and `!== 1` | `speed` |
| `audio.volume !== 1` / `muted` / `fadeIn` / `fadeOut` / `duck` present | `audio: { … only those …, duck: true }` |
| `transitionIn` present and not a cross dissolve (`cross !== true`) | `fadeIn: transitionIn.duration` |
| `transitionOut` likewise | `fadeOut` |
| `crop` with any side `> 0` or `feather > 0` | `crop` |
| `backdrop` present | `backdrop: true` |
| `cutout` present | `cutout: true` |
| `role` | `role` |
| `variables` with at least one key | `variables` |

Never captured (say so in the function's comment): `keyframes`, `reframe`,
`autoZoom`, `audio.voice`, `transcript`, `in` / `out`, `start`, `track`, `name`.

**Geometry.** `box = placeClip(source, frame, clip.transform)`,
`W = frame.width`, `H = frame.height`.

- If `|box.cx - W/2| <= 1` and `|box.cy - H/2| <= 1` and
  `clip.transform.scale === 1`: write only `fit: clip.transform.fit`.
- Otherwise write `place`:
  - horizontal: `box.cx < W/3` → `left`; `box.cx > 2W/3` → `right`; else centre;
  - vertical: `box.cy < H/3` → `top`; `box.cy > 2H/3` → `bottom`; else centre;
  - `anchor` = the two joined as in `PLACE_ANCHORS` (`top-left`, `top`,
    `left`, `center`, …);
  - `width = box.width / W`, 4 decimals;
  - `margin`: for `left` `(box.cx - box.width/2) / W`; for `right`
    `(W - box.cx - box.width/2) / W`; when the horizontal part is centre: for
    `top` `(box.cy - box.height/2) / W`, for `bottom`
    `(H - box.cy - box.height/2) / W`; for `center` `0.04`. Clamp to
    `[0, 0.45]`, 4 decimals.
  - Do not write `fit` (a `place` with `width` decides it).

This is an approximation for clips placed at arbitrary points (a corner
anchor has one margin for both axes). That is accepted: the preset describes
"a corner and a size", not pixels. Test the round trip:
`applyPreset(fresh, presetFromClip(c))` gives the same box as `c` within 2 px
for the nine anchors with equal margins, and within the margin difference
otherwise.

### 6.3 The page

#### The item dialog: new file `web/src/ui/recurso-dialog.ts`

`openRecursoDialog(target: { item: RecursoItem } | { folder: RecursoFolder }, env: { store: EditorStore; folders: RecursoFolder[]; reload(): Promise<void>; message(text, kind): void }): void`

A `<dialog class="rec-dialog">` (look at an existing dialog for the shell,
for example `web/src/ui/reframe-dialog.ts`: header with the title and a close
icon button, body, footer). Title: the file or folder name. No paragraph of
explanation anywhere; every explanation is a tooltip.

Body, top to bottom:

1. Files: the list's thumbnail element, on the left of the first fields.
2. Files: **Tags** (`input` where Enter or a comma makes a chip; a chip has a
   ✕) and **Description** (one-line `input`, `maxlength` 300).
   Folders: **Note** (one-line `input`, `maxlength` 200).
3. A section titled `t("recursos.comesWith")` with the ⓘ tooltip
   `t("recursos.comesWithTip")` (use `section([title, tip], …)`, exported
   from `web/src/ui/inspector.ts`). Its rows are switch lines whose controls
   show only while on. `fxRow` in `inspector.ts` is a private method: copy its
   markup and class names into a small local `switchRow(label, state, controls)`
   so the look is the same; do not import the inspector class.

   | Row (label key) | Shown for | Controls while on | Preset key |
   | --- | --- | --- | --- |
   | `recursos.pChroma` | video, image, folders | colour (`<input type="color">` plus a select: green, blue, magenta, custom), similarity slider 0.01 to 1, edge slider 0 to 1 | `chromaKey` |
   | `recursos.pFit` | video, image, folders | select: contain, cover, fill, original size | `fit` |
   | `recursos.pPlace` | video, image, folders | a 3×3 grid of nine buttons (the anchor), width % (1 to 200), margin % (0 to 45) | `place` |
   | `recursos.pOpacity` | video, image, folders | % slider | `opacity` |
   | `recursos.pDuration` | image, folders | seconds | `duration` |
   | `recursos.pVolume` | audio, video with sound, folders | % (0 to 400) | `audio.volume` |
   | `recursos.pDuck` | the same | (no control) | `audio.duck` |
   | `recursos.pFadeIn`, `recursos.pFadeOut` | everything | seconds | `fadeIn`, `fadeOut` |

   `fit` and `place` with a width exclude each other: turning one on turns
   the other off.

   Keys with no row (`rotation`, `speed`, `crop`, `backdrop`, `cutout`,
   `role`, `variables`, `audio.muted`, `audio.fadeIn/Out`): when the own
   preset has any, show one line of small removable chips after the rows
   (chip text from `recursos.pk.<key>`, a ✕ removes the key). They come from
   "Copy from clip" or from the assistant and must survive a save untouched.

   **Inheritance in a row.** Let `own` be the item's own preset and `inh` the
   preset resolved from its folders only
   (`resolvePreset(chainWithoutTheItem)`; compute it in the page from
   `env.folders`).
   - `own[key]` is a value → switch on, controls show it.
   - `own[key] === null` → switch off.
   - `own[key]` absent and `inh[key]` present → switch on, controls show the
     inherited value, and a folder badge next to the label
     (`inlineIcon("folder", 12, t("recursos.fromFolder", { folder }))`).
     Changing a control makes it the item's own value (the badge goes).
     Switching it off writes `null`.
   - `own[key]` absent and nothing inherited → switch off. Switching on
     writes the editor's default for that row (chroma: green, 0.15, 0.08;
     fit: cover; place: top-right, 22 %, 4 %; opacity 100; duration 5;
     volume 100; fades 1 s).

4. Footer: **Copy from clip** (`recursos.copyFromClip`; enabled only when one
   clip is selected in the timeline, tooltip `recursos.copyFromClipTip`;
   it fills the rows with
   `presetFromClip(clip, { source: store.media[clip.asset], frame: frameSize(store.project), kind })`
   and saves nothing yet), then **Cancel** and **Save** (primary). Buttons do
   not wrap (`white-space: nowrap`).
5. Save: `api.recursosMeta(path, { tags, description, note, preset: own })`,
   close, `env.reload()`. An error stays in the dialog as a toast
   (`env.message(…, "error")`), the dialog does not close.

Add `recursosMeta: (path: string, patch: MetaPatch) => req<{ ok: true }>("PATCH", "/api/recursos/meta", { path, ...patch })`
to `web/src/api.ts`.

#### The list

- Item and folder menus get **Comes with…** (`recursos.comesWithMenu`),
  which opens the dialog. Double click on an item row opens it too.
- An item whose resolved preset has any key shows one small badge after the
  name: `inlineIcon("sparkle", 12, tip)` where `tip` is the localised list of
  what it comes with (build it in the page with the `recursos.pk.*` keys; do
  **not** use `presetText`, which is English for the model). When the preset
  has a chroma key, the badge is instead a 10 px round swatch of the key
  colour (`CHROMA_PRESETS[color] ?? color`) with the same tooltip.
- Tags are not drawn in the row (density). They are searched: the search
  field now matches path, tags and description (`matches`).

#### Saving a clip from the timeline

In the clip's context menu (`web/src/ui/timeline.ts`, the method
`onContextMenu`; find where the clip entries are built) add
**Save to library…** (`recursos.saveClip`). It opens the same folder menu the
Media tab uses (move the Media tab's folder menu into an exported function of
`web/src/ui/recursos.ts`, `pickLibraryFolder(x, y): Promise<string | null>`,
and use it in both places), then calls
`api.recursosFromAsset(folder, clip.asset, clip.id)` and shows
`t("library.kept", { label })`. For animation assets the entry is disabled
until phase 5.

### 6.4 Tests for phase 2

- Pure (`test/recursos.test.ts`, `describe("resource presets")`):
  `presetFromClip` table above, key by key; the round trip; nothing captured
  from keyframes.
- Server: `PATCH /api/recursos/meta` (tags normalised, limits refused, preset
  validated, `null` removes, folder note, unknown sidecar keys preserved);
  `from-asset` with `clip` stores the preset.
- Playwright: open the dialog from the menu; turn Chroma on, pick blue, save
  → Use → the clip has `chromaKey.color === "blue"`; a folder preset shows as
  inherited in a file's dialog (folder badge) and switching it off writes
  `null` (the clip then has no chroma key); "Copy from clip" with a clip
  moved to a corner fills Size and corner; search finds a file by a tag;
  "Save to library…" on a clip with a chroma key creates the file and its
  preset.
- No new keyboard shortcut is added in any phase (nothing to change in `web/src/ui/shortcuts.ts`).

### 6.5 Docs

`docs/guide/resources-and-music.md`: a section "A file that comes ready"
(the dialog, folders pass down, copy from clip, save a clip).
`docs/ARCHITECTURE.md`: `web/src/ui/recurso-dialog.ts`, the `meta` route.
The `CLAUDE.md` paragraph of phase 1: add "the item dialog is
`web/src/ui/recurso-dialog.ts`; `presetFromClip` is the inverse of
`applyPreset` (keep the two in step when a preset key is added)".

### 6.6 Done when

- [ ] A file can be given a chroma key in a custom colour; using it gives a
      clip keyed in that colour.
- [ ] A folder preset applies to every file under it, at any depth, and a
      file can switch one inherited effect off.
- [ ] A clip arranged on the timeline can be saved to the library and used
      in another project with the same look (key, corner, size, volume).
- [ ] The dialog has no explanatory sentence.
- [ ] `npm run typecheck`, `npm test`, `npm run build` pass.

---

## 7. Phase 3 — the assistant

**Goal.** The assistant always knows what the library holds (in outline),
can list it in full, use, add and edit items; an auto edit gets the full list.

### 7.1 A cheap outline of the folder

The summary is written into every system prompt, so it must not probe files.

1. Move the extension lists to the pure file `src/core/resources-text.ts`:
   `VIDEO_EXT`, `IMAGE_EXT`, `AUDIO_EXT` (three regexes whose union is
   exactly today's `MEDIA_EXT`) and
   `kindOfName(name: string): "video" | "image" | "audio" | undefined`.
   `src/server/recursos.ts` builds `MEDIA_EXT` from them (same matches as
   today; add a unit test that lists every extension).
2. `Recursos.outline(): Promise<ResourceOutline>`: the same walk as `list()`
   (same skips and limits) with **no** `stat` and no probe: only `readdir`
   and the sidecar.

   ```ts
   // src/core/resources-text.ts
   export interface ResourceOutline {
     dir: string;
     total: number;
     folders: { path: string; counts: { video: number; image: number; audio: number; animation: number }; note?: string; own?: ResourcePreset }[];
     truncated?: boolean;
   }
   ```

   `folders` holds every folder (the root first, path `""`), with the count
   of files **directly** in it.
3. Pure `resourcesSummary(o: ResourceOutline, opt: { engines: { remotion: boolean } }): string`
   returns the text **inside** the `<resources>` block (Appendix C). Limits:
   at most 40 folder lines (the ones with the most files first when there are
   more; then one line `… and N more folders`), a note cut at 120
   characters, the whole text at most 4,000 characters.

### 7.2 The block in the prompt (`src/server/chat.ts`)

1. `ChatHost` gets `resourcesSummary?(): Promise<string>`; the server
   implements it with
   `resourcesSummary(await recursos.outline(), { engines: { remotion: remotionOn() } })`.
2. `systemPrompt(h, memory, candidates, resources = "")`: add, right before
   the `## Memories` heading:

   ```
   ## The person's resources
   <resources>
   ${resources}
   </resources>
   ```

   (omit the whole section when `resources` is empty, which only happens
   when the host has no `resourcesSummary`).
3. In the turn (search `const memory = await this.host.readMemory();`), read
   `const resources = (await this.host.resourcesSummary?.().catch(() => "")) ?? "";`
   and pass it to both `systemPrompt(…)` calls.
4. ACP agents get the instructions once, so do for resources what is done
   for memories (search `memoriesNow`): a field `private resourcesSeen: string | null = null`
   (reset wherever `memorySeen` is reset), and

   ```ts
   const resourcesNow = !st.fresh && this.resourcesSeen !== null && this.resourcesSeen !== resources
     ? `<resources-now>\n${resources}\n</resources-now>\n\n` : "";
   this.resourcesSeen = resources;
   ```

   placed after `memoriesNow` in the prompt string. The Claude path rebuilds
   the system prompt for every message, so it needs nothing else.

### 7.3 The tools: new file `src/server/recursos-chat.ts`

A `ChatExtension` (see `src/server/chat-extensions.ts`; `src/server/reframe-chat.ts`
is a good example of the shape: header comment, host interface, `tools`,
`label`). **Move** `list_recursos` and `use_recurso` out of `chat.ts` into it
(delete them there, delete `ChatHost.listRecursos` and `ChatHost.useRecurso`,
delete their two cases in the label `switch` of `chat.ts`; keep
`ChatHost.placeMusic` and `downloadMusic`, which `use_music` needs).

```ts
export interface RecursosChatHost {
  state(): Promise<RecursosState>;
  engines(): { remotion: boolean };
  project(): Project;
  playhead(): number;
  describe(): unknown;
  /** Imports the file into the project and places it (one updateProject, reason "chat"). */
  use(o: { path: string; start?: number; track?: string }): Promise<{ clipId: string; also?: string; applied: ResolvedPreset }>;
  /** Copies into the library. `from` is exactly one of: a path on this computer, an asset id, a clip id. */
  add(o: { from: { path?: string; asset?: string; clip?: string }; folder: string; name?: string; meta: MetaPatch; allowDuplicate?: boolean }): Promise<{ path: string; duplicateOf?: string; noticed?: { chroma?: string } }>;
  update(o: { path: string; meta: MetaPatch; moveTo?: string }): Promise<{ path: string }>;
}
export function recursosChatExtension(h: RecursosChatHost): ChatExtension
```

Register it in `src/server/server.ts` next to the others
(`chatExtensions.push(recursosChatExtension({ … }))`), building the host from
what already exists there (`recursos`, `importRecurso`, `placeRecurso`,
`updateProject`, `snapshot`, `assetPath`).

The four tools (descriptions in Appendix B; shapes here):

| Tool | Shape (zod) |
| --- | --- |
| `list_recursos` | `{ folder?: string, query?: string, limit?: int 1..500 }` |
| `use_recurso` | `{ path: string, start?: number ≥ 0, track?: string }` |
| `add_recurso` | `{ path?: string, asset?: string, clip?: string, folder?: string, name?: string, tags?: string[], description?: string, preset?: object, credit?: string, license?: string, source?: string }` |
| `update_recurso` | `{ path: string, tags?: string[], description?: string, note?: string, preset?: object \| null, move_to?: string, credit?: string, license?: string, source?: string }` |

Behaviour:

- Every refusal is an `errorResult("…")` in English that says what to do
  next (the model reads it). Never throw out of `run`.
- `list_recursos` → `textResult(resourcesList(await h.state(), { folder, query, limit, engines: h.engines() }))`.
- `use_recurso`: the path must be an item of the state (else: "No such file
  in the resources: … Call list_recursos."); `track` must exist. Result:
  `{ ok: true, clip, also?, applied, start, summary: h.describe() }`.
- `add_recurso`:
  - exactly one of `path`, `asset`, `clip` (else an error naming the three);
  - `path`: absolute, or relative to the project folder
    (`path.resolve(projectDir, p)`); must be an existing file with a media
    extension (phase 5 adds animation folders);
  - `asset`: an asset id of the project; its file is copied;
  - `clip`: a clip id; its asset's file is copied and, unless `preset` was
    given, `presetFromClip` becomes the item's preset;
  - `folder` default `""`; created when missing; each segment through
    `safeSegment`;
  - `preset` is validated with `ResourcePresetSchema`; the zod message goes
    back to the model;
  - result `{ ok: true, path, folder, comes_with: presetText(resolved) }`.
- `update_recurso`: `path` may be a file or a folder (`""` is the root, for
  its note and preset). `preset` replaces the item's own preset (`null` or
  `{}` removes it). `move_to` is the new relative path (rename or move),
  done after the metadata. Result `{ ok: true, path, comes_with }`.
- `label(name, input)`: `chatSrv.toolRecursos` (exists),
  `chatSrv.toolUseRecurso` (exists), new `chatSrv.toolAddRecurso`
  (`{name}`) and `chatSrv.toolUpdateRecurso` (`{base}`), section 10.
- No tool deletes. A model that wants a file gone tells the person, or uses
  its shell, which goes through the existing approval prompt.

`needsApproval` already lets every `mcp__editor__*` tool run without asking;
nothing to change there. The resources folder is already in `extraDirs`.

### 7.4 Auto edit gets the full list

1. Pure, in `src/core/resources-text.ts`:
   `resourcesLines(state: RecursosState, o: { engines: { remotion: boolean }; maxFiles?: number; maxChars?: number }): string[]`
   — one line per file, in listing order (format in Appendix C), default
   limits 150 files and 12,000 characters; when it stops early the last line
   is `… and N more files: list_recursos`.
2. `src/core/auto-edit.ts`, `autoEditBlock(options, ctx, o)`: `o` gets
   `resources?: string[]`. When it has lines, add after the line that starts
   with `files on the timeline:`:

   ```
   resources (the person's own reusable media, not on the timeline; use what fits before making or downloading anything new; place with use_recurso):
   <the lines>
   ```

   With no lines, add nothing.
3. `src/server/auto-edit.ts`: `AutoEditHost` gets
   `resources?(): Promise<string[]>`; `block()` reads it
   (`.catch(() => [])`) and passes it on. The server implements it with
   `resourcesLines(state, …)` from `recursos.list(assetOf)`.
4. The chip `endLogo` already says "from the timeline or the resources":
   leave it.

### 7.5 The capability catalog (`src/core/capabilities.ts`)

The `resources` entry becomes:

```ts
{
  id: "resources",
  title: "Resources (the person's own reusable media)",
  what: "The person's reusable media, shared between projects, in folders they organise: logos, transitions, stings, music, lower thirds, anything they keep. Each file can come with clip settings already applied (a chroma key in its background colour, a size and corner, a volume). List, place at a time, add a file or a clip of the timeline to it, and edit what a file comes with.",
  how: { skill: "chriscut", tools: ["list_recursos", "use_recurso", "add_recurso", "update_recurso"], note: "the <resources> block of the instructions lists the folders; the whole list is in <auto-edit> during an auto edit" },
  ways: instant,
  extension: true,
},
```

Look at how other entries write `skill`, `extension` and `ways` and follow
them exactly (if `how.skill` must be a specialist skill's name, leave it
out). Then in `test/capabilities.test.ts` add
`resources: ["list_recursos", "use_recurso", "add_recurso", "update_recurso"]`
to `EXTENSION_TOOLS`. Run the test: its messages say what is missing.

### 7.6 Skills (English; keep every tool name exact)

`assets/agent-skills/chriscut/SKILL.md` (the base skill, part of every
system prompt):

1. In the routing table, the row "The person's own logo, sting or
   transition": tools column `list_recursos` + `use_recurso`; last column:
   `their resources are shared between projects: the <resources> block lists the folders; look there before drawing or downloading anything`.
   Add a row: `Keep something for other projects (a logo, a lower third, a clip as it is on the timeline) | add_recurso | the file is copied; a clip keeps its look as the file's settings`.
2. Replace the "**The person's resources**" bullet with a section:

   ```markdown
   ## Resources

   The person's own reusable media, in a folder they organise as they like and share between projects (the interface calls it the Library tab). The `<resources>` block of the instructions lists its folders with how many files each has, their note and what their files come with; `<resources-now>` replaces it when it changes during a conversation. An auto edit's `<auto-edit>` block lists every file.

   - **Find**: `list_recursos` with a `folder` or a `query` (words of the name, the tags or the description). Do not list everything when the block already tells you which folder to look in.
   - **Use**: `use_recurso` puts ONE clip at the playhead, or at the `start` you give, on a new track or the `track` you give, with the settings the file carries (the result's `applied`: a chroma key, a size and corner, a volume…). It never chooses the moment for you. A transition goes over a cut because you pass the cut's time minus half the clip's length. A logo stays for the whole video because you set the clip's `duration` afterwards. A sting at the start means making room first.
   - **Their material first**: when the resources have a logo, a lower third, a transition or music that fits, use it before drawing or downloading another. A memory may say which.
   - **Keep**: when the person asks to keep something for later ("save this lower third", "add this logo to my library"), `add_recurso` with the file's `path`, an `asset` or a `clip`. A `clip` keeps how it looks on the timeline (key, corner, size, volume) as the file's settings. Give it `tags` and a one-line `description` in the person's language: that is what you and they search by. Put it in the folder where its kind already lives (see the block); make a new folder only when none fits.
   - **What a file comes with**: `update_recurso` with `preset` replaces the file's own settings; folders pass theirs down to every file under them, and a `null` key switches an inherited one off. Change a file's settings when the person asks for it to "always" come some way; a change for this video only is made on the clip.
   - Never delete a file of the resources by yourself. Add only what the person has the right to use; keep `credit`, `license` and `source` when you know them.
   ```

3. In "Institutional" (the style line that says "from the memories and the
   resources"): keep.

Other skills:

| File | Change |
| --- | --- |
| `assets/agent-skills/chriscut/references/styles.md` | lines that say "the resources folder (`list_recursos`)": keep the tool name; add "(see the `<resources>` block)" once. |
| `assets/agent-skills/chriscut-audio/SKILL.md` | "Is there music already?": "…or in the person's resources (the `<resources>` block shows their music folder; `list_recursos` lists it; `use_recurso` places a file at the time you give, with the volume and ducking it carries)". "Changing the music": keep. |
| `assets/agent-skills/chriscut-auto-edit/SKILL.md` | the step that lists `animations` ("transitions (resources first: `list_recursos`, `use_recurso`)"): "transitions (the person's own first: the `resources` lines of the `<auto-edit>` block; `use_recurso` with the cut's time)". "Music last": "the timeline's or the resources' own first (the `resources` lines)". Add one sentence to the step that reads the block: "The block's `resources` lines are the person's own logo, transitions, lower thirds and music: prefer them, and say in the report which ones you used." |
| `assets/agent-skills/chriscut-framing/SKILL.md` | "A logo": "the person's own from the resources (`use_recurso` applies the size and corner the file carries; move it with `transform` only for this video)". |
| `assets/agent-skills/chriscut-hyperframes/SKILL.md` | the line about music and sound effects: keep; phase 5 adds the animation models. |

`docs/PLAN-AI-EXPERIENCE.md`, Appendix B (the list of names the skills use):
add `list_recursos`, `use_recurso`, `add_recurso`, `update_recurso`,
`<resources>`, `<resources-now>`, and the `resources (` line of the
`<auto-edit>` block.

`test/agent-skills.test.ts`: in the test "the base skill and the framing,
audio and footage skills…", add to the base skill's list of required strings
`"## Resources"`, `"add_recurso"`, `"update_recurso"`, `"<resources>"`; to
the auto edit skill's list `"resources"`.

`CLAUDE.md`, the paragraph "Assistant skills by subject": add `add_recurso`,
`update_recurso`, `<resources>`, `<resources-now>` to the names in
parentheses that must not be renamed without changing the skills; and extend
the Library paragraph of phase 1 with: "The assistant: `src/server/recursos-chat.ts`
(a `ChatExtension`: `list_recursos`, `use_recurso`, `add_recurso`,
`update_recurso`), the `<resources>` outline in every system prompt
(`Recursos.outline`, `resourcesSummary` in `src/core/resources-text.ts`;
`<resources-now>` for ACP agents when it changes) and the full list in the
`<auto-edit>` block (`resourcesLines`). Keep the base skill's "Resources"
section in step. Covered in `test/recursos-chat.test.ts`."

### 7.7 Tests for phase 3

New `test/recursos-chat.test.ts` (use `toolCaller()` from
`test/tool-caller.ts`, `startServer` with `recursosDir` in a `freshDir` and
`agentQuery: tools.query`; look at `test/narration.test.ts` for the pattern):

- `list_recursos`: everything; a `folder`; a `query` matching a tag and a
  description, with accents ignored; `limit` and `more`.
- `use_recurso`: at the playhead; at `start` on `track`; `applied` equals the
  resolved preset; an unknown path is an error result that names
  `list_recursos`.
- `add_recurso`: from a path (the original stays; the copy is in the
  folder; tags and description stored); from an `asset`; from a `clip` (the
  preset has the clip's chroma key and place); two sources at once is an
  error; a bad folder name is an error; a bad preset returns the zod message.
- `update_recurso`: tags, preset replaced, `preset: null`, a folder's note
  and preset, `move_to`.
- The prompt (`tools.prompt()`): contains `<resources>` with one line per
  folder and the counts; after `add_recurso`, a new `tools.start(url)` gives
  a prompt with the new count.
- Pure: `resourcesSummary` limits (41 folders → 40 lines and "… and 1 more
  folders"; long note cut; 4,000 characters), `resourcesLines` limits.
- ACP: mirror the `<memories-now>` test in `test/agents.test.ts` (search
  `memories-now` there): the second message after a change starts with
  `<resources-now>`, a third without changes does not contain it.
- `test/auto-edit.test.ts`: `autoEditBlock` with `resources` lines prints
  the heading and the lines; without, nothing; one server test that an auto
  edit request's prompt contains a file of the library.
- `test/capabilities.test.ts` and `test/agent-skills.test.ts` pass with the
  edits of 7.5 and 7.6.

### 7.8 Done when

- [ ] A new conversation's system prompt lists the library's folders.
- [ ] "Keep this lower third for other videos" makes the assistant call
      `add_recurso` with the clip (try it with the fake agent's script in a
      test; do not call a real assistant).
- [ ] An auto edit request's block lists the library's files.
- [ ] `git grep -n "list_recursos\|use_recurso" src/server/chat.ts` finds
      only the "How to answer" sentence.
- [ ] `npm run typecheck`, `npm test`, `npm run build` pass.

---

## 8. Phase 4 — adding that notices things

**Goal.** When a file is added, the app measures its background colour (no
AI) and offers the chroma key; it does not add the same file twice; it keeps
a file's settings when the file is renamed outside the app; a file can bring
a sound that plays together with it.

### 8.1 Measuring the background colour

The algorithm and its numbers are in Appendix A. Files:

- **`src/core/chroma-measure.ts`** (new, pure; add it to the list of files
  that must not import Node in `CLAUDE.md`): `measureKey(planes, width, height)`
  and `hexForUV(u, v)`.
- **`src/server/recurso-detect.ts`** (new, Node): `detectChroma(file, info): Promise<{ color: string } | null>`.
  It asks ffmpeg for one small frame in YUV and hands it to `measureKey`.
  `run()` in `src/core/ffmpeg.ts` returns stdout as a **string**, which
  corrupts binary data: write the frame to a file instead. Make a unique
  folder with `mkdtemp(path.join(os.tmpdir(), "chris-detect-"))`, run

  ```
  ffmpeg -v error -y -i <file> -frames:v 1 -vf scale=64:64:flags=area,format=yuv444p -f rawvideo <tmp>/frame.yuv
  ```

  (`run(ffmpegPath(), [...])`), read the 12,288 bytes (64×64×3), and remove
  the folder in a `finally`. Any error → `null` (never fail an add because
  the measure failed). Only for `info.kind` `video` or `image` with
  `info.alpha` not true.
- The chroma key of the render compares against the source's own YUV
  samples (see the header of `src/core/chroma.ts`). Before writing the
  ffmpeg line, open `src/render/plan.ts`, search `chromakey`, and read which
  filters a clip's picture goes through **before** `chromakey`. If the render
  converts or tags the picture first (for example a `scale` with
  `in_color_matrix`, a `format=`, a `setparams`), put the same filters before
  `scale=64:64` in the detect command, so the measure sees the same samples
  the key will see. The end-to-end test of 8.6 is what proves it.

Where it runs:

1. `Recursos.notice(rel): Promise<{ chroma?: { color: string; similarity: number; blend: number } }>`
   — probes the file and calls `detectChroma`; `similarity` 0.15, `blend`
   0.08 (the editor's defaults).
2. `addFiles`, `addStream`, the `from-asset` route (without `clip`) call it
   for each new file and return it:
   `POST /api/recursos/add` → `{ paths, duplicates, noticed: [{ path, chroma }] }`
   (only files where something was noticed). Nothing is stored yet, **except**
   when the file's folders already give a `chromaKey` (the resolved folder
   preset has one, as in the starter Transitions folder): then the measured
   colour is stored at once as the file's own
   `preset.chromaKey = { color }` (that folder already says "files here are
   keyed"; the measure only corrects the colour) and the file is not in
   `noticed`.
3. New route `POST /api/recursos/detect` body `{ path }` → `{ chroma: {…} | null }`
   for the dialog's button.
4. The assistant's `add_recurso` applies what is noticed by itself (unless a
   `preset` was given or `clip` was the source) and says so in the result:
   `noticed: { chroma: "#0200F3" }`, `comes_with: "keyed #0200F3"`.
   `update_recurso` gets `detect_chroma?: boolean`: measure now and set the
   file's own `chromaKey` to the result (an error result when nothing was
   found: "No solid background colour found in the first frame.").

### 8.2 The same file twice, and files renamed outside the app

`fileFingerprint(file)` (`src/server/file-fingerprint.ts`) is cheap (the size
and three 1 MiB samples).

1. Every file the app adds gets `files[rel].fingerprint` at once.
2. **Duplicates.** Before copying a file in `addFiles` / `addStream`
   (for a stream: after writing it to its temporary name, before the final
   rename) / `from-asset` / `add_recurso`: take its size; among the library's
   files with the **same size** (one `stat` per file of the tree; reuse the
   walk), compute the fingerprint of those that have none stored (and store
   it), and compare. A match → the file is **not** copied and is reported:
   `duplicates: [{ name, existing: rel }]`. The option
   `allowDuplicates: true` (body of `add`, query `dup=1` of `upload`,
   `allow_duplicate` of `add_recurso`) copies anyway.
   `add_recurso` answers a duplicate with
   `{ ok: true, duplicate_of: "<existing path>" }` and changes nothing else.
3. **Renamed or moved outside the app.** In `list()`, after the walk: if the
   sidecar has `files` entries whose file is gone **and** the walk found
   files with no entry, compute the fingerprint of those files (only then)
   and move each orphan entry that has a `fingerprint` to the file with the
   same one; an orphan entry with no match is left alone for now (the file
   may be on a drive that is not connected) and is dropped only when the
   person deletes it in the app. Write the sidecar once if anything moved.
   `Recursos.update` stores the fingerprint of any file it writes an entry
   for and that has none.

### 8.3 A sound that plays together (`with`)

1. Sidecar: `files[rel].with = "<rel of an audio file of the library>"`.
   `MetaPatch` gets `with?: string | null`; `update` refuses a path that is
   not an audio item of the library, and a file pointing at itself.
   `RecursoItem.with` carries it. `move` and `remove` already keep it in step
   (phase 1 wrote that code).
2. `placeRecurso` gets `o.with?: { assetId: string; preset?: ResolvedPreset }`:
   after the main clip, a second clip of that asset at the same `start`, on a
   **new track at the bottom**, with its own preset applied. The companion's
   own `with` is ignored (no chains). Return `{ project, clipId, also?: string }`.
3. Page `useRecurso`: when the item has `with`, import both files
   (`api.recursosImport` twice), wait for both media, one `placeRecurso`, one
   `store.apply` (one undo for the pair).
4. Server `use` (the assistant): the same; the result has `also`.
5. Item dialog: a row `recursos.pWith` (shown for video, image and
   animation items): a `<select>` of the library's audio items (label = path),
   first option "—".
6. `presetText` / `resourcesLines` already print `with <path>` (Appendix C).

### 8.4 The dialog after adding (`web/src/ui/recurso-added.ts`, new)

Shown **only** when the answer of an add has `noticed` or `duplicates`
entries. Otherwise adding stays silent, as in phase 1.

- One row per file with something to say:
  - noticed chroma: thumbnail, name, a round swatch of the measured colour
    and a switch (on by default) labelled `recursos.pChroma`; tooltip of the
    swatch: `t("recursos.noticedChroma", { color })`.
  - duplicate: name, `inlineIcon("warning", 14, t("recursos.duplicateTip", { existing }))`
    and a switch (off by default) labelled `recursos.addAnyway`.
- Footer: **Done** (primary). On Done: for each chroma switch left on,
  `api.recursosMeta(path, { preset: { chromaKey: chroma } })`; for each
  duplicate switched on, add that file again with `allowDuplicates`.
- Closing the dialog any other way applies nothing more (the files that were
  copied stay).

### 8.5 The item dialog

Next to the colour control of the Chroma row, an icon button
(`iconButton("eyedropper", t("recursos.measureTip"), …)`) that calls
`POST /api/recursos/detect` and sets the colour; when nothing is found, a
toast with `recursos.measureNone`.

### 8.6 Tests for phase 4

New `test/recurso-detect.test.ts`:

- Pure `measureKey` with synthetic planes: four equal saturated corners → a
  colour; a grey background → `null`; two corners one colour and two another
  → `null`; noisy corners → `null`; three corners agree and one differs
  (a logo in a corner) → the colour.
- `hexForUV` → `keyColorUV(hex)` is within 2 of the input for green, blue,
  magenta and 20 random saturated pairs.
- Real ffmpeg (the tests already use it; see `test/helpers.ts`): make three
  one-second videos with `lavfi` (`color=c=0x00FF00`, `0x0000FF`,
  `0xFF00FF`, 320×240, `-pix_fmt yuv420p`, and for one of them also
  `-colorspace bt709 -color_primaries bt709 -color_trc bt709`) with a white
  box drawn in the middle (`drawbox=x=100:y=80:w=120:h=80:color=white:t=fill`)
  → `detectChroma` returns a colour for each; a video of a gradient
  (`gradients` or `testsrc`) → `null`; a PNG with alpha → `null`.
- **End to end** (this is the test that matters): put the blue video in a
  project above a solid red image, with the **measured** colour as the
  clip's chroma key, render one draft frame with the real render (look at
  how `test/recursos.test.ts` or `test/preview.test.ts` render and read a
  pixel with `pixelAt` from `test/helpers.ts`): a corner pixel is red (the
  background was removed), the centre pixel is white (the box stayed). Do the
  same with the BT.709-tagged file. If the BT.709 file fails, the detect
  command is not seeing what the render sees: go back to 8.1.

In `test/recursos.test.ts`:

- adding the same file twice → the second answer has `duplicates` and the
  folder has one copy; with `allowDuplicates` two;
- adding a keyed video into the starter Transitions folder stores the
  measured colour as the file's own chroma key; into a new folder → it is in
  `noticed` and nothing is stored;
- a file with a preset renamed on disk (with `fs.rename`, not through the
  API) keeps its preset after the next `GET /api/recursos`;
- `with`: Use gives two clips at the same start, and one undo
  (`page.keyboard.press("Control+z")`, or the store's undo the other tests
  use) removes both;
- Playwright: the after-add dialog appears for a keyed file, Done applies
  the chroma key; it does not appear for a plain photo.

`test/recursos-chat.test.ts`: `add_recurso` of a keyed video reports
`noticed.chroma` and the item is keyed; a duplicate returns the existing
path and copies nothing; `update_recurso({ detect_chroma: true })`.

### 8.7 Docs, skills

- Guide: "When you add a file" (the colour is measured on your computer,
  nothing is sent anywhere; duplicates; a sound that plays together).
- Base skill, section "Resources", bullet **Keep**: add "A file on a solid
  background colour is keyed by itself when it is added (the result's
  `noticed`); `update_recurso` with `detect_chroma: true` measures again."
  and a bullet "**A sound that goes with a file**: `update_recurso` with
  `with` (a sound of the resources) makes `use_recurso` place both; the
  result's `also` is the sound's clip."
- Appendix B's tool descriptions: use the phase 4 versions.
- `CLAUDE.md`, Library paragraph: add "On adding, the background colour is
  measured without AI (`src/core/chroma-measure.ts`, pure;
  `src/server/recurso-detect.ts`: one small YUV frame from ffmpeg, the four
  corners; it must see what the render's `chromakey` sees), duplicates are
  found by `fileFingerprint`, and a file may bring a sound (`with`).
  Covered in `test/recurso-detect.test.ts`."

### 8.8 Done when

- [ ] A transition on a blue background added to a new folder offers the
      chroma key in its measured colour, and the clip is cleanly keyed in
      the preview and in a draft render.
- [ ] Adding the same file again does not create a second copy unless asked.
- [ ] Renaming a file in the file manager does not lose its settings.
- [ ] A transition with a whoosh places both with one Use and one undo.
- [ ] `npm run typecheck`, `npm test`, `npm run build` pass.

---

## 9. Phase 5 — animations in the library

**Goal.** A HyperFrames or Remotion animation can be kept in the library as
a model (for example the person's lower third) and used in any project, with
its texts filled per clip.

Read first: `src/server/animation-import.ts` (its header explains what is
checked and refused), `src/core/hyperframes.ts` (`isHyperframesPath`,
`compositionEntry`), `src/core/remotion.ts` (`REMOTION_MARKER`,
`isRemotionPath`), and how `POST /api/animations/import` uses them in
`src/server/server.ts`.

### 9.1 What an animation item is

A **directory** inside the library that contains `remotion.chris.json`
(`REMOTION_MARKER`) → engine `remotion`; otherwise one that contains
`index.html` → engine `hyperframes`. In the walk (`list()` and `outline()`):
such a directory is **one item** (`kind: "animation"`), and the walk does not
go inside it. A loose `.html` file is not an item.

`RecursoItem` for it: `path` = the directory's relative path, `name` = its
name, `size: 0` (the page hides a zero size). For HyperFrames,
`this.probes.get(dir)` gives width, height, duration and
`info.hyperframes.variables` (send the variables' names and defaults to the
page as a new optional field
`variables?: { name: string; value: string }[]`; look at `MediaInfo.hyperframes`
in `src/core/probe.ts` for their exact shape). For Remotion do **not**
probe (it needs the kit and a browser): no size, no duration.

`unavailable: "remotion"` when the engine is not installed (the server
already has `remotionOn()`; pass an `engines()` function to `Recursos`).

### 9.2 Adding

1. Route `POST /api/recursos/add-animation` body `{ folder?: string, path: string }`
   (`path`: an animation folder or script on this computer). It calls
   `importAnimationFolder(abs, o)` for a directory and
   `importAnimationFile(abs, o)` for a file, with
   `o = { dest: recursos.resolve(folder), ...frameSize(lp.project), fps: lp.project.format.fps }`.
   Wrap it like the existing route (`importingAnimation`: an
   `AnimationImportError` becomes a 400). All the safety checks of that
   module apply unchanged; imported code is never run. The temporary folder
   it uses starts with `.` and is skipped by the walk.
2. `from-asset` (and `add_recurso` with `asset` / `clip`) for an asset of
   type `hyperframes` or `remotion`: the source is the asset's **folder**
   (`path.dirname` of the asset's file); copy it with
   `importAnimationFolder(folderAbs, { dest: <library folder>, … })`. With
   `clip`, `presetFromClip` adds `role` and `variables`.
3. Page: the "+" menu gets **Animation file…** (`pickFiles`) and
   **Animation folder…** (`pickFolder`) → `api.recursosAddAnimation(target, path)`.
   Phase 2's "Save to library…" entry is now enabled for animation clips.

### 9.3 Using

`importRecurso(rel)` in `server.ts`, when the item is an animation:

1. Refuse with 409 and `recursos.needsEngine` when it is `unavailable`.
2. Look for a copy this project already has: the file
   `<project animations folder>/.library.json`
   (`localizedPath(lp.dir, "animations")`; the file maps a folder name in the
   project to the library path it came from:
   `{ "lower-third": "Lower thirds/ufcat" }`). If an entry points at `rel`
   and that folder still exists, use it.
3. Otherwise `importAnimationFolder(recursos.resolve(rel), animationImport())`
   and add the new folder's name to `.library.json`.
4. `importFiles([entry])` (the composition file or the marker) → the asset id.

So the first Use copies the animation into the project; later uses in the
same project make another clip of the same copy (the person or the assistant
may have adjusted that copy for this project; the library's stays as it was).
The clip is placed with the preset like any other (`role`, `variables`).

### 9.4 The page

- Thumbnail: an icon (`inlineIcon("motion", 28)`) on the same box the audio
  items use; no render.
- An unavailable item: the row has the class `off`, Use is disabled, the
  row's tooltip is `t("recursos.needsRemotion")`.
- Item dialog for animations: rows `recursos.pRole` (a switch: lower third)
  and, when the item has `variables`, one text input per variable under a
  section titled with the existing label the inspector uses for an
  animation's texts (search the inspector for where it draws
  `clip.variables` and reuse that message key). They are saved in
  `preset.variables`.
- Drag to the timeline works as for files.

### 9.5 The assistant

- `resourcesList`, `resourcesSummary`, `resourcesLines` leave out items
  whose engine is off (`engines`), and never print the engine's name: an
  animation is `animation` in every text. `use_recurso` on such an item
  answers "This item needs an animation engine that is not enabled here."
- `add_recurso` accepts an animation `asset` / `clip`, and a `path` that is
  an animation folder.
- `use_recurso`'s result for an animation includes `variables` (names and
  current values) so the model can fill them with `patch_project`.
- Base skill, "Resources": add the bullet "**Animation models**: a lower
  third, a title or an end card kept in the resources is used like any file
  (`use_recurso`); the result's `variables` are its texts: set them on the
  clip (`variables`). To keep one you made, `add_recurso` with its `clip`."
  The base, framing, audio and footage skills must not contain the word
  "remotion" (a test checks).
- `chriscut-auto-edit` skill, the `lower_thirds` step: "the person's own
  lower third from the memories or the resources (an `animation` line of the
  block's `resources`) wins over a new one".
- `chriscut-hyperframes` skill: one line under the section that explains
  per-clip texts: "A finished animation worth reusing can be kept with
  `add_recurso` (its `clip`); in another project `use_recurso` brings a copy."

### 9.6 Tests

New `test/recursos-animations.test.ts`. Look at
`test/animation-import.test.ts` for how a small HyperFrames folder and a
Remotion folder are made in a test, and at how it avoids real downloads.

- a HyperFrames folder added through `add-animation` is one item
  (`kind: "animation"`, `engine: "hyperframes"`), its inner files are not
  listed;
- Use copies it into the project's animations folder, the asset's type is
  `hyperframes`, the clip has the preset's `role` and `variables`; a second
  Use makes a second clip and **no** second folder;
- an animation asset of the project saved with `from-asset` + `clip` lands
  in the library with `variables` in its preset;
- a folder with the Remotion marker and Remotion not installed: listed with
  `unavailable`, Use answers 409, `list_recursos` and the `<resources>`
  block do not mention it; the summary's text does not contain "remotion";
- a script that the import module refuses (for example one with `require`)
  is refused with 400 and nothing is left in the library.

### 9.7 Docs

Guide: "Animations as models". `docs/ARCHITECTURE.md`: the new route, the
`.library.json` file. `CLAUDE.md`, Library paragraph: add "An animation
folder is one item (`kind: "animation"`); using it copies it into the
project's animations folder through `animation-import.ts`
(`<animations>/.library.json` remembers the copy); an item of an engine that
is off is disabled in the page and invisible to the assistant. Covered in
`test/recursos-animations.test.ts`."

### 9.8 Done when

- [ ] A lower third made in one project can be saved to the library and used
      in another, with different name and role texts.
- [ ] With Remotion not installed nothing the assistant reads mentions the
      item.
- [ ] `npm run typecheck`, `npm test`, `npm run build` pass.

---

## 10. Interface texts

All in `src/i18n/messages/recursos.ts` unless another file is named. Write
the four languages for every key; the table gives en and pt, translate es
and zh in the same register as the neighbouring keys (es is close to pt;
for zh keep them short). Delete the keys that are no longer used
(`recursos.hint*`, `recursos.emptyMusic`, `recursos.useTransition`,
`recursos.useLogo`, `recursos.useMusic`, `recursos.atStart*`,
`recursos.atEnd*`, `recursos.folder`, `recursos.addMenu` if unused): run
`git grep -n "recursos\.<key>"` before deleting each.

| Phase | Key | en | pt |
| --- | --- | --- | --- |
| 1 | `recursos.tab` | Library | Biblioteca |
| 1 | `top.recursosTab` (`top.ts`, changed) | Your own media, kept to use in any project | Suas mídias, guardadas para usar em qualquer projeto |
| 1 | `settings.recursosDir` (`settings.ts`, changed) | Library folder | Pasta da biblioteca |
| 1 | `onboarding.sumRecursos` (`onboarding.ts`, changed) | Library | Biblioteca |
| 1 | `recursos.search` | Search the library | Buscar na biblioteca |
| 1 | `recursos.addTip2` | Add to the library | Adicionar à biblioteca |
| 1 | `recursos.addHere` | Add files to this folder | Adicionar arquivos nesta pasta |
| 1 | `recursos.dirTip` | Library folder | Pasta da biblioteca |
| 1 | `recursos.menuFiles` | Files… | Arquivos… |
| 1 | `recursos.menuNewFolder` | New folder… | Nova pasta… |
| 1 | `recursos.menuMusic` | Free music… | Música grátis… |
| 1 | `recursos.menuUse` | Use | Usar |
| 1 | `recursos.menuRename` | Rename… | Renomear… |
| 1 | `recursos.menuDelete` | Delete | Apagar |
| 1 | `recursos.menuReveal` | Show in the file manager | Mostrar no gerenciador de arquivos |
| 1 | `recursos.menuChangeDir` | Change folder… | Trocar pasta… |
| 1 | `recursos.menuDefaultDir` | Use the default folder | Usar a pasta padrão |
| 1 | `recursos.chooseDir` | Choose the library folder | Escolha a pasta da biblioteca |
| 1 | `recursos.newFolderName` | Folder name | Nome da pasta |
| 1 | `recursos.renameTo` | New name | Novo nome |
| 1 | `recursos.emptyAll` | Nothing here yet. Use “+” or drag files in. | Nada aqui ainda. Use “+” ou arraste arquivos para cá. |
| 1 | `recursos.truncated` | This folder is very large: only part of it is shown | Esta pasta é muito grande: só uma parte aparece |
| 1 | `recursos.deleteFolderConfirm` (plural, `tn`) | Delete the folder "{name}" and its {count} file? / …{count} files? | Apagar a pasta "{name}" e seu {count} arquivo? / …seus {count} arquivos? |
| 1 | `recursos.exists` | there is already a file or folder with that name: {name} | já existe um arquivo ou pasta com esse nome: {name} |
| 1 | `recursos.moveInside` | a folder cannot be moved into itself | uma pasta não pode ser movida para dentro dela mesma |
| 1 | `recursos.notEmpty` | the folder is not empty: {name} | a pasta não está vazia: {name} |
| 1 | `recursos.badName` | this name cannot be used: {name} | este nome não pode ser usado: {name} |
| 1 | `library.kept` (`library.ts`, changed) | Saved in Library › {label}. | Guardado em Biblioteca › {label}. |
| 2 | `recursos.comesWith` | Comes with | Já vem com |
| 2 | `recursos.comesWithTip` | What a clip made from this file gets when you use it. Folders pass theirs down to their files. | O que o clipe feito deste arquivo recebe ao ser usado. As pastas passam o delas para os arquivos. |
| 2 | `recursos.comesWithMenu` | Comes with… | Já vem com… |
| 2 | `recursos.tags` | Tags | Etiquetas |
| 2 | `recursos.description` | Description | Descrição |
| 2 | `recursos.note` | Note | Nota |
| 2 | `recursos.fromFolder` | From the folder {folder} | Da pasta {folder} |
| 2 | `recursos.pChroma` | Chroma key | Chroma key |
| 2 | `recursos.pFit` | Fit | Encaixe |
| 2 | `recursos.pPlace` | Size and corner | Tamanho e canto |
| 2 | `recursos.pOpacity` | Opacity | Opacidade |
| 2 | `recursos.pDuration` | Duration | Duração |
| 2 | `recursos.pVolume` | Volume | Volume |
| 2 | `recursos.pDuck` | Lower when someone speaks | Baixar quando alguém fala |
| 2 | `recursos.pFadeIn` / `recursos.pFadeOut` | Fade in / Fade out | Aparecer aos poucos / Sumir aos poucos |
| 2 | `recursos.pk.rotation`, `.speed`, `.crop`, `.backdrop`, `.cutout`, `.role`, `.variables`, `.muted` | Rotation, Speed, Crop, Blurred backdrop, Background removed, Lower third, Texts, Muted | Rotação, Velocidade, Recorte, Fundo desfocado, Fundo removido, Tarja, Textos, Sem som |
| 2 | `recursos.copyFromClip` | Copy from clip | Copiar do clipe |
| 2 | `recursos.copyFromClipTip` | Take the settings of the clip selected on the timeline | Pegar as configurações do clipe selecionado na linha do tempo |
| 2 | `recursos.saveClip` | Save to library… | Guardar na biblioteca… |
| 2 | `recursos.badMeta` | this value cannot be saved: {what} | este valor não pode ser salvo: {what} |
| 3 | `chatSrv.toolAddRecurso` (`chatSrv.ts`) | Saved {name} in the library | Guardou {name} na biblioteca |
| 3 | `chatSrv.toolUpdateRecurso` (`chatSrv.ts`) | Changed {base} in the library | Alterou {base} na biblioteca |
| 4 | `recursos.noticedChroma` | Solid background colour found: {color} | Cor de fundo sólida encontrada: {color} |
| 4 | `recursos.duplicateTip` | Already in the library: {existing} | Já está na biblioteca: {existing} |
| 4 | `recursos.addAnyway` | Add anyway | Adicionar mesmo assim |
| 4 | `recursos.done` | Done | Concluir |
| 4 | `recursos.measureTip` | Measure the background colour of the file | Medir a cor de fundo do arquivo |
| 4 | `recursos.measureNone` | No solid background colour found | Nenhuma cor de fundo sólida encontrada |
| 4 | `recursos.pWith` | Plays together | Toca junto |
| 5 | `recursos.menuAnimFile` / `recursos.menuAnimFolder` | Animation file… / Animation folder… | Arquivo de animação… / Pasta de animação… |
| 5 | `recursos.pRole` | Lower third | Tarja |
| 5 | `recursos.needsRemotion` | Needs Remotion: install it in Settings | Precisa do Remotion: instale em Configurações |
| 5 | `recursos.needsEngine` | this animation's engine is not installed | o motor desta animação não está instalado |

Existing keys that stay and are reused: `music.use` (the Use button),
`recursos.inProject`, `recursos.invalid`, `recursos.itemTip`,
`recursos.credit`, `recursos.deleteConfirm`, `recursos.deleteInUse`,
`recursos.outside`, `recursos.notFound`, `recursos.badType`,
`recursos.readTimeout`, `recursos.openError`, `recursos.listen`,
`common.choose`, `cat.music` (the Music track's name).

Tests compare through `t()` in English: never hard-code a label in a test.

---

## 11. Traps (read before each phase)

- **Windows paths.** Sidecar keys and everything sent to the page or the
  model use `/`. Disk paths are built with `path.join` / `path.resolve`.
  A test that builds an expected key with `path.join` passes on Linux and
  fails on Windows: build expected keys with `"/"` by hand.
- **Case.** Windows and the default Mac file system ignore case in names;
  Linux does not. Before creating or renaming, compare names with
  `toLowerCase()` against the folder's entries and refuse a clash
  (`recursos.exists`).
- **`resolve(rel)` is the only door to the disk.** Every path that comes
  from a request or from the model goes through it. Do not weaken it.
- **Never follow symbolic links** and never open a folder deeper than
  `MAX_DEPTH`: the person may choose `C:\Users\me` as the library.
- **One undo.** Anything the page puts on the timeline is one
  `store.apply`; anything the server does for the assistant is one
  `updateProject`.
- **`src/core/*` listed as pure**: no `node:` imports, no `Buffer`, no
  `process`. `npm run typecheck` checks `web/`, which imports them.
- **The preview and the render** are not touched by this work (a preset only
  writes ordinary clip fields). If you find yourself editing `src/render` or
  `web/src/engine`, stop: you are off the plan.
- **No text clutter.** If a reviewer could ask "what does this sentence on
  screen do?", it should have been a tooltip.
- **Tests wait for states** (`expect.poll`, `waitForFunction`); every test
  file uses its own `freshDir`; no test reads or writes the real Documents
  folder (`test/setup-env.ts` points `CHRISCUT_RECURSOS` at `test/.tmp`).
- **Skills name real things.** After editing a skill, check every tool name
  and block name in it against the code.
- **Do not release.** No version bump, no tag, no release branch: versions
  are made only when the owner asks.

---

## Appendix A — measuring the key colour (phase 4)

Input: one frame scaled to 64×64 in `yuv444p`: 4,096 bytes of Y, then 4,096
of U, then 4,096 of V (values 0 to 255).

```ts
// src/core/chroma-measure.ts (pure)
export interface KeyMeasure { u: number; v: number; hex: string }
export function measureKey(yuv: Uint8Array, width = 64, height = 64): KeyMeasure | null
export function hexForUV(u: number, v: number): string
```

`measureKey`:

1. Four corner patches of 8×8 pixels (top-left starts at 0,0; top-right at
   `width-8, 0`; and so on). For each patch compute the mean of U, the mean
   of V and the largest distance of any pixel's (U, V) from that mean.
2. A patch is **flat** when that largest distance is ≤ 6.
3. Take the flat patches. Find the largest group of them whose means are all
   within 6 of each other (distance in the UV plane, `Math.hypot`). With four
   patches, try all four, then each set of three. The group needs **at least
   three** patches; otherwise return `null`.
4. `u`, `v` = the mean of the group's means. Saturation
   `Math.hypot(u - 128, v - 128)` must be ≥ 40; otherwise `null` (black,
   white and grey backgrounds cannot be keyed by chroma).
5. `hex = hexForUV(u, v)`. If `keyColorUV(CHROMA_PRESETS[name])` is within 3
   of `(u, v)` for one of the preset names, return that preset's hex instead
   (the caller then stores the **name**, `"green"`, which reads better in the
   interface).

`hexForUV(u, v)` finds an RGB colour whose `keyColorUV` (from
`src/core/chroma.ts`: ffmpeg's own RGB→UV formula, which is what the
`chromakey` filter applies to the colour it is given) is `(u, v)`:

```
for Y of [128, 96, 160, 64, 192, 32, 224, 16, 240]:
  R = Y + 1.402 * (v - 128)
  G = Y - 0.344136 * (u - 128) - 0.714136 * (v - 128)
  B = Y + 1.772 * (u - 128)
  if R, G, B are all within [0, 255]: use this one and stop
if none fits: use the Y whose R, G, B needed the least clamping, and clamp
round R, G, B → "#RRGGBB" (upper case)
```

Then check `keyColorUV(hex)` against `(u, v)`; when it is more than 2 away,
try the 26 neighbours (each channel −1, 0, +1) and keep the closest.

Why not just read the corner's RGB: the same blue written as `#0000FF` is
stored as different U and V values by a BT.601 and by a BT.709 file, and the
key compares U and V. Measuring U and V and asking "which colour would the
filter turn into these numbers" gives the right key for both. (A BT.709 pure
blue comes out near `#0200F3`.)

The measure takes one ffmpeg start and a few kilobytes: a fraction of a
second per file. It runs once, when the file is added.

---

## Appendix B — the tools' descriptions (English, exact)

Phase 1 uses the first two (in `src/server/chat.ts`); phase 3 moves them and
adds the others; phase 4 and 5 add the sentences marked.

**`list_recursos`**

> Lists the person's resources: their own reusable media, shared between projects, in folders they organise (logos, transitions, stings, music, anything they keep). `folder`: only that folder and what is under it. `query`: words that must all be in the file's path, tags or description. Each file comes with its kind, length, size in pixels, tags, description, licence, `comes_with` (the clip settings it carries: a chroma key, a size and corner, a volume…) and `in_project` (its asset id when the project already has it). `more` counts the files left out by `limit` (default 200).

**`use_recurso`**

> Puts a file of the resources (`path` from list_recursos) on the timeline as ONE clip: at the playhead, or at `start` (timeline seconds); on a new track, or on `track` (a track id). The clip gets the settings the file carries (`applied` in the result). It does not choose the moment or the length: give `start` yourself (for a transition over a cut: the cut's time minus half the clip's length) and change the clip afterwards with patch_project (for a logo during the whole video: its `duration`). [phase 4:] A file with a sound that plays together places both; `also` is the sound's clip. [phase 5:] For an animation, `variables` lists its texts: set them on the clip.

**`add_recurso`** (phase 3)

> Keeps something in the person's resources for other projects: a copy is made, the original stays where it is. Give exactly one source: `path` (a file on this computer, absolute or relative to the project folder), `asset` (an asset id of this project) or `clip` (a clip id: the file is copied and how the clip looks on the timeline, its chroma key, corner and size, volume and fades, becomes the settings the file carries). `folder`: where, relative to the resources folder (created when missing; use the folder where that kind of file already is, see the <resources> block). `tags` and `description` (one line) are what the file is found by: write them in the person's language. `preset`: the settings the file carries, instead of the clip's (same keys as `comes_with`: chromaKey, fit, place {anchor, width, margin}, opacity, duration, speed, audio {volume, muted, duck}, fadeIn, fadeOut, crop, backdrop, cutout, role, variables). `credit`, `license`, `source` when known. Only add what the person has the right to use. [phase 4:] A file on a solid background colour is keyed by itself (`noticed`). A file that is already there is not copied again: the result names the existing one (`duplicate_of`). [phase 5:] An animation asset or clip is kept whole, as a model.

**`update_recurso`** (phase 3)

> Changes a file or a folder of the resources: `tags`, `description` (files), `note` (folders: one line about what the folder holds), `preset` (replaces the settings the file or folder carries; a folder's apply to every file under it; a key set to null switches off what a parent folder gives; null or {} removes them all), `move_to` (a new path relative to the resources folder: renames or moves), `credit`, `license`, `source`. [phase 4:] `with`: a sound of the resources that plays together with this file. `detect_chroma: true` measures the file's background colour and keys it. Use it when the person wants a file to always come some way; a change for this video only is made on the clip. Deleting is not possible here.

---

## Appendix C — the texts the model reads

Generated by `src/core/resources-text.ts`. English, plain text, no Markdown
tables. Paths with `/`. Items of an engine that is off are left out.

**The `<resources>` block** (every system prompt; `resourcesSummary`):

```
<resources>
The person's own reusable media, shared between projects (the interface calls it the Library tab). 29 files in 6 folders. A folder's files come with what its line says, unless a file has its own settings. List a folder with list_recursos before choosing; place with use_recurso; keep new things with add_recurso.
- Transitions/ · 5 video · keyed green · cover · "Wipes on a chroma background"
- Logos/ · 3 image · top-right, 22% wide · opacity 90%
- Logos/Partners/ · 4 image
- Music/ · 12 audio · 30% · ducked · fade out 2s
- Lower thirds/ · 2 animation · lower third
- (root) · 2 video, 1 image
</resources>
```

- Empty library: the first sentence, then `Empty: nothing has been added yet.`
- A folder with no file directly in it and no note is left out, unless it is
  the only way to show a parent of listed folders (paths are full, so it
  never is).
- Truncated scan: a last line `(very large folder: only part of it was read)`.

**`<resources-now>`** (ACP agents, when the summary changed since the last
message): the same lines inside `<resources-now>…</resources-now>`.

**One line per file** (`resourcesLines`, used in `<auto-edit>`):

```
- Transitions/wipe azul.mp4 · video 1.0s 1920×1080 · keyed #0200F3 · cover · with Sounds/whoosh.mp3 · tags: transition, blue · "Blue wipe that covers the screen"
- Logos/ufcat-white.png · image 800×300 · top-right, 22% wide · opacity 90% · "UFCAT logo, white, for dark footage"
- Music/Corporate Rise - Kevin MacLeod.mp3 · audio 1:40 · 30% · ducked · fade out 2s · CC BY 4.0
- Lower thirds/ufcat · animation 5.0s 1080×1920 · lower third · variables: name, role
```

Order of the parts: path · kind, length, size · `presetText(resolved)` ·
`with <path>` · `tags: …` · the description in double quotes · the licence.
Parts that do not exist are left out. A length under a minute is `N.Ns`,
otherwise `M:SS`.

---

## Appendix D — file map

| File | Phase | New / changed | Pure |
| --- | --- | --- | --- |
| `src/core/resource-preset.ts` | 1, 2 | new | yes |
| `src/core/resources-text.ts` | 1, 3 | new | yes |
| `src/core/chroma-measure.ts` | 4 | new | yes |
| `src/core/place-recurso.ts` | 1, 4 | rewritten | yes |
| `src/core/auto-edit.ts` | 3 | `autoEditBlock` gets `resources` | yes |
| `src/core/capabilities.ts` | 1, 3 | the `resources` entry | yes |
| `src/schema/project.ts` | 1 | export `CropSchema` (no schema change) | yes |
| `src/server/recursos.ts` | 1 to 5 | rewritten | no |
| `src/server/recursos-chat.ts` | 3 | new | no |
| `src/server/recurso-detect.ts` | 4 | new | no |
| `src/server/server.ts` | 1 to 5 | routes, chat host, auto edit host | no |
| `src/server/chat.ts` | 1, 3 | tools moved out, `<resources>` block | no |
| `src/server/auto-edit.ts` | 3 | `AutoEditHost.resources` | no |
| `src/server/types.ts` | 1, 5 | `RecursoItem`, `RecursoFolder`, `RecursosState` | yes |
| `web/src/ui/recursos.ts` | 1, 2, 4, 5 | rewritten | |
| `web/src/ui/recurso-dialog.ts` | 2, 4, 5 | new | |
| `web/src/ui/recurso-added.ts` | 4 | new | |
| `web/src/ui/library.ts`, `music.ts`, `timeline.ts`, `web/src/main.ts`, `web/src/api.ts`, `web/index.html`, the `rec-*` styles | 1, 2 | changed | |
| `src/i18n/messages/recursos.ts` and the others named in section 10 | 1 to 5 | changed | |
| `assets/agent-skills/chriscut*/…` | 1, 3, 4, 5 | changed | |
| `test/recursos.test.ts` | 1, 2, 4 | changed | |
| `test/recursos-chat.test.ts`, `test/recurso-detect.test.ts`, `test/recursos-animations.test.ts` | 3, 4, 5 | new | |
| `docs/guide/resources-and-music.md`, `docs/ARCHITECTURE.md`, `docs/PLAN-AI-EXPERIENCE.md` (Appendix B), `CLAUDE.md` | 1 to 5 | changed | |
