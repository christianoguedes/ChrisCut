# Settings and About

[← Guide](README.md) · [README](../../README.md)

## Settings (⚙)

The ⚙ button at the top (or **File → Settings** in the app) keeps preferences for every project:

- **Language** (General): English (US), Portuguese (Brazil), Spanish or Simplified Chinese; **Automatic** follows the system language (English if it's none of them). It can also be chosen on the first-run setup's first screen. The assistant answers in the interface language, unless you write in another one.
- **AI assistants:** for each (Claude, ChatGPT, Gemini, OpenCode), whether it's installed (and where), download, update (a ⚠ marks a copy older than the version this ChrisCut was tested with) or remove, sign in or use an API key (keys never come back to the screen), and which one is the chat's default.
- **Automatic visual log** (AI assistants): on by default; the assistant describes, in the background, what is seen in the videos and images on the timeline (see [The AI assistant](ai-assistant.md)). Off, a visual log is only made when you ask.
- **Remotion animations:** install or remove Remotion, after declaring the license.
- **Transcription:** the ElevenLabs key list, in order (add, remove, reorder, test); the **local Whisper model** (download about 550 MB with progress, pause and resume, remove; with it, transcription works offline); and the **default engine** (ElevenLabs or Local).
- **Google Drive:** the OAuth client, the picker key, connect and disconnect (see [Google Drive](export-and-drive.md#google-drive)).
- **Memories:** the permanent one and the project's, to read, edit or clear.
- **Default model** and **default effort** of the chat.
- **Resources folder** (transitions, logos, intros/outros, music).
- **Preview quality:** 480p, 720p or 1080p. The light preview copies are remade at the new size.
- **Animations in the preview:** *live while their video is prepared* (default) or *wait for the video* (slower computers: the animation shows once its video is ready). Either way, what is being prepared shows next to "Saved" (hover it for the list).
- **Performance:** graphics card or processor; and the **local models**: the **Auto reframe** model (YOLOX-s, about 36 MB: download with progress, pause and resume, remove; without it, the auto reframe window offers the download).

They live in `%APPDATA%\ChrisCut\settings.json` (on the Mac, `~/Library/Application Support/ChrisCut/`); the key is in a separate file next to it (in the app, encrypted by Windows or the macOS Keychain), and the permanent memory in `memory.md` (named in the app's language: `memoria.md`…), in the same folder.

## About ChrisCut

The ⓘ button at the top (or **Help → About ChrisCut** on Windows, **ChrisCut → About ChrisCut** on the Mac, or the link at the bottom of Settings) shows the version, the author (Christiano Guedes), the [repository](https://github.com/christianoguedes/ChrisCut) and the **open source licenses** of everything that ships with the app: Electron/Chromium, ffmpeg (GPL builds), HyperFrames, GSAP, the Work Sans font and every production npm package, with search. The full license texts can be opened or downloaded (`THIRD-PARTY-NOTICES.txt`).

The list isn't written by hand: `scripts/licenses.mjs` (run by `npm run build`, or alone with `npm run licenses`) reads `package-lock.json` and `node_modules` and writes `dist/licenses.json` and `dist/THIRD-PARTY-NOTICES.txt`, which go into the installer. Run it after `npm run ffmpeg:win`/`ffmpeg:mac` to include the downloaded ffmpeg's version and license.

The **Terms of use and privacy** button there opens the app's own terms (`assets/terms/terms.txt`, in English): what goes to the AI assistant, the Google Drive data rules and the usual clauses. The installers show the same text before installing (`build/license.txt`, copied by `npm run terms`).
