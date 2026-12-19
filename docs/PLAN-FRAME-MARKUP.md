# Plan: mark a frame for the assistant (frame markup)

Status: **done** (packages 1 to 8). This file was the work order and stays as the record of the decisions. It was written for agents
that code one package at a time: every package says which files to touch, what to write, and
how to prove it works before moving on. Do the packages in order; do not start one before the
"Done when" of the previous one passes.

Design (four screens, the second one is a working prototype of the editor):
https://claude.ai/artifact/YbN8cHtnJRwWPRC5dy4GNP

## 1. What is being built

The person presses a button (or **P**), the current frame opens in a floating window above the
editor, they draw on it (arrow, line, rectangle, ellipse, pen, highlighter, text), confirm, and
the marked picture is attached to the next chat message. The assistant gets the picture, the
clean frame, the time, and a text block that says what each mark is and which clip is under it.

Rules of the experience, all decided with the owner:

1. **Entry**: a button on the preview's transport, the same button on the chat's bar, the key
   **P**. The video pauses.
2. **The editor is a floating modal window** above the editor (a `<dialog>`), never a screen
   of its own.
3. **Marks are objects, not paint** (think CorelDRAW, not Paint): after drawing, a mark can be
   selected, dragged, resized by its handles, recoloured, made thicker or thinner, deleted.
   Arrows and lines have one handle on each end; the others have eight (corners and sides).
4. **Text is a text box**: double click (or one click with the Text tool) reopens it to
   rewrite; it moves like any mark; A− / A+ change its size.
5. **Back to original**: one button removes every mark. Undo brings them back.
6. **Editable until sent**: while the picture is a pending attachment of the composer, the
   pencil on its thumbnail reopens the window with the same objects. **After the message is
   sent it is only a picture** (flattened PNG); nothing of the object model is kept.
7. **Every picture in the chat** (a pending attachment, a picture of a sent message, a picture
   the assistant showed) shows two icons on hover: **pencil** and **expand**. Click on the
   picture or on expand = a bigger view (a second floating window) that also has the pencil.
   Pencil on a picture that is already sent opens the editor on a **copy**: the result is a
   new pending attachment; the sent message never changes.

Out of scope for this plan (do not build): multi-line text boxes, selecting several marks at
once, rotation of marks, marking inside the sequence editor (the button is hidden there),
marking a video range, dragging the editor's own objects from the picture.

## 2. What exists today (read these before coding)

