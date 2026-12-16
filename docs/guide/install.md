# Installing ChrisCut

[← Guide](README.md) · [README](../../README.md)

## Windows: the app

1. Open the repository's **Releases** tab on GitHub and download the latest `ChrisCut-<version>-setup.exe` (while the repository is private, you need to be signed in to GitHub).
2. Run it. Windows may show "Windows protected your PC" (the installer isn't signed yet): click **More info** and then **Run anyway**.
3. The installer first shows the **terms of use and privacy policy** (in English): click **I Agree** to go on. They say, among other things, that ChrisCut is an AI video editor and sends project data, images included, to the AI assistant you choose. The same text is in **About ChrisCut**. Then comes an options page with **Associate .chris files with ChrisCut** (checked by default): projects then open in the editor with a double-click and get the project icon. The app installs for your user only (no administrator needed), creates desktop and Start menu shortcuts, and brings ffmpeg. No Node or anything else needed. While it copies the files, the progress page plays short animations of what the editor does, in your system's language. Uninstalling removes the association.
4. On the start screen: **New project** (a name, where to save it and the format — 9:16 for Reels/TikTok/Shorts/Stories, 4:5 for the Instagram and Facebook feed, 1:1, 16:9 for YouTube, or a custom width × height: a folder with the project's name is created there and becomes its place, with `<name>.chris` inside) or **Open project…** (a `.chris` file, or a `project.json` from older projects). Recent projects are listed with their format and when they last changed; hover one to show it in its folder or take it off the list (the files stay).
5. The first time, the app opens the **first-run setup**: choose and download the chat's AI assistant (Claude, ChatGPT, Gemini or OpenCode), sign in with your account (or use an API key), and set up transcription, the graphics card (with the **Local models** box: the auto reframe model, about 36 MB, downloaded when the setup ends unless you untick it; and the footage search model, about 755 MB, downloaded only if you tick it) and the resources folder. It comes back from **Help → First-run setup…**, and everything is also in **⚙ Settings**.

Each new version (see [Versions](development.md#versions)) appears in Releases with the list of changes. To update, download and run the new installer: projects and settings stay.

## Mac (Apple Silicon): the app

For Macs with an Apple chip (M1 or newer). Intel Macs are not supported.

1. Open the repository's **Releases** tab on GitHub and download the latest `ChrisCut-<version>-mac-arm64.dmg`.
2. Open the `.dmg`: it shows the **terms of use and privacy policy** (the same text as the Windows installer and **About ChrisCut**); click **Agree**, then drag **ChrisCut** to **Applications**.
3. **First time:** the app isn't notarized by Apple, so macOS won't open it with a double-click. Right-click the app (in Applications) → **Open** → **Open**. On macOS 15 (Sequoia) or newer, if there is no **Open** button: try opening it once, then go to **System Settings → Privacy & Security** and click **Open Anyway**. If macOS says the app "is damaged", run in Terminal:
   ```sh
   xattr -dr com.apple.quarantine /Applications/ChrisCut.app
   ```
   After that it opens normally.
4. The app brings ffmpeg (with subtitles, HDR→SDR and VP9 for animations). The AI assistants are not bundled: the first-run setup downloads the one you choose (or uses one already installed). No Homebrew, Node or anything else needed.
5. The first time, the app opens the **first-run setup** (AI assistant, transcription, performance with the optional ~36 MB auto reframe model, folders); it comes back from **Help → First-run setup…**. `.chris` files open in the app with a double-click (the app registers for them when copied to Applications). An old `project.json`: right-click the file → **Open With** → ChrisCut.

To update, download the new `.dmg` and drag the app to Applications again (replace): projects and settings stay.

<a id="what-changes-on-the-mac"></a>
**What changes on the Mac** (for the app and for the manual install):

- **Shortcuts:** where this README says Ctrl, use **⌘ Cmd** (Cmd+K cuts, Cmd+Z undoes, Cmd+. opens the chat…). Settings are in **ChrisCut → Settings…** (Cmd+,).
- **Claude Code** is downloaded by the first-run setup (or found, if already installed); signing in to a Claude account works the same. The commands it runs use your shell (usually `zsh`) and see what Homebrew installed even when the app is opened from Finder or the Dock.
- **HyperFrames:** on the first animation or animated subtitle it downloads the Chrome it renders with (about 150 MB, once).
- **Settings** live in `~/Library/Application Support/ChrisCut/` (`settings.json`, `memory.md`); the API key, if you use one, is encrypted with the macOS **Keychain**. The first time, macOS may ask whether the app can use the Keychain: click **Always Allow**.
- **USB drives and memory cards** appear under **Volumes** in the import dialog (the **＋** button in the Media tab).
- **Closing the window quits the app** (as on Windows), because the project's server lives with it.
- The preview uses the GPU (WebGL2), which Apple Silicon Macs handle well; the render encodes H.264 on the Mac's graphics hardware (VideoToolbox), unless you choose the processor in Settings → Performance.
