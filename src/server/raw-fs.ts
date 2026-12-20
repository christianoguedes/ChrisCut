/**
 * The file system without Electron's view inside `.asar` archives.
 *
 * In the desktop app Node's `fs` opens `.asar` files as folders (the app's own
 * code is read that way), so `resources/app.asar` cannot be hashed, copied or
 * removed through it ("Invalid package", or a folder walked file by file). The
 * updater (app-update-pack.ts, app-update.ts) handles the installed app's files
 * as the plain files they are, through Electron's `original-fs`. Anywhere else
 * (tests, scripts, `chriscut serve`) this is Node's `fs`.
 *
 * Files the app reads from inside its own archive (the release notes it ships)
 * keep using Node's `fs`.
 */
import nodeFs from "node:fs";
import { createRequire } from "node:module";

export const rawFs: typeof nodeFs = process.versions.electron ? (createRequire(import.meta.url)("original-fs") as typeof nodeFs) : nodeFs;
export const rawFsp: typeof nodeFs.promises = rawFs.promises;
