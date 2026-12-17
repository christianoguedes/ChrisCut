# Settings and About

[← Guide](README.md) · [README](../../README.md)

## Settings (⚙)

The ⚙ button at the top (or **File → Settings** in the app) keeps preferences for every project:

- **Language** (General): English (US), Portuguese (Brazil), Spanish or Simplified Chinese; **Automatic** follows the system language (English if it's none of them). It can also be chosen on the first-run setup's first screen. The assistant answers in the interface language, unless you write in another one.
- **AI assistants:** for each (Claude, ChatGPT, Gemini, OpenCode), whether it's installed (and where), download, update (a ⚠ marks a copy older than the version this ChrisCut was tested with) or remove, sign in or use an API key (keys never come back to the screen), and which one is the chat's default.
- **Automatic visual log** (AI assistants): on by default; the assistant describes, in the background, what is seen in the videos and images on the timeline (see [The AI assistant](ai-assistant.md)). Off, a visual log is only made when you ask.
- **Remotion animations:** install or remove Remotion, after declaring the license.
- **Transcription:** the ElevenLabs key list, in order (add, remove, reorder, test); the **local Whisper model** (download about 550 MB with progress, pause and resume, remove; with it, transcription works offline); and the **default engine** (ElevenLabs or Local). The same ElevenLabs keys pay for the assistant's narration (text to speech) and for the online "Improve voice".
- **Google Drive:** the OAuth client, the picker key, connect and disconnect (see [Google Drive](export-and-drive.md#google-drive)).
- **Memories:** the permanent one and the project's, to read, edit or clear. **Learn by itself**: after a conversation, the assistant takes one more short look for preferences worth saving (on by default; it is one extra request to the AI provider).
- **Default model** and **default effort** of the chat.
- **Library folder** (your reusable media, shared between projects; also changed from the Library tab).
- **Files dragged in** (General, in the app): *Use where they are* (default: nothing is copied, so a large file is ready at once; it must stay on that computer or drive) or *Copy into the project* (slower and takes the same disk space again, but the project folder holds everything). The **＋** button always uses files where they are.
- **Preview quality:** 480p, 720p or 1080p. The light preview copies are remade at the new size.
- **Animations in the preview:** *live while their video is prepared* (default) or *wait for the video* (slower computers: the animation shows once its video is ready). Either way, what is being prepared shows next to "Saved" (hover it for the list).
- **Background work on battery** (Performance, in the app): what the app does on its own (the footage index, the automatic visual log) waits while the computer runs on battery and goes on by itself when it is plugged in; *Keep working* lets it run on battery too. What you ask for always runs. While that background work runs or waits, a small mark next to "Saved" shows it (a spinner with the progress, or a pause sign): hover it to see what is running, how many files wait and why it is waiting (paused by you, on battery, or giving way to your own jobs), and click it to pause or go on. Proxies of a large import are made in a helpful order (files on the timeline first, then the shortest) and with about half the processor each, so the computer stays usable; a render or a transcription you start goes ahead of the proxies still waiting.
- **Project cache** (Performance): how much disk each kind of thing in the open project's `.chris-cache` folder takes (preview proxies, animation renders, waveforms, removed backgrounds, improved voice…), with a check box per kind and **Clean**. What is still needed is made again by itself (the proxies, for example). What cost credits or long work (**transcripts**, **text to speech**, the **ElevenLabs** improved voice, the **visual logs**, the **footage search index**, the **auto edit** restore point, and files the app does not know) has a ⚠, starts unchecked and is asked about before it goes. Something a running job is using is left alone. The conversations with the assistant are never touched.
- **Performance:** graphics card or processor; and the **local models**: the **Auto reframe** model (YOLOX-s, about 36 MB: download with progress, pause and resume, remove; without it, the auto reframe window offers the download), the **Face model** of "Who speaks" (MediaPipe, about 5 MB: the same buttons; finishing the first-run setup with the auto reframe model checked downloads it too) and the **Search in the footage** model (SigLIP 2, about 755 MB: the same buttons; without it, the search still finds what is said, and its first result list offers the download), with **Index automatically** (on by default: the app looks once, in the background, at the project's videos and photos; off, a file is only indexed when you open it to search in it).

They live in `%APPDATA%\ChrisCut\settings.json` (on the Mac, `~/Library/Application Support/ChrisCut/`); the key is in a separate file next to it (in the app, encrypted by Windows or the macOS Keychain), and the permanent memory in `memory.md` (named in the app's language: `memoria.md`…), in the same folder.

## About ChrisCut

The ⓘ button at the top (or **Help → About ChrisCut** on Windows, **ChrisCut → About ChrisCut** on the Mac, or the link at the bottom of Settings) shows the version, the author (Christiano Guedes), the [repository](https://github.com/christianoguedes/ChrisCut) and the **open source licenses** of everything that ships with the app: Electron/Chromium, ffmpeg (GPL builds), HyperFrames, GSAP, the Work Sans font and every production npm package, with search. The full license texts can be opened or downloaded (`THIRD-PARTY-NOTICES.txt`).

The list isn't written by hand: `scripts/licenses.mjs` (run by `npm run build`, or alone with `npm run licenses`) reads `package-lock.json` and `node_modules` and writes `dist/licenses.json` and `dist/THIRD-PARTY-NOTICES.txt`, which go into the installer. Run it after `npm run ffmpeg:win`/`ffmpeg:mac` to include the downloaded ffmpeg's version and license.

The **Terms of use and privacy** button there opens the app's own terms (`assets/terms/terms.txt`, in English): what goes to the AI assistant, the Google Drive data rules and the usual clauses. The installers show the same text before installing (`build/license.txt`, copied by `npm run terms`).
