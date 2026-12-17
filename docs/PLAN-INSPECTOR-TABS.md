# Clip inspector in three tabs — implementation plan

**Audience:** the agent that will code this. Follow it step by step, in order. Where this plan and the
prototype differ, **this plan wins** (the differences are listed in section 9).

**Prototype (the look to match):** https://claude.ai/artifact/6BqBEBuDga1PrEgHTwS9su
Three boards: `1 · Imagem`, `2 · Efeitos`, `3 · Áudio` (text in Portuguese; press Play to click around).

## 1. The problem and the idea

Today a selected clip shows up to 12 sections stacked in one long scroll
(`clipPanel` in `web/src/ui/inspector.ts`): time, speed, variables, auto reframe, motion, crop,
transitions, remove background, blurred backdrop, chroma key, audio, delete. Every animatable row
carries four keyframe buttons, and every effect that is **off** still costs a title, an ⓘ and a
checkbox line.

The new panel:

1. A **sticky top**: name + delete icon, the type line, the time values with **Speed as a 4th value**,
   then a **tab bar** with three tabs: **Image · Effects · Audio**.
2. **Image tab:** four quick-action tiles, then foldable sections (Variables, Auto reframe, Motion, Crop).
3. **Effects tab:** transitions as two cards, then one line per effect with a **switch**; the effect's
   controls show under it only while it is on.
4. **Audio tab:** volume, fade, then ducking and "Improve voice" as switch lines.
5. **Keyframes:** a row that is not animated shows only the stopwatch; previous / diamond / next
   appear only on a row that has keyframes.
6. Tabs show a **count** of what is on inside them, so nothing active is hidden.

## 2. Scope — read before touching anything

**Change only these files:**

| File | What |
|---|---|
| `web/src/ui/inspector.ts` | everything in section 4 |
| `web/src/ui/icons.ts` | four new icons (4.12) |
| `web/src/main.ts` | one line: pass `reframe` to the `Inspector` (4.11) |
| `web/src/style.css` | the CSS of section 5, appended at the end of the file |
| `src/i18n/messages/inspector.ts` | the new keys of section 6 |
| `test/*.ts` | the edits of section 7 and one new file `test/inspector-tabs.test.ts` |
| `CLAUDE.md` | one sentence (section 8) |

**Do NOT:**

- change `src/schema`, `src/core`, `src/render`, `src/server` or the project file. No schema change
  means **no `DOC_VERSION` bump** and nothing in `src/core/capabilities.ts`.
- change `projectPanel`, `subtitlePanel`, `stylePanel`, `subtitleList` (the other three faces of the
  inspector stay exactly as they are).
- change the signature or the output of the exported helpers `scrubInput`, `dragText`, `prow`,
  `stateBadge`, `section`: `web/src/ui/sequence.ts`, `caption-style.ts` and the Settings panels import
  them. Add **new** helpers instead.
- change the shortcut dispatch (`[`, `]`, `Alt+K` live in `web/src/main.ts` and do not depend on the
  buttons being on screen).
- put explanatory sentences on screen. Tips go in `data-tip` (project rule "no text clutter").
- write any on-screen text by hand: every label comes from `t()` with the four languages.
- remove or rename any selector listed in section 3.

## 3. Selector contract (tests and other code rely on these — keep every one)

| Selector | Where it must still be |
|---|---|
| `.insp-head`, `input.insp-name`, `.insp-head .sub` | sticky top |
| `section.tgrid`, `.tcell` | sticky top |
| `.speed-presets button[data-speed="…"]` (+ `.on`), `[data-speed-hint]` | sticky top, speed cell |
| `[data-prop="xy"]`, `[data-prop="scale"]`…, `.kfs`, `.kf.watch`, `.kf.dia`, `.sc-in` | Image tab, Motion |
| `section.rf-sec[data-reframe="working|ready|error|stale"]`, `.rf-state`, `.rf-chip`, `.rf-face`, `.rf-val`, `.rf-smooth`, `.rf-framing button[data-framing]`, `[data-act="reframe-smooth|reframe-cancel|reframe-change|reframe-remove|reframe-retry"]` | Image tab |
| `section.crop-sec`, `button.crop-on-preview`, `button.crop-reset`, `.drag-text` | Image tab |
| `[data-var]`, `[data-var-row]`, `.var-reset` | Image tab (animation clips) |
| `.add-tr`, `.dz-chip` (inside `.insp`) | Effects tab |
| `[data-act="cutout-toggle"]` (a real `<input type="checkbox">`), `.cutout-state`, `[data-act="cutout-save"]`, `[data-act="cutout-retry"]` | Effects tab |
| `.presets`, `.swatch[data-color]`, `.swatch.custom input[type=color]`, `.dropper`, `.hex` | Effects tab |
| `.duck[data-duck="off|on|locked"]`, `[data-act="duck-toggle"]` (real checkbox), `[data-act="duck-lock"]`, `[data-act="duck-restore"]`, `.duck-state` | Audio tab |
| `.voice[data-voice]`, `[data-act="voice-open"]`, `.voice-card[data-engine]`, `.voice-state`, `[data-act="voice-restore"]`, `[data-act="voice-retry"]` | Audio tab |
| In `.insp section h3`, the **first child's text** is the title; **Auto reframe comes right before Motion** | Image tab |

New selectors this plan adds (use exactly these names):

