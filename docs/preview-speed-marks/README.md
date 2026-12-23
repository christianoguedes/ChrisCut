# Preview speed and range marks: the screens

Pictures for `docs/PLAN-PREVIEW-SPEED-MARKS.md`. They are taken from `mock.html`, a static page
that imitates the editor with its real colours and sizes. **The CSS between the "SPEC CSS" marks
of `mock.html` is the look to build**: copy those blocks into the files the plan names. The rest
of the page is scaffolding.

Open the mock in a browser with `?s=rest`, `?s=drag`, `?s=marked`, `?s=speed` or `?s=chat`.
It shows states only: nothing in it can be clicked or dragged.

| Picture | State | What to look at |
|---|---|---|
| `m0-ears-zoom.png` | the playhead at rest, close up | the red head sits in the ruler; the two ears hang just under the ruler, one on each side of the line. Grabbing the playhead in the ruler never touches them |
| `m1-ears-rest.png` | nothing marked | no range chip in the transport; the speed chip says `1×` |
| `m2-ear-drag.png` | the left ear being pulled to the left | the tint follows the pointer and ends at the playhead, which does not move; the ear in use is lit; the label shows where the edge is and how long the range is; the brackets are not drawn until release |
| `m3-marked-menu.png` | a range is marked, right click on it in the ruler | the rail and the two brackets in the ruler, the tint over the tracks, the range's length between brackets in the transport, the menu: play the range, export only it, clear |
| `s1-speed.png` | playing at 2×, the chip's menu open | the chip is lit and says `2×`, the badge on the picture says the same, the menu lists the six speeds with a check on the current one. (The Play button would show the pause icon: the mock does not draw that.) |
| `a1-assistant.png` | a range is marked and the assistant is open | the chip above the message box shows the range that will go with the next message; the sent message keeps a tag with the range it went with |

Colours: the marks are ice blue, `#a8cdf0` (`--mark`). The playhead stays red, `#ff4d4d`. The
speed chip uses the accent colour only while the speed is not 1×.

`rate-check.cjs` is the measurement behind the plan's table of playback rates (which speeds the
browser plays with sound, and where it refuses): `node docs/preview-speed-marks/rate-check.cjs`.
