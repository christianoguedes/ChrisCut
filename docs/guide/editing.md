# Editing and shortcuts

[← Guide](README.md) · [README](../../README.md)

## Shortcuts

Shortcuts follow **Premiere Pro**. Press **?** (or the ⌨ button below the preview) to open or close the full list: one category at a time, with search (just start typing); on the Mac it shows ⌘ ⌥ ⇧. On keyboards without a **?** key (Brazilian ABNT2), AltGr+W also works. The main ones:

| Shortcut | Action |
|---|---|
| Space · J / K / L | Play/pause · backwards / stop / forwards (press again for 2× and 4×) |
| ← / → (Shift: 5 frames) · ↑ / ↓ | Previous/next frame · previous/next edit point |
| I / O · Ctrl + Shift + X | Mark in/out (the render can use only the marked range) · clear |
| V · C | Selection tool · razor (click the clip to cut there) |
| Ctrl + K (Ctrl + Shift + K) | Cut the selected clip at the cursor (all tracks) |
| Ctrl + D | 1 s dissolve at the in and out of the selected clip; with no selection, at the edit point nearest the cursor |
| Ctrl + A | Selects the whole timeline (every clip on unlocked tracks and the free subtitles): drag one to move them all, Delete removes them all, Esc leaves. Ctrl + click adds a clip to the selection or takes it out |
| Delete · Shift + Delete | Delete · delete closing the gap (ripple delete) |
| Q / W | Trim the start / end of the clip to the cursor, closing the gap |
| Alt + ← / → | Move the clip 1 frame (Alt + Shift: 5) |
| Alt + drag clip | Duplicate by dragging the copy |
| Ctrl + C / X / V · Ctrl + Shift + D | Copy / cut / paste at the cursor · duplicate |
| Alt + K · [ / ] | Keyframe on every animated property · previous/next keyframe |
| S | Snapping on/off (hold Alt while dragging to release it for that drag) |
| = / − · \\ · Ctrl + wheel · Shift + wheel | Timeline zoom · fit to project · zoom with the mouse · scroll sideways |
| Ctrl + Z / Ctrl + Shift + Z (Ctrl + Y) | Undo / redo |
| Ctrl + S · Ctrl + M (Ctrl + Shift + M) | Save now · Render window (quick draft, directly) |
| Ctrl + . | Go to the AI chat |
| Esc | Back to selection / deselect / cancel |

## Editing

