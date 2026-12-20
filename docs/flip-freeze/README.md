# Flip and freeze frame: the screens behind the plan

Reference material for `docs/PLAN-FLIP-FREEZE.md`. Nothing here is part of the app or run by the tests.

Drawn screens of the two features (labels in Portuguese, the owner's language; the person is a drawing, not footage). Each picture is 1360 px wide; the standalone page of each one is in `prototype/` (no scripts, links between screens), made by `prototype/build.py` (`python3 build.py`).

| # | Picture | Page | What it shows |
|---|---|---|---|
| 1 | `f1-flip-buttons.png` | `prototype/f1-flip-buttons.html` | The inspector's Image tab › Motion: the new "Espelhar" row, two icon toggles (horizontal, vertical), both off. The clip is a selfie video, so the sign reads backwards |
| 2 | `f2-flip-on.png` | `prototype/f2-flip-on.html` | Horizontal flip on: the button is pressed, the picture is mirrored inside the same box (handles do not move), the caption is not mirrored. The tooltip carries the name and the shortcut; no fixed text is added |
| 3 | `z1-freeze-menu.png` | `prototype/z1-freeze-menu.html` | Freeze frame in the clip's context menu, right after Split, with its shortcut. The playhead is inside the clip |
| 4 | `z2-freeze-result.png` | `prototype/z2-freeze-result.html` | The result: the clip cut at the playhead, a 3 s still (an image clip, selected) at the cut, everything after it 3 s later on every track, the music (which spans the cut) untouched. The still is a file in the project's `quadros/` folder and shows in the library; it carries the video's look (the flip included) |
| 5 | `k1-shortcuts.png` | `prototype/k1-shortcuts.html` | The three new lines of the "?" panel (the dots only mark what is new in this drawing) |

The pictures show the intent, not exact pixels: the real inspector, menu and timeline components are the ones to use.
