# subtitles.style fields

Every field applies to all captions (items may override only `x`/`y`). Edit with `patch_project`, e.g.
`{"op":"replace","path":"/subtitles/style/fontSize","value":72}`; a field that is not set yet takes `"op":"add"`.

| Field | Type / values | Default | Notes |
|---|---|---|---|
| `fontFamily` | font name | `"Inter"` (new projects: `"Work Sans"` or the person's default look) | Any font installed on the computer, or a bundled one. |
| `fontSize` | px, > 0 | 64 (new projects: 7 % of the short side) | Output pixels. |
| `bold`, `italic` | boolean | true, false | |
| `uppercase` | boolean | false | Capitals on screen; the text itself stays as typed. |
| `shadow` | boolean, optional | unset (animated: on, static: off) | Drop shadow under the text (not drawn with a box). |
| `shadowColor` | `#RRGGBB`, optional | unset (black, `#000000`) | Colour of the shadow, in the render and the preview. Only drawn when the shadow is. |
| `color` | `#RRGGBB` | `#FFFFFF` | Text color. |
| `outlineColor` | `#RRGGBB` | `#000000` (new projects `#0D2428`) | |
| `outlineWidth` | px ≥ 0 | 4 | 0 = no outline. |
| `backgroundColor` | `#RRGGBB`, optional | unset | A box behind the text; remove the field for no box. |
| `backgroundOpacity` | 0–1 | 0.6 | Of the box. |
| `letterSpacing` | px, −20…100, optional | unset (animated: −0.5, static: 0) | |
| `align` | `left` / `center` / `right` | `center` | |
| `x` | px, optional | frame center | Center of the text block. |
| `y` | px, optional | 80 % of the height | Baseline (bottom) of the text block. |
| `maxWidth` | px, optional | 85 % of the width | Wrap width; also decides how many words fit in "one line". |
| `animation` | `none`, `palavra`, `subir`, `maquina`, `negrito`, `karaoke`, `caixa`, `foco`, `cor`, `custom` | `none` (new projects `palavra`) | Only items with `words` animate. `custom`: the one in `custom`. |
| `custom` | `{ name, path, colors?, letters? }`, optional | unset | Written by `set_caption_animation` (do not edit `path` by hand); kept when another animation is chosen. See custom-animation.md. |
| `highlightColor` | `#RRGGBB` | `#FC831E` | `palavra`, `karaoke`, `foco`, `cor`. |
| `boxColor` | `#RRGGBB` | `#FC831E` | `caixa`. |
| `dimOpacity` | 0–1 | 0.45 | `negrito`, `karaoke`: words not said yet. |
| `emphasisScale` | 1–2.5 | 1.3 | `foco`: size of the word being said. |
| `wordsPerGroup` | 1–12 | 5 | Most words shown together. |
| `lines` | `one` / `two` / `word` | `one` | How much shows at once (animated captions); a phrase that would take more lines is scaled down to fit. |

`subtitles.hidden: true` hides every caption (preview and render) without deleting them.