| What | Where | Notes |
| --- | --- | --- |
| Chat panel | `web/src/ui/chat.ts` (`ChatPanel`) | Composer built around line 137 (`chat-composer`, `chat-bar`). Pending attachments: `private attached: { path; name }[]` (line 66), `attach()` (line 422), `renderChips()` (line 439). Chips are **text only** today, also for images. |
| A sent message's files | `web/src/ui/chat.ts`, `itemEl()` `case "user"` (about line 1006) | Drawn as name chips (`.msg-files`). **No thumbnail.** |
| A picture from the assistant | `itemEl()` `case "tool"` (about line 1029) | `item.image` is a `data:` URL, drawn as a plain `<img>`. Not clickable. |
| Chat item types | `src/server/types.ts` line 236 (`ChatItem`), line 313 (`ChatContext`) | This file must not import Node modules. `ChatContext.marks` already exists and means the timeline's in/out marks: **do not reuse that name.** |
| Upload of an attachment | `POST /api/chat/attach?name=` in `src/server/server.ts` (about line 2098); client `api.chatAttach` in `web/src/api.ts` line 360 | Writes into `localizedPath(lp.dir, "attachments")`, never overwrites (adds `_2`, `_3`…), answers `{ path, name, size }` with `path` relative to the project and `/` separators. |
| **No route serves an attachment back to the page** | — | Needed for thumbnails: package 3 adds it. |
| Sending | `POST /api/chat` (`server.ts` about line 2080) → `Chat.send()` in `src/server/chat.ts` line 2311 | `files` are told to the model as a note with their paths, in **two** places: the ACP path (line 2338) and the Claude path (line 2386). The model reads the file itself. Anything added for the model must go in both. |
| The assistant's own screenshot | tool `screenshot` in `src/server/chat.ts` line 330; `ChatHost.frame(t)` (line 131) implemented in `server.ts` about line 1930 | Renders a draft still with `render(lp, { still: true, draft: true, … })` into `.chris-cache`, reads it, deletes it. This is the frame source to reuse. |
| What is on screen at a time | `describeMoment()` in `src/core/describe-moment.ts` line 23 | Text lines: clips on screen top to bottom, subtitle, audio. Pure, runs in the browser too. |
| Where a clip is drawn | `placementAt()` in `web/src/engine/engine.ts` line 570: `croppedPlacement(placeClip(source, frame, transformAt(clip, local)), cropOf(cropAt(clip, local)))` | The functions it calls are pure and live in `src/core/layout.ts` and `src/core/animation.ts`. Read `ClipPlacement` in `layout.ts` line 19 for the exact fields. |
| Tool pictures in saved chats | `Chat.save()` (`chat.ts` line 1775) writes `items` as they are | A tool picture is stored as base64 inside `chat.json`. Existing behaviour: leave it. New pictures of this feature are **files**, never `data:` URLs in items. |
| ACP assistants (Codex, Gemini, OpenCode) | `src/server/chat-acp.ts` line 164–180 | Tool results keep only text: an ACP assistant's screenshot never becomes `item.image`. Nothing to do here; the pencil simply has no picture to show for them. |
| Modal windows | `web/src/ui/visual-log.ts` line 150–171, `media-window.ts`, `reframe-dialog.ts` | Pattern: `h("dialog", { class })`, `document.body.appendChild(dlg)`, `dlg.showModal()`, `dlg.addEventListener("close", () => dlg.remove())`. |
| Keys | `web/src/main.ts` line 779 onwards | The handler returns early while `dialog:modal` exists, so the editor's shortcuts are silent while a modal is open and **the dialog must handle its own keys**. `KeyM` is the render (line 829). `KeyP` is free. The "?" list is `web/src/ui/shortcuts.ts`. |
| Transport | `web/index.html` line 78–85 (`prevFrame`, `nextFrame`, `help`), wired in `main.ts` line 660 | Buttons are declared in HTML with `data-icon`, `data-tip`, `data-i18n-data-tip`, `data-key`. |
| Icons | `web/src/ui/icons.ts` (`iconButton` line 210, `inlineIcon` line 231) | `pencil`, `select`, `close`, `undo`, `redo`, `trash`, `restore`, `attach`, `image` exist. Missing: see package 4. |
| DOM helper | `web/src/ui/dom.ts` (`h`) | Event props are lower case: `onclick`, `onpointerdown`. |
| Texts | `src/i18n/messages/<area>.ts`, four languages each (`en`, `pt`, `es`, `zh`), registered in `src/i18n/messages/index.ts` | Every text on screen comes from `t()`. |
| File and folder names | `src/core/folder-names.ts` (`FolderKind`, `NAMES`) | Names the app writes on disk are never typed by hand. |
| Terms | `assets/terms/terms.txt` line 19 and 22 | Already says attached files and "frames of your videos … captures of the preview" go to the AI provider. **No change to the terms.** |
| UI tests | `test/auto-edit-ui.test.ts` (Playwright + `fakeAgent()` from `test/fake-agent.ts` + `startServer({ agentQuery })`) | Copy its setup. `test/chat-flow.test.ts` shows how to read what the model was sent. |

## 3. Design of the code

### 3.1 The mark model (pure, shared by the page and the server)

New file **`src/core/markup.ts`**. No Node imports, no DOM (add it to the list of pure files in
`CLAUDE.md`). All coordinates are **pixels of the picture** (its natural width and height),
origin top-left.

```ts
export type MarkKind = "arrow" | "line" | "rect" | "ellipse" | "pen" | "highlight" | "text";

interface MarkBase { id: string; kind: MarkKind; color: string; width: number }
export interface BoxMark extends MarkBase { kind: "arrow" | "line" | "rect" | "ellipse"; x1: number; y1: number; x2: number; y2: number }
export interface PathMark extends MarkBase { kind: "pen" | "highlight"; points: [number, number][] }
export interface TextMark extends MarkBase { kind: "text"; x: number; y: number; size: number; text: string } // x,y = baseline start
export type Mark = BoxMark | PathMark | TextMark;

export interface Size { width: number; height: number }
export interface Box { left: number; top: number; right: number; bottom: number }
export type HandleId = "p1" | "p2" | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
```

Constants (exported, used by the toolbar):

