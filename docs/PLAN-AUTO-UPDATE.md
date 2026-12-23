# Plan: updating the app by itself

Status: built (see "Work order" at the end for what each step delivered).
Prototypes of the screens: the design canvas "ChrisCut — Atualização automática (protótipos)".

## 1. What the owner decided

- The app checks for a new version by itself and shows a quiet notice; nothing restarts without the person.
- **macOS: our own updater.** Electron's updater on the Mac goes through Squirrel.Mac, which only accepts a
  bundle signed with a Developer ID; ChrisCut is signed ad hoc (no Apple account).
- Release notes have two layers: a few **highlights** written by hand in the four languages, and the full list of
  commit titles (English only, as today).
- The update notice and the "What's new" screen **focus on the latest version**. Versions in between (the person
  skipped them) are one line ("Also includes 0.6.0"), never their own highlights.
- A setting **"Always download extra resources"**, **off by default**: when on, every optional model (local
  transcription, auto reframe, faces, footage search, search by meaning) is downloaded by itself, new or updated.
- Models are never downloaded without the person asking (unless that setting is on): after an update, the
  "What's new" screen offers the new ones with their size.

## 2. Decisions made here

### One updater for both systems

The macOS updater has to be ours anyway, so Windows uses the same one instead of `electron-updater`:
one routine, one manifest, one set of tests, and an update that only downloads what changed from the very first
update (electron-updater's differential download needs the previous installer's block map and a cached copy of
it). The NSIS installer and the `.dmg` stay as they are for a first install.

### Download only what changed: per file

A release publishes, for each system, a **pack** (`ChrisCut-<v>-<platform>.pack`) and its **index**
(`ChrisCut-<v>-<platform>.index.json.gz`):

- the pack is every file of the installed app, each compressed alone with Brotli, one after the other (identical
  files are stored once);
- the index lists every path with its size, SHA-256, mode (executable or not), symbolic link target, and where its
  compressed bytes are in the pack.

The app hashes its own files, compares them with the index and fetches only the files that differ with HTTP Range
requests on the pack (GitHub's release downloads accept them). A version that changes most of the app (a new
Electron) downloads the whole pack in one request. The pack is ours, not a zip: no zip64 limits, no symlink
quirks, and Brotli is smaller than deflate.

