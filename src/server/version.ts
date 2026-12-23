/** Version and credits of the app, from package.json (src/ and dist/ are both two levels below it). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

interface PackageInfo {
  version?: string;
  productName?: string;
  author?: string | { name?: string };
  license?: string;
}

function read(): PackageInfo {
  try {
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
    return JSON.parse(readFileSync(file, "utf8")) as PackageInfo;
  } catch {
    return {};
  }
}

const pkg = read();

export const APP_VERSION = pkg.version ?? "0.0.0";
export const APP_NAME = pkg.productName ?? "ChrisCut";
export const APP_AUTHOR = (typeof pkg.author === "string" ? pkg.author : pkg.author?.name) ?? "Christiano Guedes";
export const APP_REPOSITORY = "https://github.com/christianoguedes/ChrisCut";
/** ChrisCut's own license (SPDX id); its text is the LICENSE file of the repository. */
export const APP_LICENSE = pkg.license ?? "Apache-2.0";