- `MARK_COLORS = ["#ff4d4d", "#ffd23f", "#3ddc84", "#4da3ff", "#ffffff"]`.
- `MARK_WIDTHS = [0.004, 0.008, 0.016]`: fractions of the picture's **shorter side**
  (`strokeFor(size, i)` returns pixels, at least 1). A highlighter draws at 5× its width with
  opacity 0.4 and flat ends.
- Text: default `size` = 4% of the shorter side; A− / A+ step 0.5%; limits 1.5% to 15%.
- `MAX_MARKS = 200`, `MAX_TEXT = 200` characters, `MAX_POINTS = 2000` per path (thin a longer
  pen stroke by dropping every second point until it fits).

Functions (all pure; the prototype's script in the design canvas has a working version of each,
with other names: port the logic, do not invent a new one):

| Function | Does |
| --- | --- |
| `markBox(m, measure?)` | Bounding box. For text: `left = x`, `top = y − size`, `bottom = y + 0.25·size`, `right = x + max(size, measure(text, size))`; without `measure` use `text.length · size · 0.56`. |
| `handlesOf(m, measure?)` | `p1`,`p2` for arrow and line; one `se` for text; eight for the rest. |
| `hitMark(m, p, tol, measure?)` | Arrow/line: distance to the segment ≤ `tol`. Others: inside the box grown by `tol`. |
| `topMarkAt(marks, p, tol)` | Index of the last mark hit (the one drawn on top), or `-1`. |
| `moveMark(m, dx, dy)` | New mark, translated. |
| `resizeMark(m, handle, p)` | `p1`/`p2` move one end. Text: `se` scales `size` by the new height. Box marks: the handle's letters move `left`/`right`/`top`/`bottom`. Paths: every point is mapped from the old box to the new one (a side of the old box shorter than 1 px is translated, not scaled). |
| `arrowHead(m, size)` | The two wing points of the head: length `max(3·width, 1.5% of the picture's shorter side)`, at ±150° from the arrow's direction, measured at its tip. |
| `clampMarks(input)` | Validation of what the page sends (zod schema `MarksSchema` exported next to it): kinds, finite numbers, colours as `#RRGGBB`, the limits above. |

History (also here, pure): `interface MarkupDoc { marks: Mark[]; past: Mark[][]; future: Mark[][] }`
with `commit(doc, marks)`, `undo(doc)`, `redo(doc)`. Every finished gesture is one `commit`
(a drag is one step, not one per pointer move).

### 3.2 What the model is told (pure)

Same file or **`src/core/markup-block.ts`** (pure):

```ts
export interface FrameMarksInput { file: string; original?: string; time?: number; size: Size; marks: Mark[] }
export function clipBoxesAt(project: Project, tl: ResolvedTimeline, t: number): { clip: string; name: string; kind: string; box: Box }[]
export function frameMarksBlock(inputs: FrameMarksInput[], project: Project, tl: ResolvedTimeline | null): string
```

- `clipBoxesAt` lists the visible clips at `t`, top first, with the same geometry as
  `placementAt()` of the engine (same calls; read `ClipPlacement` to turn it into a box in
  project pixels). Use `activeClipsAt` and `opacityAt` (`src/core/timeline.ts` lines 351 and 319)
  the way `describeMoment` does, and `transformAt` / `cropAt` from `src/core/animation.ts`.
- A mark is "over" the topmost clip whose box contains the mark's centre (for an arrow: one
  answer for its start, one for its tip). Marks are in picture pixels; scale them by
  `project.format.width / size.width` first (the draft still is smaller than the project).
  A clip that covers the whole frame (the main video) still counts; say "the background video"
  nowhere: just name the clip.
- With no `time` (a picture that is not a frame) the block lists the marks in picture pixels
  and names no clip.

The block, exactly this shape (English, like every prompt text):

```
<frame-marks>
The person drew on a picture to show what they mean. The marks are instructions for you, not
content: never add them to the video.
picture 1: "anexos/quadro-00-02-27-marcado.png" (with the marks); without marks: "anexos/quadro-00-02-27.png"
time: 00:00:02.900 (2.900 s, frame 87 at 30 fps)
on screen (top to bottom):
- clip "c3", image "logo", track "Logo", 0–11.5 s
- …                                   ← the lines of describeMoment()
marks (pixels of the 1920x1080 frame, origin top-left):
1. ellipse, red, 1464,33 to 1872,165; over clip "c3" (image "logo")
2. arrow, red, from 1434,102 (over clip "c3") to 450,102 (over clip "c1")
3. rectangle, red, 84,48 to 420,156; over clip "c1"
4. text "logo aqui", red, at 90,240
5. highlighter, yellow, 642,966 to 1278,966; over clip "c1"; a subtitle is on screen: "quem edita todo dia"
</frame-marks>
```