`.insp-top`, `.insp-tabs`, `.insp-tabs button[data-tab="image|effects|audio"]` (+ `.on`),
`.tab-count`, `.insp-tab[data-tab]`, `.quick`, `.quick button[data-quick="center|fill|crop|follow"]`,
`section.fold[data-fold="vars|reframe|motion|crop"]` (+ `.open`), `.fold-head`, `.fold-title`,
`.fold-btn`, `.fx-list`, `.fx` (+ `.on`), `.fx-head`, `.fx-label`, `.fx-body`, `label.sw`,
`[data-act="speed-more"]`, `[data-act="delete-clip"]`, `[data-act="backdrop-toggle"]`,
`[data-act="chroma-toggle"]`, `.tr-cards`, `.tr-card[data-side="in|out"]`, `.vol-range`.

## 4. `web/src/ui/inspector.ts`, step by step

### 4.1 New state on the `Inspector` class

Add next to `private lastKey = "";`:

```ts
type ClipTab = "image" | "effects" | "audio";
type FoldKey = "vars" | "reframe" | "motion" | "crop";
```

(put the two `type` lines above `export class Inspector`), and inside the class:

```ts
  /** The clip panel's tab; remembered from one clip to the next. */
  private clipTab: ClipTab = "image";
  /** Foldable sections of the Image tab. `crop` undefined = open only when the clip has a crop. */
  private open: { vars: boolean; reframe: boolean; motion: boolean; crop: boolean | undefined } = { vars: true, reframe: true, motion: true, crop: undefined };
  /** The speed presets row under the time values. */
  private speedOpen = false;
```

### 4.2 `render()`: react to a new selection

In `render()`, the line `this.lastKey = key;` exists. Replace it with:

```ts
    const changed = key !== this.lastKey;
    this.lastKey = key;
    if (changed) {
      // A transition was selected (timeline, or "+ Dissolve"): its controls are in Effects.
      if (this.store.selection?.kind === "transition") this.clipTab = "effects";
      this.open.crop = undefined;
    }
```

Nothing else changes in `render()` or `onTime()`.

### 4.3 New helpers (private methods of the class, after `section()`)

```ts
  /** An on/off switch: a real checkbox (tests check/uncheck it) drawn as a switch by CSS. */
  private switchInput(on: boolean, act: string, label: string, change: (on: boolean) => void): HTMLElement {
    const input = h("input", { type: "checkbox", checked: on, "data-act": act, "aria-label": label });
    input.addEventListener("change", () => change(input.checked));
    return h("label", { class: "sw" }, input, h("i", {}));
  }

  /**
   * One effect as a line: icon, name (its explanation is the tooltip), state marks, switch.
   * `body` (the effect's controls) shows under it only while it is on.
   */
  private fxRow(
    o: { cls: string; icon: string; label: string; tip: string; on: boolean; act: string; change(on: boolean): void; marks?: (HTMLElement | null)[] },
    ...body: (HTMLElement | null)[]
  ): HTMLElement {
    const head = h(
      "div",
      { class: "fx-head" },
      inlineIcon(o.icon, 16),
      h("span", { class: "fx-label", "data-tip": o.tip }, o.label),
      ...(o.marks ?? []),
      this.switchInput(o.on, o.act, o.label, o.change),
    );
    const shown = body.filter(Boolean);
    return h("div", { class: `fx ${o.cls}${o.on ? " on" : ""}` }, head, o.on && shown.length ? h("div", { class: "fx-body" }, ...shown) : null);
  }

  /**
   * A foldable section. The title is the h3's FIRST child (tests read it); its tooltip replaces the ⓘ.
   * `marks` (a state badge, a reset button, a short summary) sit between the title and the chevron.
   */
  private fold(key: FoldKey, title: [string, string], open: boolean, marks: (HTMLElement | null)[], ...children: (HTMLElement | null)[]): HTMLElement {
    const toggle = () => {
      this.open[key] = !open;
      this.render(true);
    };
    const chev = iconButton(open ? "up" : "down", t("inspector.fold"), toggle, { cls: "sm flat fold-btn" });
    chev.setAttribute("aria-expanded", String(open));
    const head = h("h3", { class: "fold-head" }, h("span", { class: "fold-title", "data-tip": title[1], onclick: toggle }, title[0]), ...marks, chev);
    const sec = h("section", { class: `fold${open ? " open" : ""}` }, head, ...(open ? children : []));
    sec.dataset.fold = key;
    return sec;
  }
```

### 4.4 Keyframe buttons: only the stopwatch on a row without keyframes

In `animated()`, replace the whole `row.append( h("span", { class: "kfs" }, …) );` call with:

```ts
    const watch = btn("stopwatch", on ? t("inspector.animOff") : t("inspector.animOn"), () =>
      this.apply(list.reduce((p, pr) => setAnimated(p, c.id, pr, local, !on, frame), this.store.project)), on ? "on watch" : "watch");
    const kfs = h("span", { class: "kfs" }, watch);
    // Previous / diamond / next only once the row has keyframes: an idle row shows one quiet button.
    if (on)
      kfs.append(
        btn("keyPrev", t("inspector.kfPrev"), () => this.env.seek(c.start + prev!), "flat", prev === undefined, "["),
        btn("keyframe", here ? t("inspector.kfRemove") : t("inspector.kfAdd"), () => this.apply(list.reduce((p, pr) => toggleKeyframe(p, c.id, pr, local, frame), this.store.project)), here ? "on dia" : "flat dia", false, "Alt+K"),
        btn("keyNext", t("inspector.kfNext"), () => this.env.seek(c.start + next!), "flat", next === undefined, "]"),
      );
    row.append(kfs);
```

