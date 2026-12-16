// The app's terms of use and privacy policy live in assets/terms/terms.txt (in
// English; the app shows them in "About"). The installers show the same text
// before installing: electron-builder reads build/license.txt for the Windows
// installer's license page (nsis) and for the Mac .dmg's agreement
// (build.dmg.license). This script copies the text there; the copy is committed
// (test/about.test.ts fails when it differs), because CI runs electron-builder
// directly.
//
// The text is plain ASCII: the Windows installer reads a file without a BOM in
// the system's code page.
//
// Usage: node scripts/terms.mjs [--check]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const TERMS_SOURCE = path.join(root, "assets", "terms", "terms.txt");
export const TERMS_INSTALLER = path.join(root, "build", "license.txt");

/** The text with LF line ends. */
export function readTerms(file) {
  return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

/** True when the installers' copy is the app's text. */
export function termsInSync() {
  return existsSync(TERMS_INSTALLER) && readTerms(TERMS_SOURCE) === readTerms(TERMS_INSTALLER);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--check")) {
    if (!termsInSync()) {
      console.error('build/license.txt is out of date. Run "npm run terms".');
      process.exit(1);
    }
  } else if (!termsInSync()) {
    mkdirSync(path.dirname(TERMS_INSTALLER), { recursive: true });
    writeFileSync(TERMS_INSTALLER, readTerms(TERMS_SOURCE));
    console.log("assets/terms/terms.txt -> build/license.txt");
  }
}