- **Add media and animations:** the **＋** button in the library (on the left) opens a browser of your computer's files; the project points at a video, sound or image where it is, without copying. Pick an animation there too (a HyperFrames `.html` or a Remotion `.tsx`/`.jsx`): it is copied into the project's animations folder (`animations/`, named in the app's language) with every file it uses (images, fonts, CSS, imported modules, `public/` files). The **©** button shows the credits the licenses of the files in use ask for; hover any button for what it does. Dragging files from the file manager to the library copies them into the project's `media/` folder. Then drag the library item to the timeline (or use **＋**, which inserts at the cursor on a new track).
- **Timeline:** the top track is on top in the video. Drag the middle of a clip to move it (including to another track) and the edges to trim. Hover the track name to see its buttons (hide, mute, lock, up/down, delete).
- **Active track:** the track of the selected clip (or the last one whose name you clicked) is highlighted, with a blue strip on the left and a slightly lighter background: it's the layer you are working on.
- **Rename a track:** double-click its name; Enter (or clicking outside) saves, Esc cancels. Ctrl+Z undoes.
- **Zoom bar (as in Premiere):** below the timeline, the bar shows the visible range. Drag the middle to scroll; drag the end dots to zoom (the other end stays put); double-click the bar to fit the project. =, −, \\ and Ctrl+wheel move the same bar.
- **Side panels:** the **«** in the corner of the left panel (Media/Resources/Music) and the **»** on the inspector collapse the panel into a thin strip at the window edge; click the strip to open it again. The choice is remembered on this computer.
- **Preview:** click a clip to select it; drag to move, use the corners to scale and the round handle on top to rotate (Shift rotates in 15° steps). Near the center, the clip snaps to the guides. The frame and handles show even when the clip goes past the edge of the frame, and keep working there.
- **Format:** the format button on the top bar shows the current one; it opens the presets (vertical 9:16, Instagram feed 4:5, square 1:1, horizontal 16:9, each with its size) and **Custom**, where you type any width × height in pixels and press **Apply** (or Enter). With nothing selected, the inspector has the same choices. What you positioned by hand (clips, keyframes, subtitles) follows the new frame in proportion.
- **Crop:** select a clip and, in the inspector's **Crop** section, take a percentage off each edge (left, top, right, bottom); the rest of the picture stays in place. The edges are in two rows, **Top · Bottom** and **Left · Right**; **Feather** softens them (drag its text sideways), for a picture-in-picture or a split screen. One stopwatch keys the whole crop, so it can open or close over time: each keyframe holds all four edges.
- **Crop on the preview (Canva style):** double click a clip in the preview, or press **Crop on the preview** in the inspector. The whole picture shows faintly behind a frame with handles: drag an edge or a corner to crop, drag the picture to move it under the frame (it stops where its edge meets the frame). **Enter** or a click outside finishes, **Esc** puts everything back. With keyframes on, the change goes into a keyframe at the playhead.
- **Blurred background:** when a clip doesn't fill the frame (a horizontal video in a vertical edit, a photo), select it and, in the inspector, tick **Blurred background**: the empty space fills with the same picture, enlarged and blurred. **Blur** sets how much.
- **Remove background (no green screen):** select a video or photo clip and, in the inspector, tick **Remove background**: a small AI model on your computer finds the person in every frame (or in the photo) and makes everything around them transparent, so whatever is on the track below (a video, a photo, a color) shows through. Turn on **Blurred background** too for a portrait look. It is made once in the background (the clip plays as it is meanwhile; a percentage shows the progress) and then used by the preview and the export. For a photo, the download icon next to it (**Save PNG without background**) downloads the cut-out at the photo's own size and quality, with a transparent background. Free and offline; works best with one or a few people in front of the camera. Your file is never changed.
- **Chroma key:** select the clip and, in the inspector, click one of the swatches (green, blue, magenta), the colored swatch to pick any color (the `#RRGGBB` code can be typed), or use the **eyedropper** and click the background in the preview.
- **Subtitles:** double-click the subtitle in the preview to edit the text (Enter confirms, Shift+Enter breaks the line). Dragging a subtitle moves them all; in the inspector a subtitle can get its own position. Click "Subtitles" on the timeline for the style (font, size, colors, outline, background).
- **Inspector:** as in Premiere, the (blue) numbers change by **dragging sideways** (Shift: 10×); click to type, ↑/↓ to step. The clip's time on one line (Start, In, Duration); under **Motion**, Position (X and Y together), Scale, Rotation and Opacity; explanations are in each section's ⓘ.
- **Keyframes:** in the inspector, the ⏱ next to Position, Scale, Rotation, Opacity or Volume turns on animation for that property. From then on, changing the value (in the inspector or by dragging in the preview) records a keyframe at the cursor. ◆ adds/removes the keyframe at the cursor, ◀ ▶ jump between them, and "Until the next ◆" chooses the easing. Keyframes of the selected clip appear as yellow diamonds on the timeline.
- **Transitions:** drag **⧖ Dissolve** (on the timeline bar or in the inspector's Transitions section) onto a clip: the left half lights up for the **start**, the right half for the **end**; drop to apply (Esc cancels, Ctrl+Z undoes). Dropped **on the cut between two touching clips**, it becomes a cross dissolve; on a free end, the clip fades from/to transparent. Ctrl+D (or clicking ⧖ Dissolve) puts the dissolve at the in **and** out of the selected clip. The transition shows as a box over the cut; drag its edges to change the duration, click to select and Delete to remove.
- **Sound:** the waveform grows with the track height (button on the timeline bar or **Alt + wheel**: three heights). The line over the wave shows the volume; the **dots on the top corners** of the clip drag the sound's **fade in** and **fade out**, independent of the dissolve. The **speaker** on the right of the clip mutes it. In the inspector, **Audio** has the clip's volume (with ⏱ for volume keyframes), the fades and "No sound".
- **Lower music when someone speaks** (automatic ducking; on by default for music from the catalog): music placed from the **Music** tab or the resources goes down by itself (−12 dB) while someone speaks in the other clips, starting a moment before the speech and coming back up in the pauses (pauses under a second keep it down). It follows the edit: move, trim or add clips and the curve adjusts; the gain line on the music clip shows it. In the inspector's **Audio**, **Automatic ducking** turns it on or off for any clip and sets how much it lowers. **Lock as keyframes** turns the curve into volume keyframes to adjust by hand (it stops following the edit); **Restore automatic** goes back to the rule. Where people speak comes from the transcript when the video was transcribed, otherwise from a small voice detector that runs once per file in the background.
- **Improve voice:** in the inspector's **Audio**, **✨ Improve voice** takes background noise and room echo out of the speech. Choose **Local · offline** (DeepFilterNet on your computer: free, no internet; with **Light / Medium / Strong**) or **Online · ElevenLabs** (the Voice Isolator: the best result with hard noise; it uses your ElevenLabs credits by the minute, with the keys in ⚙ Settings → Transcription). The cleaned sound is made in the background (the original plays meanwhile) and then used by the preview and the export. Your file is never changed: **Restore original audio** goes back to it at any time.
- **Right-click** a clip or subtitle: Edit transcript, Unlink subtitle, Mute, Split, Duplicate, Delete.
- Everything is saved to the project file (`.chris`) automatically (the indicator next to undo/redo shows "Saved").
