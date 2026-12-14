# PF. Project format: hand-off

## What I built

- Two new optional fields in the project schema (spec 6.3), no behaviour yet:
  - `subtitles.style.shadowColor`: optional hex colour (`#RRGGBB`, same `hexColor` rule as the other style colours). Unset means black (`#000000`).
  - `clips[].autoZoom`: optional number strictly greater than 1 (the marker "Hide the jumps" will set; render and preview ignore it).
- Both went into the **existing** format version `0.0.2`: `npm run check:doc-version -- --base v0.5.0` reported "format 0.0.1 → 0.0.2 (not released yet)", so per the one-version-per-release rule `DOC_VERSION` was **not** bumped; only the `0.0.2` fingerprint in `schema/doc-versions.json` and the `0.0.2` line of the "Format version" table were updated.
- Regenerated `schema/project.schema.json` (`npm run dev -- schema --out schema/project.schema.json`).
- Documented both fields in `docs/PROJECT-FORMAT.md` (clip example and bullet list; subtitle style example; version table).
- Tests: an old project without the fields parses and re-parses with no new keys; a project with them round-trips (in memory and on disk through `loadProject`/`saveProject`); bad values are refused with the path `clips.0.autoZoom`; the JSON Schema exposes both as optional.

## Files changed

- `src/schema/project.ts` (two fields with JSDoc and `describe()`)
- `schema/project.schema.json` (regenerated)
- `schema/doc-versions.json` (fingerprint of `0.0.2`: `58eda3de8032b2c16ccb0fb406a48065a769da7eb292fdde6e9011cf39f8e4a3`)
- `docs/PROJECT-FORMAT.md`
- `test/schema.test.ts` (3 new tests, 1 extended; additions only)
- `test/doc-version.test.ts` (1 new on-disk test; additions only)
- `docs/text-journey/handoff/PF.md` (this note)

`src/schema/doc-version.ts` is unchanged (no bump needed).

## Tests run and results

```
$ npm run check:doc-version -- --base v0.5.0
Since v0.5.0: format 0.0.1 → 0.0.2 (not released yet).
Project format 0.0.2 (schema 58eda3de8032…): ok.

$ npm run typecheck
> tsc -p tsconfig.json --noEmit && tsc -p web/tsconfig.json
(no errors)

$ xvfb-run -a npx vitest run test/schema.test.ts test/doc-version.test.ts
 Test Files  2 passed (2)
      Tests  15 passed (15)

$ CHRISCUT_SKIP_WEB_BUILD=1 xvfb-run -a npx vitest run test/agent-skills.test.ts   (reads docs/PROJECT-FORMAT.md)
 Test Files  1 passed (1)
      Tests  9 passed (9)
```

## Decisions not in the spec

- `shadowColor` has **no zod default** (`hexColor.optional()`), so parsing never adds the key: "an old project without the fields opens unchanged" holds byte for byte, and `SubtitleStyle["shadowColor"]` is `string | undefined`. The spec's "default `#000000`" is the meaning of unset (written in the JSDoc, the `describe()` and the manual); readers (P5: render `src/render/ass.ts`, `src/core/captions.ts`, preview `web/src/engine/subtitles.ts`) must use `style.shadowColor ?? "#000000"`. This copies how `shadow` and `letterSpacing` already are optional with the default described in prose.
- `autoZoom` is `z.number().gt(1).optional()` with no upper bound (spec says only "> 1"); zod 4 already refuses `Infinity`/`NaN`. Placed right after `transform` in `ClipSchema` since it is a marker of `transform.scale`.
- The manual's clip example uses `"autoZoom": 1.08` (the `JUMP_ZOOM` of spec 6.1).

## Needs from another package

- P5 (caption style): read `style.shadowColor ?? "#000000"` in the render and the preview, add `shadowColor` to `CaptionPreset` and the preset key list in `src/core/captions.ts`, and add the coloured-shadow case to `test/preview.test.ts`.
- P2 (journey logic): `applyJumpZoom` / `removeJumpZoom` set and delete `clip.autoZoom` (type is already in `Clip`).
- If the assistant prompt or a skill describes caption styles field by field (P12), mention `shadowColor` there.

## Known gaps

- No behaviour: render and preview do not read `shadowColor` yet, and nothing sets `autoZoom` yet (owned by P5 and P2, as planned).
- Full test suite not run (only the package's files and the one other test that reads `docs/PROJECT-FORMAT.md`).
