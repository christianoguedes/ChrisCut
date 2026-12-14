# beats.json

The whole scene in one JSON file next to `index.html`. `TOY.film({ beats: "beats.json" })` reads it. Times are the animation's own seconds, from 0. Colours are numbers (`0xf2c933` written as `15911219`) or CSS strings where noted.

```json
{
  "id": "main",
  "duration": 10,
  "font": { "family": "Work Sans", "url": "fonts/WorkSans-ExtraBold.ttf", "weight": 800 },
  "cast": {
    "you":   { "shirt": 15911219, "pants": 2777038, "hair": "tuft" },
    "pharm": { "coat": true, "pants": 3816004, "hair": "bald", "mustache": true, "bowtie": true }
  },
  "sets": {
    "shop":  { "type": "pharmacy", "sign": "FARMÁCIA" },
    "crowd": { "type": "crowd", "count": 127 }
  },
  "props": {
    "box": { "type": "medBox", "label": "ANALGÉSICO" }
  },
  "words": [[0.15, "Você"], [0.45, "foi"], [0.62, "comprar"]],
  "beats": [
    { "id": "b1", "start": 0, "end": 2.4, "set": "shop", "say": "Você foi comprar um analgésico",
      "cast": { "you":   { "at": "counterLeft",  "action": "talk", "expr": "happy", "talk": true },
                "pharm": { "at": "counterRight", "action": "idle" } },
      "props": { "box": { "at": "counterTop" } },
      "camera": { "size": "wide", "on": "counter", "move": "pushIn" } }
  ]
}
```

## Top level

| key | |
| --- | --- |
| `id` | the composition id (`data-composition-id`), usually `main` |
| `duration` | seconds; defaults to `data-duration`, else the last beat's end |
| `font` | optional: a font file inside the folder for labels and signs (`family`, `url`, `weight`); without it, the system sans-serif |
| `cast` | name → character options (below) |
| `sets` | name → `{ "type": <set>, …options }` |
| `props` | name → `{ "type": <prop>, …options }` |
| `words` | optional `[time, word]` pairs (animation time): mouths of characters with `talk: true` follow them. From `get_script`, minus the narration's start |
| `seed` | optional number: another handheld-shake pattern |
| `beats` | the beats, in time order, without gaps |

## Characters (`cast`)

`skin`, `shirt`, `pants`, `shoes`, `hairColor` (colours); `hair`: `tuft`, `short`, `bun`, `bald` (grey sides), `none`; `coat: true` (white coat), `bowtie`, `mustache`, `glasses`; `scale` (1 = adult ~1.45 m; 0.6 a child). Give each character a different shirt colour: the audience tells them apart by colour.

## Sets and their anchors

A beat names one set; only that set and the characters of the beat are visible. Each set has anchors: named places where a character stands (`at`) or the camera looks (`on`).

| set (`type`) | options | anchors |
| --- | --- | --- |
| `pharmacy` | `sign` (text), `signColor`, `wall`, `background` | `counter` (the middle of the counter), `counterLeft` (customer, faces right), `counterRight` (clerk, faces left), `behindCounter`, `front` (facing the counter), `counterTop` (a prop on the counter), `shelf`, `window` |
| `room` | `wall`, `sofa`, `background` | `center`, `sofa`, `left`, `right` (facing each other at 45°), `door`, `window`, `table` |
| `studio` | `color` (the backdrop) | `center`, `left`, `right`, `back` |
| `crowd` | `count` (127 = 1 + 6 rings), `heroIndex`, `ring` (colour of the marker), `seed` | `center`, `hero` (the one person who stands out: put a character there; it is scaled to the crowd) |

A cast entry can nudge its place: `"x": 0.2, "z": -0.1` (metres), `"yaw": 30` (degrees), `"scale"`.

## Props

| `type` | options |
| --- | --- |
| `medBox` (default) | `label`, `accent` (CSS colour), `w`, `h`, `d` |
| `sign` | `text`, `w`, `h`, `bg`, `fg` (CSS colours), `border: false` |
| `table`, `sofa`, `frame`, `door`, `plant`, `clock`, `ladder`, `counter`, `shelf`, `window` | sizes and colours (see references/kit.md) |

Per beat, a prop is in one mode (absent from the beat: hidden):

- `{ "at": "<anchor>" }` — resting there;
- `{ "held": "<character>" }` — at that character's chest, hands on it (use `action: "hold"`);
- `{ "held": ["<a>", "<b>"] }` — between two characters, both pairs of hands on it (a tug of war: `action: "tug"` on both, `opts.phase: 3.14` on one);
- `{ "fly": { "from": ["<a>", "<b>"] or "<a>", "v": [x, y, z], "spin": 10, "at": <time> } }` — thrown from where it was at the start of the beat (or at `at`), falls with gravity and lands on the floor. `v` in m/s (up ~3–4).

## Beats

| key | |
| --- | --- |
| `id` | short name, used in messages |
| `start`, `end` | seconds; the next beat starts where this one ends |
| `set` | a set name |
| `say` | the narration of the beat (documentation: the beat sheet's text) |
| `cast` | character → `{ at, action, opts, expr, talk, keys, x, z, yaw, scale }` |
| `props` | prop → mode (above) |
| `labels` | `[{ "text", "at": <character or anchor>, "style": "dark" \| "red" \| "white" \| "yellow", "delay": s, "y": m, "scale" }]` |
| `camera` | the shot, in words (below) |

**Actions**: `idle`, `talk`, `hold`, `point`, `wave`, `think`, `shock`, `cheer`, `jump`, `walk` (in place), `tug`, `fall` (`opts.dir`: 1 back, -1 front). A change inside a beat: `keys: [{ "t": 1.2, "action": "shock", "expr": "shout" }]` (absolute time).

**Expressions**: `neutral`, `happy`, `grin`, `grit`, `shout`, `shock`, `sad`, `angry`, `think`, `worried`, or an object `{ "mouth": "open", "eyes": 1.2, "brows": 0.4 }`. Blinks are automatic.

## Camera words

`{ "size", "on", "angle", "move", "shake", "dutch", "yaw", "distance", "fov", "aperture" }`

- `size`: `extreme` (eyes), `close` (head and shoulders), `medium` (waist up; a group shot when `on` is a place), `wide` (whole bodies and the set), `establishing`.
- `on`: a character of the beat, or an anchor of the set. On a place with several characters the shot widens to keep all of them in frame.
- `angle`: `front` (default), `left`, `right` (~35° to the side), `high` (looking down), `low` (looking up, heroic), `top`.
- `move`: `static` (a slight drift), `pushIn`, `pullOut`, `orbitLeft`, `orbitRight`, `craneUp`, `craneDown`.
- `shake`: handheld amount (1 default; 2 = chaos; 0 = tripod). `dutch`: roll in degrees, a number or `[from, to]` (default: a small random tilt). `yaw`: force the direction the camera comes from (degrees). `distance`: multiplier (1.2 = a bit further). `aperture`: depth of field in the high tier (0 = off).
- The camera always stays on the set's open side (never inside a wall or behind the counter). Exact control: `"from": { "pos": [x,y,z], "look": [x,y,z], "fov": 36 }`, `"to": {…}`.

## From the script

`get_script` lines look like `12@3.40 farmacêutico`. With the narration starting at T on the timeline, a word at s seconds is `s − T` in the animation. Beats start a little before their first word (0.1–0.2 s) so the cut lands with the speech.
