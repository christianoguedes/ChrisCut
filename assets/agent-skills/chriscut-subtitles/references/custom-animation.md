# Custom caption animation: the contract

`set_caption_animation { name, code?, colors?, letters?, style? }` writes `code` to `<animations>/<captions>/<name>.js` in the project, sets `subtitles.style.animation = "custom"` and `subtitles.style.custom = { name, path, colors, letters }`. Undoable with Ctrl+Z. The same name rewrites the same file.

## The file

A plain script body (not a module): helper functions and constants are fine, nothing runs at load.

```js
function draw(w, u) {
  // ...
  return { opacity, x, y, scale, rotate, color, textShadow, backgroundColor, fontWeight, letters };
}
function css(o) { return "..."; } // optional
```

`draw(w, u)` is called for **every word of the phrase on screen, every frame**, from scratch (the video can be sought both ways: never keep state between calls; compute everything from `w`).

`w` (read-only):

| Field | Meaning |
|---|---|
| `t` | the time (s, timeline) |
| `start`, `end` | when the word is said |
| `next` | when the next word starts (the phrase's end for the last word) |
| `current` | the word is being said: `t` in `[start, max(end, next))` |
| `index`, `count` | the word's place in its phrase and the phrase's word count |
| `text`, `letters` | the word (as shown) and its number of letters |
| `phrase` | `{ index, start, end, count }`: the phrase appears at `start` and goes at `end` |
| `k` | pixel scale of the page (1 at full size, less in drafts): multiply px written inside strings (`textShadow`) by it |
| `color` | the style's text color (`#RRGGBB`) |
| `colors` | the colors you declared, id → `#RRGGBB` (what the person picked) |

`u` (helpers): `clamp(x)` (0–1), `mix(hexA, hexB, m)` (a CSS color between two `#RRGGBB`), `rgba(hex, a)`, `lerp(a, b, m)`, `back(x)` (ease out with a small overshoot, 0–1), `out(x)` (ease out, 0–1).

Returned fields, all optional (a missing field = the plain word):

| Field | Value |
|---|---|
| `opacity` | 0–1 |
| `x`, `y` | offset in **frame px** (the runtime scales them); negative `y` = up |
| `scale` | 1 = normal; a word that grows pushes the others of its line aside (never over them) |
| `rotate` | degrees |
| `color`, `textShadow`, `backgroundColor` | CSS strings (no `url()`) |
| `fontWeight` | 100–900 |
| `letters` | share of the letters shown, 0–1 (needs `letters: true` in the call: the words are split into letters) |

`css(o)` (optional) returns extra CSS for the captions page, with `o = { k, colors, color, fontSize }` (fontSize in px × k). Selectors: `.grp` (a phrase), `.line`, `.w` (a word), `.c` (a letter, with `letters: true`). Use it for things like `.w{padding:0 .1em;border-radius:.2em}`; never to move or hide phrases.

What the editor keeps doing (do not reimplement): grouping words into phrases (`lines`, `wordsPerGroup`), scaling a phrase down when it would take more lines, the phrase's fade out, raising phrases over a lower third, the outline and the drop shadow of the style (your `textShadow` replaces the drop shadow while you return one).

## Refused (the tool says why; nothing is written)

- Names anywhere in the code: `window`, `document`, `globalThis`, `navigator`, `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `Worker`, `postMessage`, `require`, `import`, `process`, `eval`, `Function`, `constructor`, `__proto__`, `prototype`, `Reflect`, `Proxy`, `setTimeout`, `setInterval`, `requestAnimationFrame`, `Promise`, `localStorage`, `cookie`…
- Outside strings and comments: `self`, `parent`, `top`, `frames`, `location`, `export`, `module`, `async`, `await`, `Date`, `performance`, `random` (`Math.random`), `crypto`, `with`, `this`, `arguments`. The preview and the export must draw the same frame: no clock, no randomness (for variety, derive it from `w.index`, `w.phrase.index` or `w.text`).
- `\u`/`\x` escapes, `url(`, `@import`, `http(s)://`, `</script`, `<!--`.
- No `function draw(`, a syntax error, more than 64 KB, more than 6 colors, color ids not like `glow`/`main-2`, values not `#RRGGBB`.

At run time, if `draw` throws (or the file was broken by hand), the captions show as still text, with no animation; the export never breaks. Always check with `screenshot`.

## Example: neon, the spoken word glowing

```js
// The spoken word lights up in the "glow" color; the others wait dimmed.
function draw(w, u) {
  var on = w.current ? u.clamp((w.t - w.start) / 0.12) : 0;
  var off = w.t >= w.next ? u.clamp(1 - (w.t - w.next) / 0.25) : 0;
  var g = Math.max(on, off * 0.4);
  return {
    opacity: w.t < w.start ? 0.55 : 1,
    color: u.mix(w.color, "#F3E8FF", g),
    textShadow: g > 0 ? "0 0 " + 6 * w.k + "px " + w.colors.glow + ", 0 0 " + 16 * w.k * g + "px " + w.colors.glow : "",
    scale: 1 + 0.06 * on,
  };
}
```

```json
{ "name": "Neon", "code": "<the code above>", "colors": { "glow": { "label": "Glow", "value": "#B48CFF" } }, "style": { "outlineWidth": 0 } }
```

Other ideas: a drop (`y: -40 * (1 - u.back(p))` with `p = u.clamp((w.t - w.start) / 0.25)`), typing (`letters: true`, return `letters: u.clamp((w.t - w.start) / Math.max(0.05, w.end - w.start))`), a marker behind the spoken word (`backgroundColor: w.current ? w.colors.mark : ""` plus `css` with padding and radius), a gentle tilt alternating by `w.index % 2`.
