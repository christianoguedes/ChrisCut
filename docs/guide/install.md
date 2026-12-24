# Installing ChrisCut

[← Guide](README.md) · [README](../../README.md)

## Windows: the app

### From PowerShell (no security warning)

1. Open **PowerShell** (Start menu, type "PowerShell") and paste this line:
   ```powershell
   irm https://raw.githubusercontent.com/christianoguedes/ChrisCut/main/install.ps1 | iex
   ```
   It downloads the newest installer, installs ChrisCut for your user (no administrator needed, desktop and Start menu shortcuts, `.chris` files associated) and opens it. By installing you accept the [terms of use and privacy policy](../../assets/terms/terms.txt), the same text as **About ChrisCut**.
2. That is all. Windows only asks about an installer it does not know ("Windows protected your PC") when the file came through a browser, which marks it as downloaded from the internet; a download made by PowerShell carries no such mark. On a PC with **Smart App Control** turned on, Windows blocks every unsigned app, this way too: use another PC or turn it off (Windows Security → App & browser control).

The same line installs a newer version over the one that is there (close ChrisCut first). Options are set before the line, in the same window:

| | |
|---|---|
| `$env:CHRISCUT_VERSION = "1.2.3"` | that version instead of the newest |
| `$env:CHRISCUT_WIZARD = "1"` | show the installer's own windows (the terms, the options) |
| `$env:CHRISCUT_NO_OPEN = "1"` | do not open the app at the end |
| `$env:CHRISCUT_INSTALL_FILE = "C:\...\ChrisCut-1.2.3-setup.exe"` | an installer already downloaded (nothing is downloaded) |

To remove ChrisCut: **Settings → Apps → Installed apps**.

### From the installer

1. Open the repository's **Releases** tab on GitHub and download the latest `ChrisCut-<version>-setup.exe`.
2. Run it. Windows shows "Windows protected your PC" (the installer is not signed): click **More info** and then **Run anyway**.
3. The installer first shows the **terms of use and privacy policy** (in English): click **I Agree** to go on. They say, among other things, that ChrisCut is an AI video editor and sends project data, images included, to the AI assistant you choose. The same text is in **About ChrisCut**. Then comes an options page with **Associate .chris files with ChrisCut** (checked by default): projects then open in the editor with a double-click and get the project icon. The app installs for your user only (no administrator needed), creates desktop and Start menu shortcuts, and brings ffmpeg. No Node or anything else needed. While it copies the files, the progress page plays short animations of what the editor does, in your system's language. Uninstalling removes the association.

### Either way

