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

`skin`, `shirt`, `pants`, `shoes`, `hairColor` (colours, best from `TOY.palette`: references/style.md); `hair`: `tuft`, `short`, `long`, `curly`, `bun`, `bald` (grey sides), `none`; `beard`, `mustache`, `glasses`, `bowtie`; `coat: true` (white coat); `skirt: true` (+ `skirtColor`); `hat`: `cap`, `beanie`, `hardhat` (+ `hatColor`); `build`: `slim`, `regular`, `heavy`; `scale` (1 = adult ~1.45 m; 0.6 a child). `type`: a ready-made person (`kid`, `elder`, `doctor`, `worker`, `student`, `presenter`, or one you made: references/style.md), the other options change it. Give each character a different shirt colour: the audience tells them apart by colour.

## Sets and their anchors

A beat names one set; only that set and the characters of the beat are visible. Each set has anchors: named places where a character stands (`at`) or the camera looks (`on`).

| set (`type`) | options | anchors |
| --- | --- | --- |
| `pharmacy` | `sign` (text), `signColor`, `wall`, `background` | `counter` (the middle of the counter), `counterLeft` (customer, faces right), `counterRight` (clerk, faces left), `behindCounter`, `front` (facing the counter), `counterTop` (a prop on the counter), `shelf`, `window` |
| `room` | `wall`, `sofa`, `background` | `center`, `sofa`, `left`, `right` (facing each other at 45°), `door`, `window`, `table` |
| `studio` | `color` (the backdrop) | `center`, `left`, `right`, `back` |
| `crowd` | `count` (127 = 1 + 6 rings), `heroIndex`, `ring` (colour of the marker), `seed` | `center`, `hero` (the one person who stands out: put a character there; it is scaled to the crowd) |

Everyday sets. All take `time`: `"day"` (default), `"dusk"` or `"night"` (exteriors change the sky and light; lit windows, lamps and street lights glow; interiors dim and turn their lamps on). Anchors marked *seat* are chairs, benches or car seats: a character placed there sits by itself (`action: "sit"`).