`app.asar` (the app's code and most of its packages) changes in every release, so it is always downloaded whole
(compressed). Splitting it into its inner files is the next saving (section 9).

### Trust

`update.json` comes over HTTPS from the repository's latest release. It holds the SHA-256 and size of each index;
the index holds the SHA-256 of every file. Every file written is checked before it is used, and the staged app is
checked whole (on the Mac also with `codesign --verify --deep --strict`) before it is offered.

### Staging and installing: two renames

While the person works, the updater makes a full copy of the installed app next to it (`.ChrisCut-update…`; on
APFS the copy is a clone and costs nothing), writes the changed files into it, removes the files the new version
no longer has (the Windows uninstaller, which is not part of the app, is kept), and checks it. Installing is
then a tiny helper script, started when the app quits: it waits for the app's process to end, renames the app
aside, renames the staged copy into its place, removes the old one, and opens the app again when asked to. If the
second rename fails, the old app is put back. The same path keeps working for shortcuts, the Dock and file
associations. On Windows the helper also updates the version shown in "Installed apps".

The helper scripts are written by the app into its update folder when needed (no file to unpack from
`app.asar`): `sh` on macOS, PowerShell on Windows. On Windows it is started through `cmd /c start`: a
detached PowerShell has no console and ends without running the script (`runDetached`).

### When the updater is off

- the browser and `chriscut serve` (no desktop app), development runs (`app.isPackaged` false, unless
  `CHRISCUT_UPDATE_FEED` points at a test feed);
- Linux, a copy that cannot hand a package to `apt` (see "Ubuntu: the update is the `.deb`" below): the notice is
  "manual" with the reason `package` ("run the install command again": `install.sh`);
- the app runs from the `.dmg`, from a translocated folder (macOS opened it in place from Downloads), or from a
  folder the person cannot write to: the notice offers the download page instead ("manual").

The first version with the updater (0.6.0) is installed by hand: 0.5.0 has no updater.


### Ubuntu: the update is the `.deb`

On Ubuntu the app is a `.deb` installed by `apt` in a folder of the system (`/opt/ChrisCut`), so it cannot swap its
own folder, and files changed behind `dpkg`'s back would leave the system saying the old version is installed. The
update is the release's whole package instead (`systemPackage` in `AppUpdater`):

- `update.json` carries it under `packages["linux-x64"]` (name, size, SHA-256; written by
  `scripts/update-pack.ts --package`, there is no pack for Linux);
- the app downloads it to `<settings folder>/update/<version>/` like any update (in the background, resumable with a
  Range request, held on battery and during a render, checked against the SHA-256) and becomes "ready";
- **Restart and update** quits the app and a helper (`HELPER_PKG_SH`) runs `pkexec apt-get install -y <the .deb>`:
  the system asks for the administrator password in its own window, apt installs the package as it would by hand
  (its dependencies, the AppArmor profile), and the app opens again, the new one or, when the window was closed or
  apt failed, the one that was there, which says so (`cancelled`, `package`) and keeps the update ready;
- it is **never installed by itself when the app quits**: that would be a password window nobody asked for, so
  "Install when the app quits" is not offered there (`AppUpdateView.systemPackage`);
- the app does this only when its program belongs to a package (`dpkg-query -S`) and `pkexec` is there
  (`ownedByPackage`; the `.deb` recommends `pkexec`); otherwise, and for a release with no package, the notice is
  "manual" with the reason `package`.

The whole package is downloaded each time (about 500 MB), not only what changed.

## 3. Release notes

`release-notes/next.json`, in the repository, holds the notes of the version being prepared:

```json
{
  "important": false,
  "highlights": [
    { "title": { "en": "…", "pt": "…", "es": "…", "zh": "…" }, "text": { "en": "…", "pt": "…", "es": "…", "zh": "…" } }
  ],
  "resources": ["meaningModel"]
}
```

- `highlights`: at most 6, most important first. The notice shows the first 3 titles; "What's new" shows all,
  with their text. No highlights = a version of fixes: no "What's new" screen, a quiet notice.
- `resources`: the models this version brings or changes (`Requirement` ids of kind `model` in
  `src/core/capabilities.ts`); "What's new" offers those not yet downloaded.
- `important`: a fix the person should not wait for (data loss, a broken export): the notice is stronger, still
  nothing restarts by itself.
- The four languages are required (`test/app-update-core.test.ts` checks every file in `release-notes/`).
- **Who writes them:** the agent that builds a feature the person will notice adds its highlight (and its
  model to `resources`) in the same change. Before a release the owner reviews the list (cut, reorder, edit).
- **The pipeline** (`release.yml`): renames `next.json` to `<version>.json` in the "Version" commit and leaves an
  empty `next.json`; puts the notes in `update.json`; writes the English highlights at the top of the GitHub
  Release's notes, before the commit list.
- The app ships the folder and reads its own version's notes (`<version>.json`, else `next.json`): "What's new"
  works offline.

## 4. What a release publishes

| Asset | Used by |
|---|---|
| `ChrisCut-<v>-setup.exe`, `ChrisCut-<v>-mac-arm64.dmg` | first installs (unchanged) |
| `ChrisCut-<v>-win32-x64.pack` + `.index.json.gz` | updates on Windows |
| `ChrisCut-<v>-darwin-arm64.pack` + `.index.json.gz` | updates on macOS |
| `update.json` | the check: version, date, notes, number of changes, recent versions, and per platform the pack's and the index's names, sizes and SHA-256 |

`scripts/update-pack.ts` makes the pack and the index from `release/win-unpacked` or `release/mac-arm64/ChrisCut.app`
(in `installers.yml`, after the installer); `scripts/update-manifest.ts` writes `update.json` in `release.yml`.
The app reads `https://github.com/christianoguedes/ChrisCut/releases/latest/download/update.json` (drafts and
prereleases are never "latest").

## 5. The routine

- Checks 15 s after the app opens, every 6 hours, and when the computer wakes up; also on demand
  (Settings, Help › Check for updates).
- A newer version: downloads in the background (setting), waiting while on battery (unless allowed) and while
  a render runs; resumes where it stopped, also after the app was closed.
- Ready: the notice. Installs when the app quits (setting) or at once with "Restart and update".
- After the update: "What's new" once, where the person lands first (start screen or editor), then never again
  for that version. A fresh install never shows it.

State on disk: `<settings folder>/update/` (`state.json`, the downloaded pieces, the helper's result). The staged
copy sits next to the app.

## 6. What the person sees

- **Editor:** a mark in the top bar, only while there is something (downloading with its %, ready, available to
  download, manual). A dot on it when the version has highlights or is important. A click opens the card: the
  version, the latest version's first 3 highlights (or "Fixes and improvements" with the number of changes),
  "Also includes 0.6.0" when versions were skipped, "Restart and update" and "On quit", a link to the full notes.
- **Start screen:** the same card between the buttons and "Recent" for a version with highlights; closed, or for a
  version of fixes, a chip next to the version at the foot ("0.6.1 ready · Restart").
- **After updating:** "What's new" (editor: a dialog; start screen: the card in the same place) with the latest
  version's highlights and, when "Notify about new resources" is on, the new models with their size and a button
  to download each. The models asked for are written in the updater's state until they are here: closing the app
  does not lose them (the next start goes on from where each stopped). One that failed shows a mark with the reason
  and "Try again"; the list stays until the card is closed, so the last one also says "Downloaded".
- **Settings › Updates:** the state with "Check now" and the main action; the switches, with tooltips:

| Setting | Default |
|---|---|
| Check by itself (`updateCheck`) | on |
| Download in the background (`updateDownload`) | on |
| Install when the app quits (`updateInstallOnQuit`) | on |
| Also download on battery (`updateOnBattery`) | off |
| Notify about new resources (`updateNotifyResources`) | on |
| Always download extra resources (`updateExtras`) | **off** |

- **Help menu:** "Check for updates…" (a native message when there is nothing new).

## 7. Code

- `src/core/app-update.ts` (pure, also in the browser): versions, the notes' and the manifest's schemas, the
  index's types, the notice kind, the highlights in the person's language, skipped versions, the view types.
- `src/server/app-update-pack.ts` (Node): the pack and index format, reading the local app, planning what to
  fetch, writing a staged copy, checking it. `scripts/update-pack.ts` uses the same format.
- `src/server/raw-fs.ts`: in the desktop app Node's `fs` opens `.asar` files as folders, so every file
  operation on the app's tree uses Electron's `original-fs` (`app.asar` is hashed, copied and removed as a plain
  file); the notes the app ships, inside its own archive, are read with Node's `fs`.
- `src/server/app-update.ts` (Node): `AppUpdater` — schedule, check, download with holds and resume, staging,
  install helpers, the state after a restart, "What's new", the extra resources. Its HTTP routes
  (`/api/app-update…`) and the `app-update` server event.
- `src/electron/main.ts`: makes the updater (install folder, writable, translocated), the IPC for the start
  screen, the menu item, the install at quit.
- Interface: `web/src/ui/app-update.ts` (mark, card, "What's new"), Settings › Updates, `electron/start.html`.
- Texts: `src/i18n/messages/appUpdate.ts`.

## 8. Tests

- `test/app-update-core.test.ts`: versions, notes (every file of `release-notes/`), notice, skipped versions.
- `test/app-update.test.ts`: a fake GitHub (feed, index, pack with Range) and fake installed apps: only the
  changed files are fetched, resume after a cut connection, a server without Range, a bad hash, nothing newer,
  a platform without a pack, holds, the staged copy equals the new app, extras.
- `test/app-update-apply.test.ts`: the helper really swaps the folders after the process ends, puts the old app
  back on failure, and the next start reads the result. Runs on Linux in `npm test`, and on the Windows and macOS
  runners of `installers.yml` (PowerShell and `sh` for real).
- `test/app-update-ui.test.ts` (Playwright): the mark and its card, "What's new" once, Settings › Updates, the
  start screen's card and chip (with a fake desktop bridge).
- `test/app-update-desktop.test.ts`: the real Electron app (`CHRISCUT_UPDATE_FEED`, `CHRISCUT_UPDATE_ROOT`: a fake
  release and a stand-in app with a real `app.asar`): the start screen shows the version once it is staged, Help
  has the menu item, "Restart and update" quits and the folders are swapped. With `CHRISCUT_PACKAGED_APP` it runs
  the packaged app (`installers.yml`, both systems).

## 9. Open points

- **Split `app.asar`:** treat its inner files as entries of the pack (the asar header as one more), so a
  release that changes a few scripts downloads a few MB instead of the whole compressed `app.asar`.
- **Signing:** a Developer ID would let macOS stop asking on the first open; the updater does not need it.
- **Intel Macs:** there is no Intel build; the notice offers the download page.

## Work order

1. Plan (this file) and prototypes. Done.
2. Release notes: format, the first `next.json`, the pipeline's stamping. Done.
3. Pack and index: format, `scripts/update-pack.ts`, `installers.yml`, `update.json` in `release.yml`. Done.
4. `AppUpdater`: check, download, staging, helpers, restart state, extras; its tests. Done.
5. Electron: install folder, IPC, menu, install at quit. Done.
6. Interface: mark and card, "What's new", Settings › Updates, start screen. Done.
7. Terms, notes for agents, architecture. Done.
