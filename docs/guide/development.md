# Development

[← Guide](README.md) · [README](../../README.md)

## Development setup (Windows)

1. **Node.js 20 or newer:** https://nodejs.org (LTS).
2. **ffmpeg** (in PowerShell):
   ```powershell
   winget install --id Gyan.FFmpeg -e
   ```
   Close and reopen the terminal, then check with `ffmpeg -version`.
   If you'd rather not touch the PATH, put `ffmpeg.exe` and `ffprobe.exe` in the repository's `bin\` folder, or set `CHRIS_FFMPEG` and `CHRIS_FFPROBE` to the full path of each.
3. **The project:**
   ```powershell
   git clone https://github.com/christianoguedes/ChrisCut ChrisCut
   cd ChrisCut
   npm install
   npm link   # optional: makes the `chriscut` command available in any folder
   ```

Without `npm link`, use `npx chriscut ...` inside the repository folder.

## Development setup (Mac, Apple Silicon)

To run from source (development, or to try something before a version). If you only want to use the editor, install the `.dmg` above.

1. **Apple command line tools** (brings `git`, which Claude Code uses). In Terminal:
   ```sh
   xcode-select --install
   ```
2. **Homebrew**, if you don't have it: follow https://brew.sh.
3. **Dependencies:**
   ```sh
   brew install node ffmpeg-full
   ```
   (Instead of Homebrew's `ffmpeg-full` you can use the same ffmpeg the app ships: `npm run ffmpeg:mac` downloads it to `vendor/ffmpeg/`; then set `CHRIS_FFMPEG` and `CHRIS_FFPROBE` to the full path of each.)
   - `node`: Node.js 20 or newer. It is only used to install and build; the app itself runs on Electron's Node.
   - `ffmpeg-full`: **don't use Homebrew's plain `ffmpeg`**: it lacks `libass` (subtitles in the render) and `zimg` (the `zscale` filter, which converts iPhone HDR video to SDR). `ffmpeg-full` has everything, but Homebrew doesn't put it on the PATH; the editor finds it by itself in `/opt/homebrew/opt/ffmpeg-full/bin`.
   - To check: `/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg -hide_banner -filters | grep -E " (zscale|ass|chromakey|perspective) "` should list the four filters.
4. **The project:**
   ```sh
   git clone https://github.com/christianoguedes/ChrisCut ChrisCut
   cd ChrisCut
   npm ci
   npm run app        # builds and opens the app
   ```
   To update later: `git pull && npm ci && npm run app`.
5. **Optional: build the app on your machine.**
   ```sh
   npm run ffmpeg:mac   # downloads the ffmpeg that goes inside the app (vendor/ffmpeg)
   npm run deepfilter   # downloads DeepFilterNet ("Improve voice", offline; cuts of speech placed by the voice alone) into vendor/deep-filter
   npm run whisper      # builds whisper.cpp's whisper-cli with Metal (offline transcription) into vendor/whisper (needs cmake and Xcode's tools)
   npm run dist:mac     # builds release/ChrisCut-<version>-mac-arm64.dmg and release/mac-arm64/ChrisCut.app
   cp -R release/mac-arm64/ChrisCut.app /Applications/
   ```
   The app gets an ad-hoc signature (no Apple developer account). Built on your own machine, it opens normally.

## Building the app

```powershell
npm run app          # builds and opens the Electron app from source
npm run ffmpeg:win   # downloads ffmpeg to vendor\ffmpeg (used by the installer)
npm run deepfilter   # downloads DeepFilterNet's deep-filter ("Improve voice", offline; cuts of speech placed by the voice alone) to vendor\deep-filter (pinned release, SHA-256 checked)
npm run whisper      # downloads whisper.cpp's whisper-cli (offline transcription) to vendor\whisper (pinned release, SHA-256 checked); the model is downloaded in Settings
npm run dist:win     # builds release\ChrisCut-<version>-setup.exe
npm run ffmpeg:mac   # (on a Mac) downloads the static arm64 ffmpeg to vendor/ffmpeg (used by the app)
npm run dist:mac     # (on a Mac) builds release/ChrisCut-<version>-mac-arm64.dmg and .zip (ad-hoc signature, no notarization)
npm run ffmpeg:linux # (on Linux) downloads the static x64 ffmpeg to vendor/ffmpeg (used by the package)
npm run dist:linux   # (on Linux) builds release/ChrisCut-<version>-linux-x64.deb (Ubuntu)
```

`install.sh`, at the root of the repository, is what people run to install on the Mac and on Ubuntu (see [installing](install.md)): it finds the newest version from the releases page and downloads the Mac `.zip` or the Ubuntu `.deb` of that Release. To try it with a package built here: `CHRISCUT_INSTALL_FILE=release/ChrisCut-<version>-linux-x64.deb sh install.sh` (on the Mac, the `.zip`, with `--dir <folder> --no-open` to keep it out of Applications). `test/install-script.test.ts` runs it against a fake releases page. `install.ps1` is the same for Windows (`irm … | iex` in PowerShell; with a built installer: `$env:CHRISCUT_INSTALL_FILE = "release\ChrisCut-<version>-setup.exe"; .\install.ps1`).

Icons: `build/icon.png` is the app's and `build/file-icon.png` is the **document icon** of `.chris` files (square, 512 or 1024 px). The formats Windows and the Mac need (`build/file-icon.ico` and `build/file-icon.icns`) are generated from it on every build by `scripts/file-icons.cjs` (`beforePack` hook); to change the document icon, change only the PNG. The app's Windows icon, `build/icon.ico`, is made by the same script from `build/icon.png` and is committed (after changing the PNG, run `node scripts/file-icons.cjs`; `test/app-icon.test.ts` fails otherwise). Windows only reads PNG reliably in the 256 px image of an `.ico`, so the smaller sizes are 32-bit bitmaps; the installed app also has it as a real file (`resources\icon.ico`) for the window's icon. The extension association on Windows is in `build/installer.nsh`; on the Mac, in `mac.fileAssociations` and `mac.extendInfo` in `package.json`; on Linux, in `linux.fileAssociations`. The Linux package's icons (`build/icons/<size>x<size>.png`, 512 down to 16 px, not committed) are made by the same script: a desktop's icon theme has no folder for the 1024 px original.

The `.github/workflows/installers.yml` workflow does the same on GitHub Actions for each version. To test the build without a version, run it by hand (**Actions → Installers → Run workflow**): it builds the `.exe`, the `.dmg` with the `.zip`, and the `.deb` as run artifacts, without publishing a Release, and installs each the way people do: the `.exe` with `install.ps1`, the other two with `install.sh` (the `.deb` on the newest Ubuntu, where the app is opened with its sandbox on and updates itself through `pkexec` and apt).

A **draft** gives installers of the current `main` for testing without a new version: `git push origin origin/main:refs/heads/draft` (or **Actions → Draft → Run workflow**). It runs the tests and builds the installers, then replaces the previous draft with a GitHub *draft* release (visible only to people with write access; the app's update check never sees it). The files are named after the commit (`…-0.5.0-draft-1a2b3c4.exe`). Nothing changes in the repository: no commit, no tag, the version in `package.json` and the project format version stay as they are.

## Versions

- Each commit on `main` (and each pull request) only runs the tests.
- A version comes from a **`release_…` branch created from `main`** ([semantic versioning](https://semver.org/): X changes what's incompatible, Y brings features, Z only fixes):

  ```bash
  git fetch origin && git push origin origin/main:refs/heads/release_0.5.0   # or release_patch / release_minor / release_major
  ```

- The pipeline (`.github/workflows/release.yml`) does the rest, with no one creating tags by hand:
  1. checks that every commit on the branch is already on `main` and that the version is higher than `package.json`'s and has no tag yet;
  2. runs the tests and builds the `.exe` (Windows), the `.dmg` and the `.zip` (Apple Silicon Mac) and the `.deb` (Ubuntu) with the new version;
  3. only if everything passes: makes the "Version X.Y.Z" commit (`package.json` and `package-lock.json`), brings it to `main`, creates the `vX.Y.Z` tag, publishes the Release with the installers and the commit titles since the previous version, and deletes the branch.
- If something fails, nothing is published: fix it on `main` and push the branch again.

## Tests and builds

```bash
npx playwright install chromium   # once, for the preview tests
npm test          # tests: real renders, preview in headless Chrome compared with the render, editing through the interface
npm run typecheck
npm run build     # builds the CLI/server and the interface (dist/web)
npm run web:dev   # interface with hot reload (together with: npm run dev -- serve <project.chris>)
```

## Screenshots

The images in the README and in this guide come from `npm run screenshots` (`scripts/screenshots.ts`). It builds a demo project from generated media (an interview, b-roll, a logo, music, a HyperFrames lower third and a Remotion chart), opens the editor in English in headless Chrome and writes `docs/screenshots/*.png`. Nothing calls a real assistant; the Music tab searches the public catalog, so run it online. Run `npm run build` first (it serves `dist/web`), then check the images before committing. The Text mode pictures (`docs/screenshots/text-*.png`, one per screen of the journey and the editor) come from the end-to-end test instead: `TEXT_SHOTS=docs/screenshots xvfb-run -a npx vitest run test/text-journey-ui.test.ts` (fake whisper and fake assistant, no network).