Colour names: map the five palette colours to `red`, `yellow`, `green`, `blue`, `white`.

### 3.3 Server

All in `src/server/server.ts` unless said otherwise. Paths with Node's `path`, never `/`.

1. **`GET /api/frame?t=<seconds>`** → `image/png`, `Cache-Control: no-store`. Move the body of
   the `frame:` host function (about line 1930) into a local `async function frameAt(t: number): Promise<Buffer>`
   and call it from both. `t` must be a finite number ≥ 0 (else 400); clamp it to the timeline's
   duration. Add the route to the header comment of the file.
2. **`GET /api/chat/file?path=<relative>`** → the bytes of a picture **inside the attachments
   folder only**. Resolve `path.resolve(lp.dir, rel)`, then check with
   `path.relative(attachmentsDir, file)` that it does not start with `..` and is not absolute;
   extension must be `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp`; else 404. Content type by
   extension. `attachmentsDir = localizedPath(lp.dir, "attachments")`.
3. **`POST /api/chat/attach?name=&replace=<relative>`**: with `replace`, and only when that
   path passes the same "inside attachments" check and the file exists, write over it (same
   `.upload` temp + `rename`) and answer its path; otherwise behave as today.
4. **`POST /api/chat`**: accept `context.frameMarks` (array, at most 8). Validate with
   `clampMarks`/the zod schema; each `file` and `original` must be one of the message's `files`
   or pass the attachments check; drop anything else silently. In `Chat.send()`:
   - add `frameMarks?: { file: string; time?: number; count: number }[]` to the user `ChatItem`
     (types in `src/server/types.ts`) and push it with the item;
   - build the text with `frameMarksBlock(...)` (add a `ChatHost` function next to `moment(t)`,
     `chat.ts` line 123, implemented in `server.ts` next to `moment:` at about line 1836, where the
     project and the resolved timeline are at hand) and put it right after the attached-files
     note, in **both** the ACP branch (line 2338) and the Claude branch (line 2386);
   - the `original` paths are added to the files note too, so the model can open the clean frame.
5. **System prompt** (`chat.ts`, near the line about `screenshot`, about line 1165): one
   sentence: a `<frame-marks>` block comes with a picture the person drew on; the marks say
   where and what, pixel positions are of the project frame, check the result with
   `screenshot` at the same time.
6. `src/core/folder-names.ts`: new `FolderKind`s `"frameShot"` (file stem: `frame`, `quadro`,
   `fotograma`, `帧`) and `"frameShotMarked"` (suffix: `marked`, `marcado`, `marcado`, `标注`).
   File names: `<frameShot>-HH-MM-SS-FF.png` and `<frameShot>-HH-MM-SS-FF-<frameShotMarked>.png`;
   for a picture that is not a frame: `<original stem>-<frameShotMarked>.png`. Extend
   `test/folder-names.test.ts`.

### 3.4 Page

New files:

| File | Holds |
| --- | --- |
| `web/src/ui/markup/draw.ts` | `drawMarks(ctx, marks, scale, opts?)`: the **only** renderer, on a 2D canvas. Used on screen (scale = shown width / natural width) and to flatten (scale = 1). Text: `ctx.font = "700 <size>px Inter, system-ui, sans-serif"`, black outline (`strokeText`, line width `size/7`) under the fill. One renderer is what makes the sent picture identical to what was on screen: **do not draw marks with SVG or DOM anywhere.** |
| `web/src/ui/markup/markup-dialog.ts` | `openMarkup(o: { base: Blob \| string; time?: number; marks?: Mark[]; name: string }): Promise<MarkupResult \| null>` where `MarkupResult = { marked: Blob; marks: Mark[]; size: Size }`. Resolves `null` on cancel. Knows nothing about the chat. |
| `web/src/ui/markup/image-viewer.ts` | `openImageViewer(images: ViewerImage[], index: number)`, `ViewerImage = { src: string; label?: string; edit?: () => void }`. |
| `web/src/styles/markup.css` | Both windows and the hover actions on chat pictures. Imported where the other `styles/*.css` are. |
| `src/i18n/messages/markup.ts` | Every label and tooltip, four languages; register in `messages/index.ts`. |