| set (`type`) | options | anchors |
| --- | --- | --- |
| `kitchen` | `wall`, `cabinets`, `doors` | `center`, `counter` (at the sink, back to the camera), `stove`, `fridge`, `table`, `seatLeft`/`seatRight` (*seat*, at the table), `front` |
| `bedroom` | `wall`, `blanket`, `rug` | `center`, `bed` (lying/sitting on it), `bedSide`, `wardrobe`, `window`, `front` |
| `bathroom` | `wall`, `vanity`, `towel` | `center`, `sink` (at the mirror), `toilet`, `shower`, `front` |
| `homeOffice` | `wall`, `desk` | `center`, `desk` (*seat*, at the computer, back to the camera), `bookcase`, `window`, `front` |
| `houseFront` | `solar` (panels on the roof, default true), `color`, `car` | `center` (the street, the house behind), `gate`, `sidewalk`, `street`, `roof` (on the panels), `pole` (the utility pole) |
| `office` | `wall`, `partition` | `center`, `deskLeft`/`deskRight` (*seat*, at the cubicles), `board` (whiteboard), `cooler`, `front` |
| `meeting` | `wall`, `table`, `screen` (a draw function for the TV, page code only) | `center`, `tv` (presenting, beside the screen), `seatLeft`/`seatRight`/`head` (*seat*), `front` |
| `bank` | `color` (counters), `sign`, `number` ("now serving") | `center`, `teller` (customer at the window), `behindTeller` (clerk), `atm`, `queue`, `front` |
| `clinic` | `wall`, `bed`, `sign` | `center`, `doctor` (*seat*, behind the desk), `patient` (*seat*), `bed` (lying on the exam bed), `bedSide`, `poster`, `front` |
| `classroom` | `wall` | `center`, `teacher` (at the board), `board`, `student` (*seat*, back to the camera), `students` (the class), `front` |
| `supermarket` | `price`, `oldPrice` (the big price tag), `total` (at the checkout), `sign` | `center`, `aisle`, `cart` (pushing the cart), `shelfLeft`/`shelfRight`, `checkout`, `front` |
| `shop` | `color` (counter), `sign`, `wall` | `center`, `counter` (customer), `behindCounter` (seller), `display`, `counterTop`, `front` |
| `cafe` | `wall`, `bar` | `center`, `table`, `seatLeft`/`seatRight` (*seat*, two at a table), `bar`, `barista`, `front` |
| `gasStation` | `car`, `value`, `liters` (the pump's display), `prices` (`[["GASOLINA", "6,29"], …]` on the panel) | `center`, `pump` (filling the car), `car`, `panel` (the price panel), `front` |
| `shopStreet` | `shops` (`[[name, colour, awning CSS colour], …]`, 4), `light` (`red`/`yellow`/`green`), `car` | `center`, `shop`, `busStop` (*seat*), `crosswalk`, `sidewalk`, `front` |
| `park` | — | `center`, `bench`/`bench2` (*seat*), `path`, `fountain`, `front` |
| `carInterior` | `seats`, `trim`, `speed` (km/h on the dashboard) | `center`, `driver`, `passenger` (*seat*; the camera sees them through the windscreen, the road slides behind) |
| `bus` | `wall`, `seats`, `poles` | `center`, `standing` (holding on), `seat`/`seatRight` (*seat*), `front` |
| `stage` | `stage`, `wall`, `lectern`, `screen` | `center`, `lectern`, `screen` (presenting next to the big screen), `audience`, `front` |
| `desk` | `bill`, `total` (the bill on the desk), `value` (calculator) | `center`, `bill`, `calculator`, `phone` (objects seen from above: use `"angle": "top"`, no characters) |

Signs, prices and names are options: change them to fit the story (a bank's name, a fuel price, a shop's name), never to a real brand.

A cast entry can nudge its place: `"x": 0.2, "z": -0.1` (metres), `"yaw": 30` (degrees), `"scale"`.

## Props

| `type` | options |
| --- | --- |
| `medBox` (default) | `label`, `accent` (CSS colour), `w`, `h`, `d` |
| `sign` | `text`, `w`, `h`, `bg`, `fg` (CSS colours), `border: false` |
| `table`, `sofa`, `frame`, `door`, `plant`, `clock`, `ladder`, `counter`, `shelf`, `window` | sizes and colours (see references/kit.md) |
| everyday props: `chair`, `stool`, `officeChair`, `desk`, `laptop`, `monitor`, `phone`, `mug`, `books`, `bookcase`, `lamp`, `pendant`, `bed`, `nightstand`, `wardrobe`, `fridge`, `stove`, `cabinets`, `toilet`, `mirror`, `towel`, `board`, `tv`, `waterCooler`, `atm`, `ticketDisplay`, `examBed`, `poster`, `schoolDesk`, `cart`, `priceTag`, `displayCase`, `cardMachine`, `bag`, `cafeTable`, `coffeeMachine`, `car`, `tree`, `bush`, `lampPost`, `trafficLight`, `bench`, `gasPump`, `calculator`, `paper`, `pen` | options in references/kit.md (`priceTag`: `text`, `old`; `poster`: `draw` = `"chart"`, `"body"`, `"map"`, `"menu"`, `"price"`; `board`: `kind` = `"white"`, `"chalk"`, `"cork"`; `lamp`/`pendant`/`lampPost`: `on`) |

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

**Actions**: `idle`, `talk`, `hold`, `point`, `wave`, `think`, `shock`, `cheer`, `jump`, `walk` (in place), `tug`, `fall` (`opts.dir`: 1 back, -1 front), `sit` (`opts.arms`: `lap`, `talk`, `type` (at a keyboard), `wheel` (driving); the default on a *seat* anchor). A change inside a beat: `keys: [{ "t": 1.2, "action": "shock", "expr": "shout" }]` (absolute time).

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