1. On the start screen: **New project** (a name, where to save it and the format — 9:16 for Reels/TikTok/Shorts/Stories, 4:5 for the Instagram and Facebook feed, 1:1, 16:9 for YouTube, or a custom width × height: a folder with the project's name is created there and becomes its place, with `<name>.chris` inside) or **Open project…** (a `.chris` file, or a `project.json` from older projects). Recent projects are listed with their format and when they last changed; hover one to show it in its folder or take it off the list (the files stay).
2. The first time, the app opens the **first-run setup**: choose and download the chat's AI assistant (Claude, ChatGPT, Gemini or OpenCode), sign in with your account (or use an API key), and set up transcription, the graphics card (with the **Local models** box: the auto reframe model, about 36 MB, downloaded when the setup ends unless you untick it; and the footage search model, about 755 MB, downloaded only if you tick it) and the resources folder. It comes back from **Help → First-run setup…**, and everything is also in **⚙ Settings**.

Each new version (see [Versions](development.md#versions)) appears in Releases with the list of changes. The app tells when one is out and installs it by itself; by hand, paste the PowerShell line again or run the new installer. Projects and settings stay.

## Mac (Apple Silicon): the app

For Macs with an Apple chip (M1 or newer). Intel Macs are not supported.

### From the Terminal (no security warning)

1. Open **Terminal** (Spotlight: Cmd+Space, type "Terminal") and paste this line:
   ```sh
   curl -fsSL https://raw.githubusercontent.com/christianoguedes/ChrisCut/main/install.sh | sh
   ```
   It downloads the newest ChrisCut, puts it in **Applications** (in your own `~/Applications` when that folder cannot be written to) and opens it. By installing you accept the [terms of use and privacy policy](../../assets/terms/terms.txt), the same text as **About ChrisCut**.
2. That is all: the app opens with a double-click, like any other. macOS only refuses an app that is not notarized by Apple when the file came through a browser (it marks those as "quarantined"); a download made by `curl` carries no such mark.

The same line installs a newer version over the one that is there (quit ChrisCut first): projects and settings stay. Options go after `| sh -s --`:

| | |
|---|---|
| `--version 1.2.3` | that version instead of the newest |
| `--dir <folder>` | put `ChrisCut.app` in another folder |
| `--no-open` | do not open the app at the end |
| `--uninstall` | remove the app (projects and settings stay) |

### From the .dmg (macOS warns the first time)

1. Open the repository's **Releases** tab on GitHub and download the latest `ChrisCut-<version>-mac-arm64.dmg`.
2. Open the `.dmg`: it shows the **terms of use and privacy policy** (the same text as the Windows installer and **About ChrisCut**); click **Agree**, then drag **ChrisCut** to **Applications**.
3. **First time:** the app isn't notarized by Apple, so macOS won't open it with a double-click. Right-click the app (in Applications) → **Open** → **Open**. On macOS 15 (Sequoia) or newer, if there is no **Open** button: try opening it once, then go to **System Settings → Privacy & Security** and click **Open Anyway**. If macOS says the app "is damaged", run in Terminal:
   ```sh
   xattr -dr com.apple.quarantine /Applications/ChrisCut.app
   ```
   After that it opens normally.

### Either way

- The app brings ffmpeg (with subtitles, HDR→SDR and VP9 for animations). The AI assistants are not bundled: the first-run setup downloads the one you choose (or uses one already installed). No Homebrew, Node or anything else needed.
- The first time, the app opens the **first-run setup** (AI assistant, transcription, performance with the optional ~36 MB auto reframe model, folders); it comes back from **Help → First-run setup…**. `.chris` files open in the app with a double-click (the app registers for them when it is in Applications). An old `project.json`: right-click the file → **Open With** → ChrisCut.
- **Updating:** the app tells when a new version is out and installs it by itself. By hand: paste the Terminal line again, or download the new `.dmg` and drag the app to Applications (replace). Projects and settings stay.

## Ubuntu: the app

For Ubuntu 26.04 or newer on a 64-bit Intel or AMD computer. It is the only Linux ChrisCut is tested on; the package (a `.deb`) may work on other systems that use `apt`, and the installer says so when it runs there.

1. Open the **Terminal** (Ctrl+Alt+T) and paste this line:
   ```sh
   wget -qO- https://raw.githubusercontent.com/christianoguedes/ChrisCut/main/install.sh | sh
   ```
   It downloads the newest `ChrisCut-<version>-linux-x64.deb` and installs it with `apt`, which asks for your password and brings the few system libraries the app needs. By installing you accept the [terms of use and privacy policy](../../assets/terms/terms.txt), the same text as **About ChrisCut**.
2. Open **ChrisCut** from the applications menu (or run `chriscut`). `.chris` files open in it with a double-click.
3. The app brings ffmpeg, offline voice cleaning and offline transcription, like the Windows and Mac ones, and the first time it opens the same **first-run setup**.

- **Updating:** the app tells when a new version is out and downloads it; **Restart and update** installs it, and Ubuntu asks for your password in a window (it is `apt` installing the new package). By hand: paste the same line again. Projects and settings stay.
- **From the package:** the line above only downloads and installs the `.deb` of the Release. You can do it by hand: download `ChrisCut-<version>-linux-x64.deb` from the **Releases** tab and run `sudo apt install ./ChrisCut-<version>-linux-x64.deb` in its folder. Ubuntu shows no warning for it, and the app updates itself the same way.
- **Removing:** `wget -qO- https://raw.githubusercontent.com/christianoguedes/ChrisCut/main/install.sh | sh -s -- --uninstall` (or `sudo apt remove chriscut`).
- **Settings** live in `~/.config/ChrisCut/` (`settings.json`, `memory.md`). Shortcuts are the Windows ones (Ctrl).
- The app is installed in `/opt/ChrisCut`. Its package also installs an AppArmor profile (`/etc/apparmor.d/chriscut`), which lets the app keep its browser sandbox on under Ubuntu's rules.

<a id="what-changes-on-the-mac"></a>
**What changes on the Mac** (for the app and for the manual install):

- **Shortcuts:** where this README says Ctrl, use **⌘ Cmd** (Cmd+K cuts, Cmd+Z undoes, Cmd+. opens the chat…). Settings are in **ChrisCut → Settings…** (Cmd+,).
- **Claude Code** is downloaded by the first-run setup (or found, if already installed); signing in to a Claude account works the same. The commands it runs use your shell (usually `zsh`) and see what Homebrew installed even when the app is opened from Finder or the Dock.
- **HyperFrames:** on the first animation or animated subtitle it downloads the Chrome it renders with (about 150 MB, once).
- **Settings** live in `~/Library/Application Support/ChrisCut/` (`settings.json`, `memory.md`); the API key, if you use one, is encrypted with the macOS **Keychain**. The first time, macOS may ask whether the app can use the Keychain: click **Always Allow**.
- **USB drives and memory cards** appear under **Volumes** in the import dialog (the **＋** button in the Media tab).
- **Closing the window quits the app** (as on Windows), because the project's server lives with it.
- The preview uses the GPU (WebGL2), which Apple Silicon Macs handle well; the render encodes H.264 on the Mac's graphics hardware (VideoToolbox), unless you choose the processor in Settings → Performance.