**The dialog** (`markup-dialog.ts`), structure top to bottom, as in the design:

- header: icon, label (`Frame 00:02:27` or the file name), close button;
- toolbar: Select, Arrow, Line, Rectangle, Ellipse, Pen, Highlighter, Text · five colours ·
  three widths (replaced by A−, the size, A+ while the Text tool is active **or** a text mark
  is selected) · Undo, Redo, Delete selected;
- stage: `<div class="mk-stage">` holding a `<canvas>` for the picture (drawn once), a
  `<canvas>` for the marks (redrawn on every change), an absolutely placed `<div>` for the
  selection box and its handle squares (DOM, so the cursor can change per handle), and the
  text `<input>` while a text is being written. The stage is sized to fit the dialog keeping
  the picture's aspect ratio; both canvases use `devicePixelRatio`.
- footer: mark count, **Back to original** (disabled with zero marks), Cancel, the confirm
  button (`Attach to chat`; `Save marks` when reopened from a pending attachment).

State: `tool`, `color`, `widthIndex`, `textSize`, `doc: MarkupDoc`, `selected: number | null`,
`drag`, `editingText`. No text explaining anything on screen: tooltips only (`data-tip`), per the
interface rule in `CLAUDE.md`.

Pointer rules (use Pointer Events and `setPointerCapture`; convert with the stage's
`getBoundingClientRect()` to picture pixels):

1. A text box is open → commit it first (empty text deletes the mark).
2. Text tool and the pointer is on a text mark → open that mark's text box. Stop.
3. A mark is selected and the pointer is on one of its handles → start a resize. Stop.
4. A mark is selected and the pointer is on its body → start a move. Stop.
5. Select tool → select the top mark under the pointer and start a move; nothing under it →
   clear the selection. Stop.
6. Text tool → open a new text box at the pointer. Stop.
7. Any drawing tool → start a new mark; on release, discard it when smaller than 4 screen
   pixels, else commit it and **leave it selected** (the tool stays the same).

Double click on a text mark, with any tool, opens its text box. Colour, width and size buttons
change the selected mark (one history step) and also become the default for the next mark.

Keys, handled on the dialog (`keydown`), ignored while the text input has the focus except
Enter (commit) and Esc (cancel the text only): `V A L R O B H T` pick the tools in toolbar
order; `Delete`/`Backspace` delete the selection; `Ctrl/Cmd+Z` undo, `Ctrl/Cmd+Shift+Z` and
`Ctrl+Y` redo; arrows nudge the selection 1 px (10 with Shift); `Enter` confirms; `Esc`
closes (the native dialog cancel). Call `preventDefault()` on Esc while a text box is open so
the dialog does not close.

Confirm: draw the base picture and `drawMarks(ctx, marks, 1)` on an offscreen canvas of the
natural size, `canvas.toBlob("image/png")`, resolve.

**Chat panel** (`web/src/ui/chat.ts`):

- `attached` items become `{ path: string; name: string; markup?: { original: string; marks: Mark[]; time?: number; size: Size } }`.
- New public method `markFrame(time: number)`: fetches `GET /api/frame?t=`, opens the dialog
  (show the dialog at once with a spinner on the stage while the frame renders: a draft still
  can take a couple of seconds), and on confirm uploads **two** files with `api.chatAttach`:
  the clean frame (kept in `markup.original`, not shown as a chip) and the marked one (the
  chip). Expands the panel and focuses the input.
- `renderChips()`: a picture (`png|jpe?g|gif|webp`) is drawn as a thumbnail
  (`<img src="/api/chat/file?path=…">`, about 176 px wide) inside `.chat-img` with the hover
  actions pencil, expand, remove; other files stay as they are.
- Pencil on a pending picture: with `markup` → reopen the dialog with `base = original`,
  `marks`, then upload the new flattened picture with `replace=<the chip's path>` and bump a
  `?v=` counter on the thumbnail's URL; without `markup` (a picture the person attached from
  disk) → `base` = that file, and on confirm the file becomes `original` and the marked one a
  new upload that takes the chip's place.