Everything above it in `animated()` (the `times`, `on`, `here`, `prev`, `next`, `btn`, the `row.classList`
and `row.dataset.prop` lines) stays.

### 4.5 `clipPanel()`: the new skeleton

Keep, unchanged, the top of `clipPanel` that computes `media`, `asset`, `isImage`, `isAudio`, `len`,
`up`, `tt`, `frame`, `local`, `val`, `setAt`, `fitSel`, `quick`, `kind`. Then build the pieces of 4.6
to 4.10 and **replace the final `return [...]`** with:

```ts
    const isAnim = !!asset && isAnimationAsset(asset);
    const hasAudioTab = !(isImage || (media && !media.hasAudio));
    const tabsAvail: ClipTab[] = isAudio ? ["audio"] : hasAudioTab ? ["image", "effects", "audio"] : ["image", "effects"];
    // The remembered tab may not exist for this clip (an audio clip has only Audio): show the first, keep the memory.
    const tab = tabsAvail.includes(this.clipTab) ? this.clipTab : tabsAvail[0];

    const fxCount = [c.transitionIn, c.transitionOut, c.cutout, c.backdrop, c.chromaKey?.enabled].filter(Boolean).length;
    const audioCount = [c.audio.duck, c.audio.voice].filter(Boolean).length;
    const tabDefs: Record<ClipTab, { label: string; icon: string; count: number }> = {
      image: { label: t("inspector.tabImage"), icon: "image", count: 0 },
      effects: { label: t("inspector.tabEffects"), icon: "spark", count: fxCount },
      audio: { label: t("inspector.tabAudio"), icon: "volume", count: audioCount },
    };
    const tabBar =
      tabsAvail.length > 1
        ? h(
            "div",
            { class: "insp-tabs", role: "tablist", "aria-label": t("inspector.tabs") },
            ...tabsAvail.map((id) => {
              const d = tabDefs[id];
              const b = h(
                "button",
                { type: "button", class: id === tab ? "on" : "", role: "tab", "aria-selected": String(id === tab), onclick: () => ((this.clipTab = id), this.render(true)) },
                inlineIcon(d.icon, 15),
                h("span", {}, d.label),
                d.count ? h("b", { class: "tab-count" }, String(d.count)) : null,
              );
              b.dataset.tab = id;
              return b;
            }),
          )
        : null;

    const body =
      tab === "image"
        ? [quickRow, varsSec, reframeSec, motionSec, cropSec]
        : tab === "effects"
          ? [transitionSec, fxList]
          : [audioSec];
    const pane = h("div", { class: "insp-tab" }, ...body.filter((x): x is HTMLElement => !!x));
    pane.dataset.tab = tab;
    return [h("div", { class: "insp-top" }, header, timeSec, tabBar), pane];
```

Only the **active** tab's content is put in the DOM. (The pieces of the other tabs are still built;
that is fine and keeps the code simple.)

### 4.6 Sticky top

**Header.** Keep `nameInput` as is. Replace the `header` constant with (the id stays on the type line):

```ts
    const del = iconButton("trash", t("inspector.deleteClip"), () => this.apply(deleteClip(this.store.project, c.id)), { cls: "sm flat danger", data: { act: "delete-clip" } });
    const header = h(
      "div",
      { class: "insp-head" },
      h("div", { class: "insp-head-row" }, nameInput, del),
      h("div", { class: "sub" }, /* the same template string as today */),
    );
```

Delete the old `const danger = …` (the red button at the bottom).

**Time values + speed.** Keep the three `tcell`s. Add a 4th when `speedApplies(asset?.type)`, and delete
the method `speedSection()` and its call (`speedSec`):

```ts
    let speedCell: HTMLElement | null = null;
    let speedPresets: HTMLElement | null = null;
    if (speedApplies(asset?.type)) {
      const sp = clipSpeed(c);
      const setSp = (v: number) => setClipSpeed(this.store.project, this.store.media, c.id, v);
      const more = iconButton(this.speedOpen ? "up" : "down", t("inspector.speedPresets"), () => ((this.speedOpen = !this.speedOpen), this.render(true)), { cls: "sm flat", data: { act: "speed-more" } });
      more.setAttribute("aria-expanded", String(this.speedOpen));
      const quiet = sp < 0.25 || sp > 4;
      speedCell = h(
        "div",
        { class: "tcell speed-cell" },
        h("label", { "data-tip": t("inspector.speedHint") }, t("inspector.speed")),
        h(
          "div",
          { class: "speed-val" },
          this.scrub(sp, (v) => setSp(Math.min(MAX_SPEED, Math.max(MIN_SPEED, v))), { step: 0.05, min: MIN_SPEED, max: MAX_SPEED, digits: 2, suffix: "×", tip: t("inspector.speedTip") }),
          quiet ? h("span", { class: "state-badge error", "data-speed-hint": "", "data-tip": t("inspector.speedQuiet"), "aria-label": t("inspector.speedQuiet") }, inlineIcon("mute", 13)) : null,
          more,
        ),
      );
      if (this.speedOpen)
        speedPresets = h(
          "div",
          { class: "seg wrap speed-presets" },
          ...[0.25, 0.5, 1, 2, 4].map((v) => h("button", { class: Math.abs(sp - v) < 1e-6 ? "on" : "", "data-speed": String(v), onclick: () => this.apply(setSp(v)) }, fmtSpeed(v))),
        );
    }
```

