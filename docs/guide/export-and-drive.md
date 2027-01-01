# Export and Google Drive

[← Guide](README.md) · [README](../../README.md)

## Export project

**📦 Export project** at the top (or **File → Export project…** in the app) creates a folder (or a `.zip`), by default `<project name> - exported` next to the project folder, with a new project file (relative paths, opens on Windows and Mac) and everything the edit uses. The open project isn't changed.

- **What to take:** each group shows how many files and their size. Groups: videos, audio/music, images, animations (each one's whole folder), subtitles (an `.srt` made from the project's subtitles), project fonts, exported videos, transcripts and the project memory. A group used on the timeline that's left out keeps pointing at the original file on this computer (the screen warns you).
- **Export as .zip**: instead of the folder, a single `<name>.zip` at the destination.
- **More options:** by default videos and audio go **whole**. You can take **only the part used** of each (plus the dissolve handles and a margin), re-encoded in high quality; the clips then point at the parts, with an identical edit. You can also include library media that isn't on the timeline.

## Google Drive

The app talks directly to Google Drive (your Google account, no Drive app needed):

- **Connect:** in **⚙ Settings → Google Drive**, click **Connect with Google**. Google's sign-in page opens in the browser; after authorizing, go back to the app. **Disconnect** revokes the access at Google and deletes the token from this computer. The token stays on your computer (encrypted in the app).
- **Export to Drive:** on the **📦 Export project** screen, switch the **Destination** to **Google Drive**. By default it goes to the **ChrisCut** folder the app creates in your My Drive; **Choose…** browses its subfolders or opens **Another Google Drive folder…** (Google's own picker). The upload is resumable.
- **A finished video, by asking the assistant:** "send me the link of this render" uploads the finished file to the **ChrisCut** folder of your Drive and answers a link that opens wherever your Google account is signed in (a phone, for one). Nothing is shared with anyone else; sending the same render again gives the same link.
- **Open from Drive:** the **☁** button at the top, **File → Import project from Google Drive…** or **Open from Google Drive…** on the start screen. The list shows the projects the app uploaded. For another project, **Choose in Google Drive…** opens the picker: pick the project's **.zip** (easiest) or folder. The project is downloaded in full to `Documents/ChrisCut/Google Drive/<name>` and opens.

**Why the app only sees some files:** it uses Drive's narrowest permission (`drive.file`): it sees only what it created and what you pick in the picker. A folder uploaded by hand on the Drive website may look empty to the app even when picked: upload the project as a `.zip` and pick the `.zip`.

### Creating the OAuth client in Google Cloud (once)

1. At [console.cloud.google.com](https://console.cloud.google.com/), create a project (e.g. "ChrisCut").
2. **APIs & Services → Library**: enable the **Google Drive API** and the **Google Picker API**.
3. **OAuth consent screen** (Google Auth Platform → Branding/Audience): type **External**, app name, support email; under **Data access**, add the scopes `.../auth/drive.file`, `openid` and `.../auth/userinfo.email` (all non-sensitive). Under **Audience**, click **Publish app** (status **In production**). Unpublished, the app stays in "Testing": only registered test users (up to 100) can sign in and the sign-in expires every 7 days.
4. **Credentials → Create credentials → OAuth client ID → Desktop app**: keep the **client ID** and **client secret**. (Google doesn't treat desktop client secrets as confidential, but don't put it in the code.)
5. **Credentials → Create credentials → API key**: restrict the key to the **Google Picker API** (no website restriction: the picker runs on a local `http://127.0.0.1` page).
6. The **project number** is in **Project settings** (or on the dashboard): digits only.

Where to put them:

- **In the app:** ⚙ Settings → Google Drive → **OAuth client ID**, **Client secret**, **Google Picker key** and **Project number** → Save.
- **In the installers** (so everyone gets it configured): on GitHub, **Settings → Secrets and variables → Actions**, create the secrets `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_PICKER_API_KEY` and `GOOGLE_CLOUD_PROJECT_NUMBER`. The build writes `dist/google-oauth.json` with them (`scripts/google-oauth-config.mjs`); without the secrets the build works the same and the user fills them in Settings. The same environment variables also apply when running the server. What is filled in Settings takes priority.