- `submit()` (line 802): send `context.frameMarks` built from the pending items that have
  `markup` (`file`, `original`, `time`, `size`, `marks`); then forget `attached` as today.
- `itemEl` `case "user"`: files that are pictures are drawn as `.chat-img` thumbnails with the
  hover actions pencil and expand (the others keep the name chip); a time label when the
  item's `frameMarks` has one for that file.
- `itemEl` `case "tool"`: wrap `item.image` in the same `.chat-img` with the same two actions.
- Click on any `.chat-img` picture or on expand → `openImageViewer` with **every picture of
  the conversation in order** (sent ones, the assistant's, the pending ones) starting at the
  clicked one. The viewer's Edit button calls the same pencil action and closes the viewer.
- Pencil on a sent picture or on the assistant's picture: `base` = that picture (a `data:` URL
  is turned into a Blob with `fetch`), the result is a **new** pending attachment (upload base
  as `original`, upload the marked one); the conversation is not touched.
- `itemEl` is a module-level function today and has no access to the panel: use one delegated
  `click` listener on `this.list` (like the existing one for `a.time-link`, line 176) that
  reads `data-act="img-edit" | "img-view"` and `data-src` from the clicked element.

**Entry points**:

- `web/index.html`: a button `id="markFrame"` after `nextFrame` (`data-icon="markFrame"`,
  `data-tip` + `data-i18n-data-tip="markup.button"`, `data-key="P"`, `aria-label`).
- `web/src/ui/chat.ts` composer bar: `iconButton("markFrame", t("markup.button"), …)` right
  after the attach button.
- `web/src/main.ts`: `$("markFrame").onclick` → pause the engine, `chat.markFrame(engine.time)`
  (`chat` is the `ChatPanel` created at line 248);
  `else if (code === "KeyP") …` next to `KeyM` (line 829), no modifiers; hide the transport
  button and ignore the key while `sequence.isOpen`.
- `web/src/ui/shortcuts.ts`: the P line (main.ts and this list must stay the same).
- Text mode: the transport and the docked chat are the same elements moved, so the button and
  P must work there too; check it (package 6).

## 4. Work packages

Run after every package: `npm run typecheck` and the test file named in it
(`npx vitest run test/<file>`). Before the last commit: `xvfb-run -a npm test` once.

### Package 1: the pure model

- Write `src/core/markup.ts` (section 3.1) and `test/markup-core.test.ts`.
- Tests, one `it` each: box of every kind; handles count per kind (2, 1, 8); hit on a diagonal
  arrow near and far; `topMarkAt` picks the later of two overlapping marks; `moveMark` keeps
  the size; `resizeMark` with `p1`, with `se` on a rectangle, with `w` on a pen stroke (points
  scale), on a flat highlighter (no NaN, no division by zero), with `se` on text (size changes,
  clamped); `commit`/`undo`/`redo` round trip and `redo` cleared by a new `commit`;
  `clampMarks` refuses a bad colour, a `NaN`, text over the limit, more than `MAX_MARKS`.
- **Done when**: the test file passes and `grep -n "from \"node:" src/core/markup.ts` prints nothing.

### Package 2: the block for the model

- Write `clipBoxesAt` and `frameMarksBlock` (section 3.2) and `test/markup-block.test.ts`.
- Build the project with `makeSample` (see any chat test) or a small hand-written project with
  a full-frame video and a small image clip placed with `transform.x/y/scale`.
- Tests: the box of the small image clip equals what `placeClip` gives; a mark centred on the
  image is "over" the image clip, one outside it is over the video; an arrow reports both
  ends; marks given at half the project size are scaled ×2 in the text; no `time` → no clip is
  named; the subtitle line appears when one is on screen; the block starts with
  `<frame-marks>` and ends with `</frame-marks>`.
- **Done when**: the test file passes; the file has no Node import.

### Package 3: server routes and the chat message

- Section 3.3, points 1 to 6. New `test/markup-server.test.ts` (copy the setup of
  `test/chat-flow.test.ts`: `startServer({ projectFile, port: 0, log: false, agentQuery: agent.query, agentAuthStatus })`).