and append `speedCell, speedPresets` as the last two children of the existing
`h("section", { class: "tgrid" }, …)`.

### 4.7 Image tab

**Quick tiles** (`quickRow`). Not for audio clips. Each tile is a `<button>` with an icon over a short label.

```ts
    const tile = (id: string, icon: string, label: string, tip: string, run: () => void, cls = "") => {
      const b = h("button", { type: "button", class: cls, "data-tip": tip, onclick: run }, inlineIcon(icon, 18), h("span", {}, label));
      b.dataset.quick = id;
      return b;
    };
    const canFollow = !!this.env.reframe && canReframeClip(p, this.store.media, c);
    const following = !!c.reframe || !!this.store.snapshot.reframe?.[c.id];
    const quickRow = isAudio
      ? null
      : h(
          "div",
          { class: "quick" },
          tile("center", "dot", t("inspector.quickCenter"), t("inspector.center"), () => this.apply(up({ transform: { x: undefined, y: undefined } as never }))),
          tile("fill", "fit", t("inspector.quickFill"), t("inspector.fillScreen"), () => this.apply(up({ transform: { fit: "cover", scale: 1, x: undefined, y: undefined, rotation: 0 } as never }))),
          this.env.cropOnPreview
            ? tile("crop", "crop", t("inspector.quickCrop"), t("inspector.cropOnPreviewHint"), () => {
                this.open.crop = true;
                this.env.cropOnPreview?.(c.id);
                this.render(true);
              }, "crop-on-preview")
            : null,
          canFollow
            ? tile("follow", "person", t("inspector.quickFollow"), t("reframe.tip"), () => {
                if (following) {
                  this.open.reframe = true;
                  this.render(true);
                } else this.env.reframe?.(c.id);
              }, following ? "on" : "")
            : null,
        );
```

Notes:
- The Crop tile **is** the "Crop on the preview" button (class `crop-on-preview`); so **delete** the
  `onPreview` button inside `cropSection()`.
- The two transform patches are copied from today's `quick("dot", …)` and `quick("fit", …)` calls. Delete
  those two calls; keep the third (`quick("refresh", …, true)`, the reset) for the Motion header.

**Variables** (`varsSec`, animation clips only). In `variablesSection()` replace both
`return this.section([t("inspector.vars"), tip], …)` with
`return this.fold("vars", [t("inspector.vars"), tip], this.open.vars, [], …)` (same children).

**Auto reframe** (`reframeSec`). In `reframeSection()`:
- replace `const sec = this.section([t("reframe.title"), t("reframe.tip")], whoRow);` with
  ```ts
  // While it works, failed or went stale the section stays open: the person must see it.
  const rfOpen = this.open.reframe || st !== "ready";
  const sec = this.fold("reframe", [t("reframe.title"), t("reframe.tip")], rfOpen, [badge], whoRow);
  ```
- delete the line `if (badge) sec.querySelector("h3")!.append(badge);` (the badge is now a mark).
- replace `if (st === "working" || !c.reframe) return sec;` with
  `if (st === "working" || !c.reframe || !rfOpen) return sec;` (the smoothness and framing rows are
  appended only to an open section).
- keep `sec.classList.add("rf-sec")` and `sec.dataset.reframe = st ?? "stale"`.

**Motion** (`motionSec`, was `transformSec`; `null` for audio). Same rows as today, minus the two quick
buttons, with the reset in the header:

```ts
    const resetMotion = quick("refresh", t("inspector.reset"), { fit: isImage ? "none" : "contain", scale: 1, x: undefined, y: undefined, rotation: 0, opacity: 1 }, true);
    const motionSec = isAudio
      ? null
      : this.fold(
          "motion",
          [t("inspector.motion"), t("inspector.motionHint")],
          this.open.motion,
          [resetMotion],
          /* the four this.animated(…) rows, unchanged */
          this.easeRow(c, local),
          h("div", { class: "f prow" }, h("span", {}, t("inspector.fit")), h("div", { class: "vals" }, fitSel)),
        );
```

**Crop** (`cropSec`, `null` for audio). In `cropSection()`:
- delete `onPreview` (see above);
- compute `const cropOpen = this.open.crop ?? (!!c.crop || keyed);`
- replace the `this.section(…)` call with
  ```ts
  const sec = this.fold(
    "crop",
    [t("inspector.crop"), t("inspector.cropHint")],
    cropOpen,
    [cropOpen || c.crop || keyed ? null : h("small", { class: "fold-sum" }, t("inspector.cropNone")), cropOpen ? reset : null],
    /* the animated top/bottom row, the left/right row and the dragText feather, unchanged */
  );
  ```
  `reset` moves from the end of the section into the header marks (it keeps its class `crop-reset`).
- keep `sec.classList.add("crop-sec")`.

**Order in the Image tab** (already in 4.5): tiles, Variables, Auto reframe, Motion, Crop.
Auto reframe must stay immediately before Motion.

### 4.8 Effects tab

**Transitions** (`transitionSec`, `null` for audio). Keep `transitionSection()`'s logic; change only the
wrapping so the two sides sit side by side as cards:

- in `row(side)`, wrap what it returns: `const card = h("div", { class: "tr-card" }, /* the prow */); card.dataset.side = side; return card;`
- the section becomes
  ```ts
  const sec = h(
    "section",
    { class: "tr-sec" },
    h("h3", {}, h("span", { "data-tip": t("inspector.transHint") }, t("inspector.transitions")), /* the existing dz-chip span */),
    h("div", { class: "tr-cards" }, row("in"), row("out")),
  );
  ```
  (no ⓘ: the hint is the title's tooltip; the `dz-chip` keeps its `onpointerdown`).

**Effect lines** (`fxList`, `null` for audio): one `section.fx-list` with up to three `fxRow`s, in this
order. Each of the three existing methods now **returns the `fxRow`** instead of a section.

```ts
    const fxItems = [cutoutSec, backdropSec, chromaSec].filter((x): x is HTMLElement => !!x);
    const fxList = fxItems.length ? h("section", { class: "fx-list" }, ...fxItems) : null;
```

(keep today's conditions for when each of the three exists.)

`cutoutSection()` — replace from `const toggle = …` down to the end with:

```ts
    const marks: (HTMLElement | null)[] = [];
    if (on) {
      /* keep the existing lines that compute status, st, pct, text and the save() function */
      marks.push(
        stateBadge("cutout-state", st, text, st === "working" ? `${pct}%` : undefined),
        photo && status?.state === "ready" ? save(status.url) : null,
        st === "error" ? iconButton("refresh", t("cutout.retry"), () => void fetch(`/api/cutout/${encodeURIComponent(c.id)}/retry`, { method: "POST" }), { cls: "sm flat", data: { act: "cutout-retry" } }) : null,
      );
    }
    return this.fxRow({ cls: "cutout-sec", icon: "person", label: t("cutout.title"), tip: `${t("cutout.tip")}\n${t("cutout.hint")}`, on, act: "cutout-toggle", change: (v) => this.apply(setClipCutout(this.store.project, c.id, v)), marks });
```

`backdropSection()`:

```ts
    const bd = c.backdrop;
    return this.fxRow(
      { cls: "backdrop-sec", icon: "drop", label: t("inspector.backdrop"), tip: t("inspector.backdropHint"), on: !!bd, act: "backdrop-toggle", change: (v) => this.apply(up({ backdrop: v ? { blur: 0.5 } : undefined })) },
      bd ? this.slider(t("inspector.blur"), bd.blur, (v) => up({ backdrop: { blur: Math.max(0, Math.min(1, v)) } }), { min: 0, max: 100, step: 1, scale: 100, suffix: "%" }) : null,
    );
```

`chromaSection()` — keep everything that builds `set`, the swatches, `picker`, `customSwatch`, `hex`,
`dropper`. Delete the `toggle` checkbox and its listener, and return:

```ts
    return this.fxRow(
      {
        cls: "chroma-sec", icon: "eyedropper", label: t("inspector.chroma"), tip: t("inspector.chromaHint"), on: enabled, act: "chroma-toggle",
        change: (v) => {
          if (v) this.apply(set({ enabled: true }));
          else if (key) this.apply(up({ chromaKey: { enabled: false } as never }));
        },
      },
      h("div", { class: "presets" }, ...presetButtons, customSwatch, dropper, custom ? hex : null),
      this.slider(t("inspector.tolerance"), key?.similarity ?? 0.15, (v) => set({ similarity: Math.max(0.01, Math.min(1, v)) }), { min: 1, max: 100, step: 1, scale: 100, suffix: "%" }),
      this.slider(t("inspector.softness"), key?.blend ?? 0.08, (v) => set({ blend: Math.max(0, Math.min(1, v)) }), { min: 0, max: 100, step: 1, scale: 100, suffix: "%" }),
    );
```

### 4.9 Audio tab

`audioSec` keeps its condition (`null` when `isImage || (media && !media.hasAudio)`). It becomes two
blocks inside one wrapper `div`:

```ts
        h(
          "div",
          {},
          h("section", { class: "audio-sec" }, volumeRow, fadeRow),
          isAnim ? null : h("section", { class: "fx-list" }, this.duckRows(c), this.voiceRows(c)),
        )
```

No "Audio" title: the tab already says it.

**Volume row.** The existing animated `prow` (scrub + mute button) gains a range before the scrub:

```ts
    const volScrub = this.scrub(val("volume"), setAt("volume"), { scale: 100, min: 0, max: 400, suffix: "%" });
    const volRange = h("input", { type: "range", class: "vol-range", min: "0", max: "200", step: "1", value: String(Math.min(200, Math.round(val("volume") * 100))), "aria-label": t("inspector.volume") });
    volRange.addEventListener("input", () => {
      volScrub.querySelector("input")!.value = volRange.value;
      this.store.transient(setAt("volume")(Number(volRange.value) / 100));
    });
    volRange.addEventListener("change", () => this.store.commit());
```

and the row is `this.animated(c, "volume", local, this.prow(t("inspector.volume"), volRange, volScrub, /* the mute iconButton, unchanged */))`.
(The range stops at 200 %; the number still goes to 400 %. This is the same live-then-commit pattern as `slider()`.)

**Fade row:** unchanged.

**Ducking** — `duckRows()` keeps `wrap` (`div.duck[data-duck]`) and all its logic. Changes:
- add the classes: `class: \`fx duck${d ? " on" : ""}\``;
- replace the first `wrap.append(h("label", { class: "f prow check" … }))` with a head built like `fxRow`'s:
  ```ts
  const head = h("div", { class: "fx-head" }, inlineIcon("waves", 16), h("span", { class: "fx-label", "data-tip": t("ducking.tip") }, t("ducking.title")),
    this.switchInput(!!d, "duck-toggle", t("ducking.title"), (v) => this.apply(v ? setClipDuck(this.store.project, c.id, {}) : unlockAndOff(this.store.project, c.id))));
  wrap.append(head);
  const body = h("div", { class: "fx-body" });
  ```
  delete the old `toggle` input and its listener;
- every later `wrap.append(…)` (restore button, amount row, lock button) becomes `body.append(…)`, and
  before each `return wrap` that follows them add `wrap.append(body);`
- the state badge: replace `wrap.querySelector(".f.prow .vals")?.append(badge);` with
  `head.insertBefore(badge, head.lastChild);` (the badge sits just before the switch).

**Improve voice** — `voiceRows()` keeps `wrap` (`div.voice[data-voice]`) and all its logic. Changes:
- add the classes: `class: \`fx voice${v ? " on" : ""}\``;
- build one head for every state, first thing after `wrap`:
  ```ts
  const choosing = this.voiceChoosing === c.id;
  const head = h("div", { class: "fx-head" }, inlineIcon("spark", 16), h("span", { class: "fx-label", "data-tip": t("inspector.voiceTip") }, t("inspector.voiceImprove")),
    this.switchInput(!!v || choosing, v ? "voice-restore" : "voice-open", t("inspector.voiceImprove"), (on) => {
      if (v) set(undefined);                       // on → off: back to the original sound
      else ((this.voiceChoosing = on ? c.id : null), this.render(true)); // off → the choice of engine
    }));
  wrap.append(head);
  const body = h("div", { class: "fx-body" });
  ```
- **off, not choosing:** `return wrap;` (delete the old button row);
- **off, choosing:** `body.append(/* the existing .voice-cards div */); wrap.append(body); return wrap;`
  (delete the old `.voice-head` line with its close button: turning the switch off cancels);
- **on:** the engine row and the strength row go in `body` (`body.append(…)` instead of `wrap.append(…)`);
  the state badge and the retry button go in the head: `head.insertBefore(x, head.lastChild)` for each;
  delete the old `voice-restore` icon button (the switch does it); end with `wrap.append(body); return wrap;`.

### 4.10 Things that disappear

After the steps above these are unused; delete them: `speedSection()`, the `danger` constant, the
`info` import if nothing else in the file uses it (the project and subtitle panels still call
`this.section([title, tip])`, which uses `info`: so most likely it stays — let `npm run typecheck` decide).

### 4.11 `InspectorEnv` and `web/src/main.ts`

In `InspectorEnv` (top of `inspector.ts`) add:

```ts
  /** Opens the auto reframe dialog for a clip (the "Follow person" tile). Without it the tile is not shown. */
  reframe?(clipId: string): void;
```

In `web/src/main.ts`, in the object passed to `new Inspector($("inspector"), store, { … })`, add:

```ts
  reframe: (clipId) => reframeDialog(clipId),
```

(`reframeDialog` is a hoisted `function` declared further down in the same file; the timeline already uses it.)

### 4.12 `web/src/ui/icons.ts`: four icons

Add to the icon map, in the same style as its neighbours (24×24, stroke only):

```ts
  crop: `<path d="M6.5 3v14.5H21"/><path d="M3 6.5h14.5V21"/>`,
  person: `<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>`,
  drop: `<path d="M12 3.5c3.8 4.6 5.8 7.7 5.8 10.6a5.8 5.8 0 0 1-11.6 0c0-2.9 2-6 5.8-10.6Z"/>`,
  waves: `<path d="M4 14v-4M8 17V7M12 14.5v-5M16 16V8M20 13.5v-3"/>`,
```

If a name already exists, keep the existing one and use it.

## 5. CSS — append to the end of `web/src/style.css`

```css
/* ---------- Clip inspector in tabs (web/src/ui/inspector.ts, docs/PLAN-INSPECTOR-TABS.md) ---------- */
.insp-top { position: sticky; top: 0; z-index: 3; background: var(--panel); }
.panel.right > .insp > .insp-top { padding-right: 0; }
.insp-top > .insp-head { padding-right: 34px; border-bottom: 0; } /* room for the panel's collapse button */
.insp-head-row { display: flex; align-items: center; gap: 4px; }
.insp-head-row .insp-name { flex: 1; min-width: 0; }
.ib.danger { color: #e88a8a; }
.insp-top section.tgrid { border-bottom: 0; padding-top: 2px; }
.tcell > label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.speed-val { display: flex; align-items: center; gap: 2px; min-width: 0; }
.speed-val .sc { min-width: 0; flex: 1; }
.insp .tgrid .speed-presets { grid-column: 1 / -1; display: flex; }
.insp .tgrid .speed-presets button { flex: 1; }

.insp-tabs { display: flex; padding: 0 6px; border-bottom: 1px solid var(--line); }
.insp-tabs button { flex: 1; min-width: 0; height: 36px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; background: none; border: 0; border-bottom: 2px solid transparent; color: var(--muted); cursor: pointer; font-size: 12.5px; }
.insp-tabs button:hover { color: var(--text); }
.insp-tabs button.on { color: var(--text); border-bottom-color: var(--accent); }
.tab-count { min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: var(--accent); color: #14161a; font-size: 10.5px; font-weight: 600; line-height: 16px; text-align: center; }

.quick { display: grid; grid-template-columns: repeat(auto-fit, minmax(0, 1fr)); gap: 6px; padding: 10px 12px; border-bottom: 1px solid var(--line); }
.quick button { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; height: 52px; padding: 0 2px; min-width: 0; background: var(--panel-2); border: 1px solid var(--line); border-radius: 7px; color: var(--muted); cursor: pointer; font-size: 11px; }
.quick button span:last-child { max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.quick button:hover { color: var(--text); }
.quick button.on { color: var(--text); border-color: var(--accent-line); background: var(--accent-bg); }

.insp section.fold > h3.fold-head { margin: -4px 0; gap: 6px; min-height: 26px; }
.insp section.fold.open > h3.fold-head { margin-bottom: 6px; }
.fold-title { flex: 1; min-width: 0; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fold-head .ib, .fold-head .state-badge, .fold-sum { text-transform: none; letter-spacing: 0; font-weight: 400; }
.fold-sum { color: var(--muted); font-size: 11.5px; }
.rf-sec h3 .state-badge { margin-left: 0; }

.insp section.fx-list { padding-top: 4px; padding-bottom: 4px; }
.fx-head { display: flex; align-items: center; gap: 8px; min-height: 34px; }
.fx-head > .ii { color: var(--muted); }
.fx.on > .fx-head > .ii { color: var(--accent); }
.fx-label { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-body { padding: 0 0 8px 24px; }

.sw { position: relative; flex: none; width: 30px; height: 17px; cursor: pointer; }
.sw input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.sw i { position: absolute; inset: 0; border-radius: 9px; background: #4a5160; transition: background .12s; }
.sw i::after { content: ""; position: absolute; top: 2px; left: 2px; width: 13px; height: 13px; border-radius: 50%; background: #fff; transition: transform .12s; }
.sw input:checked + i { background: var(--accent); }
.sw input:checked + i::after { transform: translateX(13px); }
.sw input:focus-visible + i { outline: 2px solid var(--accent-line); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { .sw i, .sw i::after { transition: none; } }

.tr-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.tr-card { min-width: 0; padding: 4px 8px; background: var(--panel-2); border: 1px solid var(--line); border-radius: 7px; }
.tr-card .f.prow { flex-wrap: wrap; margin: 0; }
.tr-card .f.prow > span:first-child { width: 100%; font-size: 11px; }
.vol-range { flex: 1; min-width: 40px; }
/* ---------- end of clip inspector in tabs ---------- */
```

The checkbox inside `.sw` is transparent but **covers the whole switch**, so a click (and Playwright's
`check()` / `uncheck()`) lands on the real input. Do not use `display: none` or `visibility: hidden` on it.

Check by eye and fix small paddings if needed; do not change the selectors.

## 6. i18n — add to `src/i18n/messages/inspector.ts`

```ts
  "inspector.tabs": { en: "Clip properties", pt: "Propriedades do clipe", es: "Propiedades del clip", zh: "片段属性" },
  "inspector.tabImage": { en: "Image", pt: "Imagem", es: "Imagen", zh: "画面" },
  "inspector.tabEffects": { en: "Effects", pt: "Efeitos", es: "Efectos", zh: "效果" },
  "inspector.tabAudio": { en: "Audio", pt: "Áudio", es: "Audio", zh: "音频" },
  "inspector.quickCenter": { en: "Center", pt: "Centralizar", es: "Centrar", zh: "居中" },
  "inspector.quickFill": { en: "Fill", pt: "Preencher", es: "Llenar", zh: "填满" },
  "inspector.quickCrop": { en: "Crop", pt: "Recortar", es: "Recortar", zh: "裁剪" },
  "inspector.quickFollow": { en: "Follow person", pt: "Seguir pessoa", es: "Seguir persona", zh: "跟随人物" },
  "inspector.fold": { en: "Show or hide", pt: "Mostrar ou ocultar", es: "Mostrar u ocultar", zh: "显示或隐藏" },
  "inspector.speedPresets": { en: "Speed presets", pt: "Atalhos de velocidade", es: "Atajos de velocidad", zh: "速度预设" },
  "inspector.cropNone": { en: "No crop", pt: "Sem recorte", es: "Sin recorte", zh: "未裁剪" },
```

Keys that stop being used on screen (`inspector.audio`, `inspector.audioHint`, `inspector.chromaToggle`,
`inspector.backdropOn`, `cutout.on`, `inspector.voice`, `inspector.voiceChoose`): leave them in the
message files unless a test (e.g. an "unused keys" check) asks for their removal.

## 7. Tests

Add to `test/helpers.ts`:

```ts
/** The clip inspector shows one tab at a time: open the one a control lives in. */
export async function inspTab(page: Page, tab: "image" | "effects" | "audio"): Promise<void> {
  const b = page.locator(`.insp-tabs button[data-tab="${tab}"]`);
  await b.click();
  await page.locator(`.insp-tab[data-tab="${tab}"]`).waitFor();
}
```

Existing tests to edit (line numbers are from before this change; search by the quoted text):

| File | What to change |
|---|---|
| `test/editor.test.ts` ~289 | `'.insp .ib[data-icon="refresh"]'` still works (Image tab is the default). If strict mode complains about two matches, use `'.insp [data-fold="motion"] .ib[data-icon="refresh"]'`. |
| `test/editor.test.ts` ~297–331 (chroma) | after selecting the clip: `await inspTab(page, "effects")`. Replace `page.locator("label.check", { hasText: t("inspector.chromaToggle") })` with `page.locator('[data-act="chroma-toggle"]')` (clicking it still toggles). Replace `page.locator("section", { hasText: t("inspector.chroma") })` with `page.locator(".chroma-sec")`. |
| `test/editor.test.ts` ~433–437 (keyframes) | a row without keyframes now has **one** button: `expect(await row.locator(".kf").count()).toBe(1)`; delete the `.kf:disabled` line; replace `row.locator(".kf.dia").click()` with `row.locator(".kf.watch").click()` (it adds the first keyframe, as before). Update the comment. Later in the same test, after the row is animated, `.kf` count is 4. |
| `test/preview.test.ts` ~288 and ~456 | before the first `.speed-presets` use on each page: `await page.locator('#inspector [data-act="speed-more"]').click()` (use that test's page variable: `spage`, `apage`). |
| `test/timeline-ui.test.ts` ~130 | before `.insp .dz-chip`: `await inspTab(page, "effects")`. |
| `test/format-backdrop.test.ts` ~155 | `await inspTab(page, "effects")`, and the toggle is `page.locator('[data-act="backdrop-toggle"]')`. |
| `test/cutout.test.ts` ~203, ~229, ~296 | `await inspTab(page, "effects")` before reading `#inspector` controls. |
| `test/ducking.test.ts` ~331 | `await inspTab(page, "audio")` first. |
| `test/voice.test.ts` ~281–310 | `await inspTab(page, "audio")` first. `[data-act="voice-open"]` and `[data-act="voice-restore"]` are now the **same switch** (the attribute changes with the state): `.click()` on them keeps working; `count()` of `voice-open` after restoring is still 1. |
| `test/crop.test.ts` | `button.crop-on-preview` is now the Crop tile (same class): no change expected. Where a test reads rows of `section.crop-sec` on a clip **without** a crop and without having clicked the tile, first click `'.crop-sec .fold-btn'`. |
| `test/reframe-inspector.test.ts` | no change expected (the section stays open and right before Motion). |
| `test/sequence-ui.test.ts` ~427–444 (`.insp [data-var]`) | no change expected (Variables is in the default tab). |

Run the whole suite; a test not listed here that fails on an inspector selector gets the same
treatment: open the right tab with `inspTab` first. **Never** delete an assertion to make a test pass.

New file `test/inspector-tabs.test.ts` (Playwright, modelled on the setup of `test/reframe-inspector.test.ts`
or `test/editor.test.ts`: own folder with `freshDir("inspector-tabs")`, texts compared through `t()`,
states awaited with `expect.poll`). Cases:

1. A video clip shows three tabs; Image is on; the pane is `.insp-tab[data-tab="image"]`.
2. Clicking Effects swaps the pane; the choice **survives selecting another video clip**.
3. An audio-only clip shows **no** `.insp-tabs` and the pane is `audio`; an image clip shows two tabs (no Audio).
4. Selecting a transition (`store.select({ kind: "transition", clipId, side: "in" })`) opens Effects.
5. Turning chroma key on through `[data-act="chroma-toggle"]` shows `.tab-count` = `1` on the Effects tab; off removes it.
6. An idle Motion row has one `.kf`; after `.kf.watch` it has four.
7. `[data-act="speed-more"]` shows `.speed-presets`; a preset changes `clips[].speed`.
8. `[data-act="delete-clip"]` removes the clip.
9. The fold button of Motion hides its rows and shows them again.

## 8. Finish

1. `npm run typecheck`
2. `npm test` (on Linux: `xvfb-run -a npm test`). Everything green.
3. Run the app (`npm run dev`), select a video clip, an image, an audio clip and an animation clip, and
   compare with the prototype in the four interface languages (long labels must ellipsize, not wrap).
4. `CLAUDE.md`, in the "Interface: no text clutter" bullet, add one sentence: *"The clip inspector is
   three tabs (Image · Effects · Audio; `clipPanel` in `web/src/ui/inspector.ts`, plan in
   `docs/PLAN-INSPECTOR-TABS.md`): a new clip feature goes in one of them, an on/off effect as an
   `fxRow` (a switch line whose controls show only while on), never as a new always-open section."*
5. If `docs/guide` has a page or screenshot of the inspector, update it.
6. Commit with a clear title, e.g. `Clip inspector: three tabs (Image, Effects, Audio)`.

## 9. Where this plan differs from the prototype (on purpose)

- **Auto reframe sits above Motion and starts open** (a test and the current behaviour rely on the
  order; a section that is working or failed must be visible). Its title stays "Auto reframe"
  (`reframe.title`); only the tile says "Follow person".
- **Idle rows show the stopwatch**, not a diamond; an animated row shows stopwatch + previous + diamond + next.
- **Volume** has a range (0–200 %) **and** the number (0–400 %).
- **Ducking** shows the amount in dB with "Lock as keyframes" / "Restore automatic", as today.
- **Improve voice**: the switch first opens the choice between the local engine and the online one;
  nothing is processed (and no credits are spent) until a card is chosen.
- **Animation clips**: "Texts / Variables" is the first section of the Image tab (not drawn in the prototype).
- The clip id stays on the type line (`video · 1920×1080 · c1`).

## 10. Acceptance checklist

- [ ] A video clip with nothing turned on fits without scrolling in a 760 px tall panel, in every tab.
- [ ] No section title of the clip panel has an ⓘ; every former hint is a `data-tip`.
- [ ] Every control that existed before still exists (compare against section 3) and does the same thing,
      each change still one undo step.
- [ ] Tab memory, the transition → Effects jump and the counts work as in section 7's new tests.
- [ ] The project, caption and sequence inspectors look exactly as before.
- [ ] `npm run typecheck` and `npm test` pass; no text was written without `t()`.
