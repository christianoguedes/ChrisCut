<p align="center">
  <img src="docs/hero.svg" alt="ChrisCut — the AI video editor. Assistants: Claude, Codex, Gemini, OpenCode. Animation engines: HyperFrames, Remotion, more to come." width="100%">
</p>

<h1 align="center">ChrisCut</h1>

<p align="center">
  <b>The most complete AI video editor: the best AI tools for video, in one place.</b><br>
  A real timeline for you, a real editing engine for your AI assistant, and the animation engine that fits each job.
</p>

<p align="center">
  <a href="#install">Download</a> ·
  <a href="#why-chriscut">Why ChrisCut</a> ·
  <a href="#features">Features</a> ·
  <a href="docs/guide/README.md">Guide</a> ·
  <a href="docs/PROJECT-FORMAT.md">Project format</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a>
</p>

<p align="center">
  <img alt="Windows" src="https://img.shields.io/badge/Windows-.exe-0078D6?logo=windows&logoColor=white">
  <img alt="macOS Apple Silicon" src="https://img.shields.io/badge/macOS-Apple%20Silicon-000000?logo=apple&logoColor=white">
  <img alt="Ubuntu" src="https://img.shields.io/badge/Ubuntu-26.04-E95420?logo=ubuntu&logoColor=white">
  <img alt="Assistants" src="https://img.shields.io/badge/assistants-Claude%20·%20Codex%20·%20Gemini%20·%20OpenCode-d97757">
  <img alt="Engines" src="https://img.shields.io/badge/engines-HyperFrames%20·%20Remotion%20·%20more%20soon-7c3aed">
  <img alt="Languages" src="https://img.shields.io/badge/UI-EN%20·%20PT%20·%20ES%20·%20中文-555">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-3da639"></a>
</p>

---

## Why ChrisCut

Most AI video tools are a single trick behind a single prompt box. ChrisCut is a **full non-linear editor** where AI is a first-class editor too:

- **🧠 Bring the assistant you like.** Claude Code, ChatGPT (Codex), Gemini or OpenCode, the official programs, running on your computer. Switch mid-conversation; the new one picks up where the other left off. They don't just answer: they **edit your timeline**, create animations, download assets, take screenshots to check their work and start renders. Every change shows up live and undoes with Ctrl+Z.
- **🎬 The best animation engine for each job.** **HyperFrames** (HTML + GSAP: titles, lower thirds, web pages turned into video, animated subtitles) and **Remotion** (React: data-driven graphics, charts, parameterized templates). The assistants know which one fits each request, and **your explicit choice always wins**. More engines will join the same pattern, so you always get the best tool available.
- **✂️ AI that does the boring part.** Transcribe online with ElevenLabs or offline on your computer with Whisper, and let the AI suggest the cuts (mistakes, repeated takes, hesitations, long pauses). **Text mode** walks you through it the first time (sources, how much to cut, captions) and is then a document of the whole edit: review the suggestions or delete words yourself, and the cuts land on the timeline live, with **word-by-word animated subtitles**. The AI never cuts without your review.
- **🖐 And a real editor for you.** Premiere-style shortcuts, keyframes, dissolves, chroma key, multi-track audio with waveforms, a sequence editor that opens an animation from the inside, a code editor with live preview, and a GPU render in full quality.
- **📄 One source of truth.** The whole edit is a plain JSON file, `<name>.chris`. You, the interface, the render and any AI agent read and write the same file. No lock-in, no hidden state.

![The editor: Claude added a HyperFrames lower third and a Remotion chart, the subtitles pop word by word, and every change sits on the timeline](docs/screenshots/editor.png)

<table>
<tr>
<td width="50%"><img src="docs/screenshots/sequence.png" alt="An animation opened as a sequence: its layers and keyframes on the timeline"></td>
<td width="50%"><img src="docs/screenshots/remotion.png" alt="A Remotion chart: its zod parameters become inspector fields"></td>
</tr>
<tr>
<td align="center"><sub><b>Sequences:</b> open an animation and edit it from the inside</sub></td>
<td align="center"><sub><b>Remotion:</b> the zod schema becomes inspector fields</sub></td>
</tr>
</table>

## Features

**AI**
- Chat with **Claude Code, Codex, Gemini or OpenCode** inside the editor, with model and effort choice. The editor's tools are served to all of them over MCP, with the same guard rails: they ask before deleting files or touching anything outside the project.
- Every message carries the context: the exact cursor time and frame, what is on screen at that instant, the selection, the marked range and the open sequence. "Here", "now" and "this clip" just work.
- **Agent Skills** for every vendor: the official HyperFrames and Remotion skills plus a ChrisCut skill per engine with this editor's particulars. An engine that isn't installed is invisible to the assistants.
- **Memories**: a permanent one (your style, colors, way of editing) and one per project, editable in Settings.
- Conversation history per project or across all projects, and **Continue with…** another assistant, with a summary of what was done.
- **Transcription and automatic cuts** (ElevenLabs or local Whisper + the AI): five levels from Manual to Summary (fit a target length), always reviewed struck through before one click applies them.
- **Edit by text**: Text mode, a full-screen workspace next to the timeline with the preview and the assistant at the side: a guided journey of five steps (sources, cuts, text, captions, review), then the whole edit as a document; delete, move, copy or restore words and the video follows live, fix the captions' text without touching the cut, key-word captions, saved caption styles, highlights for shorts and captions translated to another language.