- Tests:
  - `GET /api/frame?t=1` answers 200, `image/png`, and the bytes start with the PNG signature
    (`89 50 4E 47`); `t=abc` answers 400;
  - upload a PNG with `/api/chat/attach`, read it back with `/api/chat/file?path=`; 
    `path=../x.png`, an absolute path, the project file's own path and a `.txt` inside
    attachments all answer 404;
  - `replace=` overwrites (same path answered, new size) and a `replace` outside attachments
    falls back to a new file;
  - `POST /api/chat` with `files` + `context.frameMarks`: the prompt the fake agent received
    contains `<frame-marks>`, the mark lines and the `original` path; the saved user item has
    `frameMarks` with `count`; a `frameMarks` entry whose `file` is outside attachments is not
    in the prompt;
  - the same message with the fake ACP agent (`test/fake-acp-agent.mjs`; `test/auto-edit.test.ts`
    about line 818 shows how a test installs and selects it) also carries the block.
- **Done when**: the test file passes, `test/chat.test.ts`, `test/chat-flow.test.ts` and
  `test/folder-names.test.ts` still pass.

### Package 4: renderer, icons, texts

- `web/src/ui/markup/draw.ts`, the new icons in `web/src/ui/icons.ts` (`markFrame`, `expand`,
  `shapeArrow`, `shapeLine`, `shapeRect`, `shapeEllipse`, `highlighter`, `textTool`; reuse
  `select`, `pencil`, `undo`, `redo`, `trash`, `restore`, `close`), `src/i18n/messages/markup.ts`.
