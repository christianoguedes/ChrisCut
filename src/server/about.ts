/**
 * "Sobre o ChrisCut": name, version, author and repository, plus the list of
 * third-party software and its license texts, generated at build time by
 * scripts/licenses.mjs into dist/ (licenses.json and THIRD-PARTY-NOTICES.txt),
 * and the app's own terms of use and privacy policy (assets/terms/terms.txt, in
 * English; the installers show the same text, see scripts/terms.mjs).
 */
import type { Express } from "express";
import { t } from "../i18n/index.js";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APP_AUTHOR, APP_LICENSE, APP_NAME, APP_REPOSITORY, APP_VERSION } from "./version.js";
import type { AboutView } from "./types.js";

/** dist/ of the app (src/server and dist/server are both two levels below the root). */
export const DEFAULT_ABOUT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "dist");
const LICENSES = "licenses.json";
const NOTICES = "THIRD-PARTY-NOTICES.txt";

/** The terms of use and privacy policy the installers ask the person to accept (English, plain ASCII text). */
export const TERMS_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "assets", "terms", "terms.txt");

export function registerAboutRoutes(app: Express, dir: string = DEFAULT_ABOUT_DIR): void {
  app.get("/api/about", (_req, res) => {
    const view: AboutView = {
      name: APP_NAME,
      version: APP_VERSION,
      author: APP_AUTHOR,
      repository: APP_REPOSITORY,
      license: APP_LICENSE,
      licenses: existsSync(path.join(dir, LICENSES)),
      notices: existsSync(path.join(dir, NOTICES)),
      terms: existsSync(TERMS_FILE),
    };
    res.json(view);
  });
  app.get("/api/about/licenses", (_req, res) => {
    const file = path.join(dir, LICENSES);
    if (!existsSync(file)) {
      res.status(404).json({ error: 'the license list has not been generated: run "npm run build"' });
      return;
    }
    res.sendFile(file, { dotfiles: "allow" });
  });
  // ?download=1 saves the file instead of showing it.
  app.get("/api/about/notices", (req, res) => {
    const file = path.join(dir, NOTICES);
    if (!existsSync(file)) {
      res.status(404).type("text/plain").send(t("about.noLicenses"));
      return;
    }
    if (req.query.download) res.attachment(NOTICES);
    res.sendFile(file, { dotfiles: "allow", headers: { "Content-Type": "text/plain; charset=utf-8" } });
  });
  // ?download=1 saves the file instead of showing it.
  app.get("/api/about/terms", (req, res) => {
    if (!existsSync(TERMS_FILE)) {
      res.status(404).type("text/plain").send(t("about.noTerms"));
      return;
    }
    if (req.query.download) res.attachment("ChrisCut-terms.txt");
    res.sendFile(TERMS_FILE, { dotfiles: "allow", headers: { "Content-Type": "text/plain; charset=utf-8" } });
  });
}