**Animation**
- **HyperFrames** animations as blocks on the timeline, live in the preview without waiting for a render, with their own sound.
- **Remotion** animations (installed separately, under its own license) with parameters from the zod schema as fields in the inspector, live preview and render.
- **Sequences**: double-click an animation to edit it from the inside, like nesting in Premiere: layers, keyframes, inspector, preview handles, all written back to the code.
- **Variables**: type `$name` in a text and each clip of that animation gets its own value (two identical lower thirds, two names).
- **Code editor** next to the preview, with syntax colors, search, type checking and completions for Remotion, hot reload on save.
- Import animation scripts (`.html`, `.tsx`, `.jsx`), validated before anything runs.
- **Animation guide**: "Create animation" on the timeline starts a conversation with options to mark (what it is, length, style, colors, characters, motion, text). They go to the assistant as hints with your message; nothing is required, and it shows a short script before building.
- **Narration**: an optional ElevenLabs voice-over the assistant records after you approve the text (it drafts one when you give none), with the animation timed on each word.
- **3D scenes with characters**: a bundled "toy 3D" kit on three.js for short sketches told by a narration, planned as a beat sheet you approve first.

**Editing**
- Multi-track video, images, audio and subtitles; position, scale, rotation, opacity, flip (mirror), fit modes; 9:16, 4:5, 1:1, 16:9 or any size, with a **blurred background** to fill the frame.
- Keyframes with easing, Premiere-style cross dissolves, fades, audio keyframes and waveforms.
- **Speed and reverse**: slow motion and fast forward (0.1× to 10×, the sound keeps its pitch), and clips played backwards at any speed, frame-exact in the preview and the export.
- **Freeze frame** (Shift + F): a still of the frame under the cursor, made from the original file at full quality, held for 3 s at a cut.
- Crop of each clip's edges with a soft feather, Premiere style, animated with keyframes, or right on the preview with handles, Canva style; and of the elements inside HyperFrames and Remotion animations, written in their code.
- Chroma key (green, blue, magenta or any color, with eyedropper, tolerance and softness), and **remove the background without a green screen**: a small AI model on your computer cuts the person out, offline.
- **Auto reframe**: a horizontal video in a vertical edit follows the person you click on, as ordinary keyframes you can adjust (smoothness, tight/medium/wide framing, a camera jump exactly at each shot cut); a small AI model finds the people on your computer, offline.
- Animated subtitles, word by word, in 7 styles; subtitles linked to the clip they came from.
- **Resources** (transitions, logos, intros and outros, music) shared between projects, with one-click placement.
- **Background music** from public catalogs (Kevin MacLeod, Openverse): search, listen, download only what you pick, credits handled.
- **Sound effects** from a free catalog, and effects and music **made to order** from a description (ElevenLabs, your key), with the cost shown before you ask.
- Undo/redo and autosave.

**Speed and output**
- Fast preview from automatic 720p proxies (480p/1080p optional); the original 4K frame when paused.
- Phone HDR (HLG/PQ) converted to SDR with correct colors, in the preview and in the render.
- Render in H.264 or ProRes, full quality from the originals, encoded on the **graphics card** (NVIDIA, Intel, AMD or Apple) or the CPU; draft renders in seconds; render a marked range.
- **Export project** (whole or only the parts used, as a folder or `.zip`) and **Google Drive** export and open.
- Windows installer and Apple Silicon Mac app, with guided first-run setup, in **English, Portuguese (Brazil), Spanish and Simplified Chinese**.

➜ Everything in detail: [full feature list](docs/guide/features.md).

## Animation engines: the right tool for each job

| You want… | Best engine | Why |
|---|---|---|
| A video of an **HTML page**, a site, a landing page | **HyperFrames** | It *is* HTML: the page becomes the animation |
| Titles, lower thirds, logo reveals, kinetic type | **HyperFrames** | HTML + CSS + GSAP, fast to write and to tweak |
| Animated, word-by-word subtitles | **HyperFrames** | Built in: 7 styles, synced to the transcript |
| Charts, data-driven graphics, counters | **Remotion** | React components and props; the data is code |
| A reusable template filled with different values | **Remotion** | A zod schema turns into fields in the inspector |
| You already have a React/Remotion project | **Remotion** | Import it as it is |

The assistants follow this table, and they only offer engines you have installed. If you name an engine ("do it in Remotion"), they use it. HyperFrames ships with ChrisCut; **Remotion is never bundled**: you install it in **Settings › Remotion animations**, and declare its license (free for individuals, companies of up to 3 people and non-profits; other companies need a Company License). More engines will plug into the same pattern: each one comes with its official skills and a ChrisCut skill, so every assistant learns it at once.


## Install

**Mac (Apple Silicon):** open the Terminal and paste this line. It puts ChrisCut in Applications and opens it, with no security warning:

```sh
curl -fsSL https://raw.githubusercontent.com/christianoguedes/ChrisCut/main/install.sh | sh
```

Prefer a `.dmg`? Download `ChrisCut-<version>-mac-arm64.dmg` from [Releases](https://github.com/christianoguedes/ChrisCut/releases) and drag ChrisCut to Applications. That way macOS warns the first time: right-click the app → **Open**.

**Ubuntu (26.04 or newer):** open the Terminal and paste this line (it asks for your password):

```sh
wget -qO- https://raw.githubusercontent.com/christianoguedes/ChrisCut/main/install.sh | sh
```

Prefer the package? Download `ChrisCut-<version>-linux-x64.deb` from [Releases](https://github.com/christianoguedes/ChrisCut/releases) and install it with `sudo apt install ./ChrisCut-<version>-linux-x64.deb`. Ubuntu shows no warning for it.

**Windows:** open PowerShell (Start menu → type "PowerShell") and paste this line. It installs ChrisCut for your user and opens it, with no security warning:

```powershell
irm https://raw.githubusercontent.com/christianoguedes/ChrisCut/main/install.ps1 | iex
```

Prefer the installer? Download `ChrisCut-<version>-setup.exe` from [Releases](https://github.com/christianoguedes/ChrisCut/releases) and run it. That way Windows shows "Windows protected your PC" (the installer is not signed): **More info → Run anyway**.

ffmpeg and DeepFilterNet (offline voice cleaning) come inside the app; nothing else to install. On the first run, a guided setup downloads the AI assistant you choose and sets up transcription, the graphics card and your folders (and downloads the small auto-reframe model, about 36 MB). Details, Mac and Ubuntu tips, updating and removing: [installing ChrisCut](docs/guide/install.md).

## How it works

```
 you ── timeline, preview, inspector ──┐
                                       ▼
 AI assistant ── editor tools (MCP) ──▶  <name>.chris  ──▶  render (ffmpeg, GPU)
 (Claude · Codex · Gemini · OpenCode)   (plain JSON)   ──▶  live preview (WebGL)
                                       ▲
 animation engines ────────────────────┘
 (HyperFrames · Remotion · …)
```

- **The project file is the edit.** `<name>.chris` is plain JSON ([format manual](docs/PROJECT-FORMAT.md), [JSON Schema](schema/project.schema.json)). The interface, the render and the assistants all read and write it; a change from any of them shows up at once and undoes with Ctrl+Z.
- **Preview fast, render in full quality.** The preview plays 720p proxies (HDR turned into SDR with correct colors); the render uses the original files, encoded on the graphics card.
- **Animations are code you own.** Each one lives in its own folder inside the project (`animations/<name>/`, named in the app's language), as HTML (HyperFrames) or React (Remotion), editable by hand, by the sequence editor or by the assistant.
- **Format versions.** Each `.chris` says which format version it uses. A file made by a newer ChrisCut is not opened by an older one: the app asks you to update instead of losing what it doesn't know.

## Guide

[Editing and shortcuts](docs/guide/editing.md) · [The AI assistant](docs/guide/ai-assistant.md) · [Sequences](docs/guide/sequences.md) · [Animated subtitles](docs/guide/animated-subtitles.md) · [Transcription and automatic cuts](docs/guide/transcription.md) · [Resources and music](docs/guide/resources-and-music.md) · [Export and Google Drive](docs/guide/export-and-drive.md) · [Settings](docs/guide/settings.md) · [Command line](docs/guide/cli.md)

## Build from source

Requires Node.js 20+ and ffmpeg (Windows: `winget install --id Gyan.FFmpeg -e`; Mac: `brew install node ffmpeg-full`).

```bash
git clone https://github.com/christianoguedes/ChrisCut ChrisCut
cd ChrisCut
npm ci
npm run app        # builds and opens the desktop app
npm test           # real renders + preview in headless Chrome (Linux: xvfb-run -a npm test)
npm run dist:win   # Windows installer (npm run ffmpeg:win first); on a Mac: ffmpeg:mac + dist:mac
```

The installers bring DeepFilterNet and whisper.cpp; from source, get them once with `npm run deepfilter` and `npm run whisper` (into `vendor/`). Without DeepFilterNet, "Improve voice" has no offline engine and cuts of speech are placed by the loudness of the whole mix instead of the voice alone (music under the voice then hides its pauses).

Full setup per OS, installers, releases and tests: [development](docs/guide/development.md). Architecture and decisions: [ARCHITECTURE.md](docs/ARCHITECTURE.md). Plans: [AI assistants](docs/PLAN-AI.md), [Sequences](docs/PLAN-SEQUENCES.md), [Remotion](docs/PLAN-REMOTION.md).

## License

ChrisCut is open source under the [Apache License 2.0](LICENSE). The name and the logo are not part of what the license grants (its section 6).

The installers also carry other people's programs, each under its own license (ffmpeg, a GPL build that runs as a separate program; GSAP; the Claude Agent SDK; and the rest): the list and the full texts are in the app's **About ChrisCut**. Remotion is never bundled.
