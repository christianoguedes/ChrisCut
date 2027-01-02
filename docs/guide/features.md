# Full feature list

[← Guide](README.md) · [README](../../README.md)

| Feature | Status |
|---|---|
| Interface in English (US), Portuguese (Brazil), Spanish and Simplified Chinese | ✅ |
| Several videos and PNGs in layers (tracks) | ✅ |
| Position in time, range of the file (`in`/`out`) | ✅ |
| Position, scale, rotation, opacity, `contain`/`cover`/`fill`/`none` modes | ✅ |
| Chroma key per clip: green, blue and magenta presets, or any `#RRGGBB` | ✅ |
| SRT subtitles (import, position, style, text editable in the JSON) | ✅ |
| 9:16, 4:5, 1:1, 16:9 and custom sizes | ✅ |
| Blurred background (fills the frame with a blurred copy of the clip) | ✅ |
| **Remove background without a green screen** per video or photo clip (AI person mask on your computer, offline; preview and export; a photo can be saved as a full-size transparent PNG) | ✅ |
| **Auto reframe**: a horizontal video in a vertical edit follows the person you click on (AI person detection on your computer, offline; the result is ordinary keyframes; smoothness and tight/medium/wide framing changed instantly in the inspector; the camera jumps at each shot cut; the AI assistant can do it too: it picks the person, e.g. the one speaking, and checks the result). **Who speaks**: a conversation is cut at every change of speaker, each piece on the person speaking (from the transcript and a small face model that sees whose mouth moves; a cut or a smooth glide between people); pieces it is not sure of get a "?" and are checked by the AI assistant in the open conversation; the person of any piece can be changed in the same window | ✅ |
| **Multicam** for podcasts and interviews: a conversation recorded by two or more cameras (each a file; one of them or a separate recorder has the good sound) is lined up by its sound and cut by itself: the picture goes to the camera of whoever speaks, with a wide shot for people talking over each other and quick exchanges; the sound is one file, never cut by a picture cut; any shot can be switched to another camera afterwards; free and offline | ✅ |
| **Auto edit**: a green wand button on the timeline; the AI assistant builds the edit from everything on the timeline, following option chips (captions, narrator, animations, duration, timeline order, music, cut pauses, lower thirds, hook, voice, reframe…) and your own words; steps and a report in the chat, undo in one step | ✅ |
| Crop of the clip edges with feather | ✅ |
| Crop on the preview with handles (Canva style), keyframes per edge | ✅ |
| Crop of elements inside HyperFrames and Remotion animations (written in their code, keyframes per edge) | ✅ |
| Automatic proxies (cached): 720p by default (480p or 1080p in Settings), constant frame rate | ✅ |
| HDR (iPhone/Samsung) converted to SDR in the preview and the render | ✅ |
| Audio waveform on the timeline clips | ✅ |
| **Lower music under speech** (automatic ducking, on by default for catalog music): background music goes down under the speech and back up in the pauses, following the edit (transcript timings or a small voice detector), with "Lock as keyframes" and "Restore automatic" | ✅ |
| **Color** per clip (Effects tab): six looks (None, Vivid, Warm, Cool, Cinema, B&W), Exposure, Contrast, Saturation and Temperature, and a LUT file (`.cube`) with its strength; hold the eye to see the original, one click resets, one click gives the same color to every clip of the file; the four controls take keyframes, so the color can change as the clip plays. The preview and the export read the same table of colors; the AI assistant can set it and check with a screenshot | ✅ |
| **Level volume** per clip: a switch in the Audio tab plays the clip at the standard volume for speech whatever level it was recorded at (one gain measured from the file, nothing compressed; the mark shows the gain, one more click levels every clip of the file), in the preview and the export; the AI assistant can level all the voices at once | ✅ |
| **Standard volume** in the render: a final render brings the whole video to −14 LUFS, what YouTube, Instagram and TikTok play at, with one gain for the whole mix and a limiter only on peaks that would distort (on by default; the window shows what the finished sound measures; a very quiet mix goes up 12 dB at most, and the mark says it stopped short) | ✅ |
| **Improve voice** per clip: local and offline (DeepFilterNet, free) or online (ElevenLabs Voice Isolator, uses credits), in the preview and the export; the original file is never changed and "Restore original audio" goes back | ✅ |
| Settings (⚙) in sections (General, Performance, AI assistants, Memories, Transcription, Google Drive, Remotion) | ✅ |
| Performance: encode on the **graphics card (GPU)** (NVIDIA, Intel, AMD or Apple, detected with a real test) or the **processor (CPU)**, for render, draft, proxies, export and animations. If the card fails, the processor finishes the job, with a warning | ✅ |
| **Render** window (Ctrl+M): high quality or draft, the whole video or the marked range, folder and file name, **Maximum** (default) or **Balanced** performance (half the cores at low priority: the computer stays usable), **Standard volume** (on), progress, open the video, show in folder. **Advanced** (closed; the defaults follow the project): format (MP4 H.264, MP4 H.265, MOV ProRes, WebM VP9 or audio only M4A), resolution, fps, video and audio bitrate | ✅ |
| Windows app (`.exe` installer) and Apple Silicon Mac app (`.dmg`) with a start screen (new project = a named folder in the place you choose) and recent projects (format, when they changed, search, show in folder, remove from the list) | ✅ |
| Final render (H.264, H.265, ProRes, VP9 or audio only) and draft render (`--draft`, from the proxies) | ✅ |
| Local server: HTTP API + WebSocket + media with *range* support | ✅ |
| WebGL preview: layers, chroma key, scale, subtitles, frame-by-frame play/pause | ✅ |
| "Original when paused": shows the frame of the original (4K) file when the video is stopped | ✅ |
| Automatic refresh when an agent edits the project file (`.chris`) | ✅ |
| Editable timeline: drag in time and across tracks, trim, cut, duplicate, delete, snapping, zoom | ✅ |
| Tracks: create, delete, reorder, hide, mute, lock, rename | ✅ |
| Preview handles: move, resize and rotate the clip, with center guides | ✅ |
| Inspector: position, scale, rotation, opacity, fit, volume, chroma key (presets, RGB, eyedropper, tolerance, softness) | ✅ |
| Subtitles: edit the text by double-clicking the preview, drag the position, style, add/delete, import and export SRT | ✅ |
| Media library: import files from the computer or drag them from the file manager, used where they are without copying (a setting copies dragged files into `media/`; a browser always copies) | ✅ |
| Project cache in Settings: its size by kind and a Clean button (transcripts, text to speech and the ElevenLabs voice isolator are only cleaned when chosen) | ✅ |
| Undo/redo and autosave to the project file (`.chris`) | ✅ |
| Keyframes for position, scale, rotation and opacity, with easing (linear, smooth, ease in, ease out, hold) | ✅ |
| Premiere-style cross dissolve (at the cut, using the handles), fade in/out, duration adjustable by dragging | ✅ |
| Premiere-style keyboard shortcuts (J/K/L, I/O, Ctrl+K, Ctrl+D, Q/W, razor, ripple delete…) | ✅ |
| Chat with Claude Code inside the editor (acts on your computer, asks before deleting), with model and effort choice | ✅ |
| Other assistants in the chat: ChatGPT (Codex), Gemini and OpenCode, the official programs over ACP, downloaded on demand or detected if installed | ✅ |
| An assistant you run outside ChrisCut (a terminal, a code editor) edits the open project with the chat's tools, over MCP: off unless you turn it on, this computer only, with a key | ✅ |
| The assistant knows when a render is done and where its file is, and on request sends the finished video to your own Google Drive and gives you the link (it opens on your phone) | ✅ |
| Visual log: what is seen in each video and image, scene by scene, written by the assistant in use (in the background for the media on the timeline, or on request) and read by it to edit by what is on screen | ✅ |
| Search in the footage: find a moment by what it shows, by what is said (its words, or its meaning in any language), by the text written on screen or by its visual log, all in one list by relevance, from a field on the timeline (Ctrl+F: results with a picture, Enter jumps there) and in a media window per file (search, mark a part, add it to the timeline); the picture search runs on your computer with a model downloaded once (about 755 MB), the search by meaning with another (about 345 MB), the text on screen with a small one (about 31 MB); the assistant searches the same way, reads what is written on screen and sees it in the visual logs | ✅ |
| Guided first-run setup (assistants, keys, transcription, performance, folders), detecting what the computer already has | ✅ |
| Permanent memory and project memory, editable in Settings | ✅ |
| HyperFrames animations (created or downloaded by the assistant) as blocks on the timeline, with their sound, live in the preview without waiting for a render | ✅ |
| Remotion animations (installed separately): live preview, parameters as inspector fields, render, sound | ✅ |
| 3D (three.js), 2D and 3D physics (Matter.js, cannon-es) and data graphics (D3) bundled for HyperFrames animations, copied into the animation's folder: works offline, same result in the preview and in the render | ✅ |
| Agent Skills for every assistant: official HyperFrames and Remotion skills plus the ChrisCut skill of each engine; engines not installed are hidden | ✅ |
| Open an animation as a sequence (double-click, like nesting in Premiere): layers, keyframes, inspector and live preview, written back to the code | ✅ |
| Code editor for animations next to the preview (HTML, CSS, JS, TSX and JSON with colors, search, undo; type checking and completions for Remotion), saving with Ctrl+S and the preview following | ✅ |
| Variables in animations: type `$name` in a text of the sequence and each clip of that animation gets its own field (Texts / Variables in the inspector), live preview and per-clip render | ✅ |
| Resources: a folder of transitions, logos, intros/outros, music and sound effects shared between projects, with "Use" placing each type | ✅ |
| Background music from public catalogs (Kevin MacLeod, Openverse): search, listen first, download only the chosen one, automatic credit | ✅ |
| Sound effects from a free catalog (Openverse, mostly Freesound) in the **Sounds** tab: search, listen first, "Use" puts the effect at the cursor on an "Effects" track at 70% | ✅ |
| Sound effects and music **made to order** (ElevenLabs sound generation and Music, your key and credits): describe it, see the estimated cost on the button, listen, "Another", "Use"; the same request is never paid twice; the assistant can do it too, always asking first | ✅ |
| `snapshot` (image of a frame) and range render (`--from/--to`, or the I/O marks) | ✅ |
| Animated word-by-word subtitles in 7 styles, made with HyperFrames; the preview shows the real composition | ✅ |
| Transcription with ElevenLabs (a list of keys with automatic rotation) or offline with Whisper on the computer (whisper.cpp; the model downloaded once in Settings), and cuts suggested by the AI at five levels (Manual, Light, Standard, Tight, Summary to a length), always shown struck through for review and applied in one undo step | ✅ |
| Text mode, a full-screen workspace next to the Timeline mode (switch at the top bar or **T**), with the preview and the assistant in columns at the side and a compact timeline below: a short guided journey the first time (Automatic or Step by step: sources and their order, passages of a file, transcription, how much to cut, the review of the cuts, captions) and the editor afterwards | ✅ |
| Edit by text (Text mode's editor): the whole timeline as a document; select like any text, remove from the video, restore, cut to move, copy and paste words to edit the video live, pause pills, find and replace, the cut suggestions with their six kinds and colours, a Captions tab to fix the captions' text and line breaks without touching the cut; text and timeline always in step | ✅ |
| Captions in Text mode: everything, key words only (AI) or none; saved caption styles (with a default one, and the last look you used remembered), lines, words per line, animation, font, shadow colour; translated `.srt` files written next to the rendered video | ✅ |
| More actions in Text mode: any step on its own, "hide the jumps" (alternating zoom on the cuts) and highlights for shorts (the AI finds 15–60 s stretches, three at a time, each with a score and its reason; each can become a new project file next to this one) | ✅ |
| Export project: choose what to take, the whole files or only the parts used, as a folder or `.zip` | ✅ |
| Google Drive: export the project to a Drive folder and open a project (folder or `.zip`) from there, with OAuth sign-in | ✅ |