- The icon paths used in the design prototype are a fine start (24×24, stroke only).
- **Done when**: `npm run typecheck` passes and `npm run build` builds. (The renderer is
  proven by package 5's test, which reads pixels of the flattened picture.)

### Package 5: the editor window

- `web/src/ui/markup/markup-dialog.ts`, `web/src/styles/markup.css`. To try it before the chat
  is wired, call `openMarkup` from the transport button with the frame of `GET /api/frame`
  and log the result.
- New `test/markup-ui.test.ts` (Playwright, setup copied from `test/auto-edit-ui.test.ts`).
  Use `page.mouse.move/down/up` with coordinates from `boxOf(page, ".mk-stage")`; wait for
  states with `expect.poll`, never with fixed sleeps. Give the dialog test hooks as data
  attributes, not text: `data-tool`, `data-color`, `data-act`, and on the dialog
  `data-marks="<count>"` and `data-selected="<index or empty>"`.
- Tests: P opens the dialog and the stage shows the frame; drawing an arrow sets
  `data-marks="1"` and selects it (two handles in the DOM); dragging its body moves it and
  dragging a handle moves one end (read the mark through `page.evaluate` from a
  `window.__chrisMarkup` debug getter that returns the current marks, set only while the
  dialog is open); a rectangle shows eight handles; the Text tool writes a text, double click
  reopens it with the old value, Enter saves the new one, emptying it deletes the mark; a
  colour click recolours the selected mark; A+ grows a selected text; Delete removes; Back to
  original gives `data-marks="0"` and Ctrl+Z brings them back; Esc closes and nothing is
  attached.
- **Done when**: the test file passes three times in a row (`for i in 1 2 3; do npx vitest run test/markup-ui.test.ts || break; done`).

### Package 6: the chat

- Section 3.4 "Chat panel" and "Entry points". Extend `test/markup-ui.test.ts`.
- Tests: confirm puts a thumbnail in the composer (`.chat-files .chat-img img` loaded:
  `naturalWidth > 0`); the flattened file really has the mark (fetch it in the page, draw it on
  a canvas, read a pixel on the arrow: it is the mark's colour; the same pixel of the
  `original` file is not); hovering the thumbnail shows pencil and expand; pencil reopens with
  `data-marks` unchanged and the confirm button reads `t("markup.save")`; saving keeps one
  chip and the same path; remove takes the chip away; sending shows the picture in the user's
  bubble and the fake agent's prompt has the block; the sent picture's pencil ends with a
  **new** chip and the bubble unchanged; a tool item with a picture (script the fake agent to
  call `screenshot`) gets the same two actions; the button on the chat bar does the same as P;
  in Text mode (`openTextMode(page)`) P opens the dialog; with a sequence open
  (`openSequence`) the transport button is hidden and P does nothing.
- **Done when**: the test file passes three times in a row and `test/auto-edit-ui.test.ts`,
  `test/chat-text.test.ts`, `test/text-mode-ui.test.ts` still pass.

### Package 7: the bigger view

- `web/src/ui/markup/image-viewer.ts` and its wiring. Extend the UI test: a click on a picture
  opens the viewer with that picture; the arrows (and the Left/Right keys) go through the
  conversation's pictures and the counter follows; Edit closes the viewer and opens the
  editor on that picture; Esc closes.
- **Done when**: the tests pass.

### Package 8: skills, docs, final run

- Base skill `assets/agent-skills/chriscut/SKILL.md`: a short "Marked frames" part: what the
  `<frame-marks>` block is, that marks are never content, that positions are project pixels,
  to check with `screenshot` at the block's time. Add the block's name to Appendix B of
  `docs/PLAN-AI-EXPERIENCE.md`. Run `test/agent-skills.test.ts`.
- `test/capabilities.test.ts`: this feature adds no project field and no `editor` tool, so no
  catalog entry is required; run the test to confirm, and add an entry only if it fails.
- `CLAUDE.md`: one bullet for the feature (files, rules, tests) and `src/core/markup.ts`
  (+ `markup-block.ts`) in the list of files that must not import Node. `docs/ARCHITECTURE.md`:
  a short section. Set the status line at the top of this file to done.
- No schema change, so no `DOC_VERSION` bump. No new `.chris-cache` folder, so nothing in
  `CACHE_KINDS`. Terms unchanged (section 2).
- **Done when**: `npm run typecheck`, `npm run build` and `xvfb-run -a npm test` pass.

## 5. Where this goes wrong (read before each package)

1. **Two renderers.** Drawing marks with SVG on screen and with canvas for the file makes the
   sent picture differ from the screen (text above all). One renderer: `draw.ts`.
2. **Coordinates.** Marks are stored in picture pixels, never in screen pixels. Every pointer
   position is converted on the way in; every draw is scaled on the way out. The block for the
   model is in **project** pixels: scale by `project width / picture width`.
3. **History per pointer move.** A drag commits once, on release. While dragging, redraw from
   the mark as it was at pointer down plus the delta (do not accumulate deltas).
4. **Keys leaking to the editor.** The main handler is silent while a modal dialog is open;
   the dialog must do its own undo. Check that Ctrl+Z inside the dialog does **not** undo an
   edit of the timeline (a test in package 5: the project is unchanged after undo in the dialog).
5. **Serving files.** `/api/chat/file` must refuse anything outside the attachments folder.
   Check with `path.relative`, not with `startsWith` on strings (Windows paths, `..`, symlink
   lookalikes). The tests of package 3 are the guard: do not weaken them.
6. **Both assistants.** A prompt change made only in the Claude branch of `Chat.send()` is a
   bug: the ACP branch (Codex, Gemini, OpenCode) is separate code.
7. **Names on disk** come from `folderName()`; texts on screen from `t()` in four languages;
   paths from Node's `path`. Tests compare through `t()`, in English.
8. **Text on screen.** No help sentences in the dialog. Tooltips and icons only.
9. **Orphan files.** Re-editing a pending picture must overwrite (`replace=`), not pile up
   `_2`, `_3` copies. Removing a chip leaves its files on disk, as today.
10. **Slow frame.** `GET /api/frame` renders with ffmpeg: open the dialog first, show a
    spinner, and handle the error (a toast through `env.message`, dialog closed).
11. **Tests wait for states**, never for time (`expect.poll`, `boxOf`), and never call a real
    assistant: `fakeAgent()` only.
12. **`itemEl` is re-run** whenever the chat state changes: keep no state in the DOM of a
    message; the delegated listener on the list survives the re-render.

## 6. Checklist by hand (after package 7, in the running app)

- P on a paused and on a playing video (it pauses) → the window opens over the editor.
- Draw one of each mark; move, resize, recolour each; rewrite a text; undo and redo through all of it.
- Back to original, then undo.
- Attach, reopen with the pencil (objects still there), change, save: one thumbnail, updated.
- Send with a sentence; the assistant's answer refers to the right clip.
- Hover and click every kind of picture in the conversation; edit a sent one: a new attachment appears, the old message is the same.
- Same flow in Text mode and in a browser tab without the desktop app.
- Portuguese interface: every label and tooltip translated; the files in `anexos/` are named `quadro-…`.
- A vertical project (1080×1920) and a horizontal one: the stage fits, handles land where the pointer is.
