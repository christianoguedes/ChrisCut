/**
 * install.sh, the terminal install for the Mac and Ubuntu (docs/guide/install.md):
 * run with `sh` against a fake releases page (the redirect of "latest", the
 * downloads) and with stand-ins for the system's tools, so nothing is installed
 * on this machine: `uname` says which system it is, `apt-get`/`sudo` note what
 * they were asked, `ditto`/`codesign`/`ps`/`open` play the Mac's. The real thing
 * (a real download, the app opened) runs in installers.yml, on a Mac and on Ubuntu.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { freshDir } from "./helpers.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(ROOT, "install.sh");
const LATEST = "1.2.3";

/** The system's `name` (a wrapper earlier on the PATH would look for the real one there), else the PATH's, or null. */
function which(name: string): string | null {
  for (const dir of ["/usr/bin", "/bin", ...(process.env.PATH ?? "").split(path.delimiter)]) {
    const file = path.join(dir, name);
    if (dir && existsSync(file)) return file;
  }
  return null;
}

/** What the script may find besides the stand-ins: the plain tools, and the downloader a test chooses. */
const PLAIN = ["sh", "sed", "grep", "head", "tr", "basename", "dirname", "mktemp", "cp", "mv", "rm", "mkdir", "chmod", "cat", "tar", "ls", "env"];

let dir = "";
let base = "";
let server: http.Server;
const requests: string[] = [];
const debBytes = Buffer.from("a .deb, as far as this test goes\n".repeat(200));
let zipBytes = Buffer.alloc(0);

/** A folder of links to the allowed tools plus the stand-ins, used as the whole PATH. */
function toolbox(name: string, system: "Linux" | "Darwin" | "FreeBSD", downloader: "curl" | "wget" | "none"): string {
  const bin = path.join(dir, `bin-${name}`);
  mkdirSync(bin, { recursive: true });
  for (const tool of [...PLAIN, ...(downloader === "none" ? [] : [downloader])]) {
    const real = which(tool);
    if (!real) throw new Error(`${tool} is not on this machine`);
    symlinkSync(real, path.join(bin, tool));
  }
  const fake = (tool: string, body: string) => {
    writeFileSync(path.join(bin, tool), `#!/bin/sh\n${body}\n`);
    chmodSync(path.join(bin, tool), 0o755);
  };
  fake("uname", `case "$1" in -m) echo ${system === "Darwin" ? "arm64" : "x86_64"} ;; *) echo ${system} ;; esac`);
  // Not root: the script must go through sudo.
  fake("id", `echo 1000`);
  fake("sudo", `echo "sudo $*" >> "$FAKE_LOG"\nexec "$@"`);
  // apt-get keeps a copy of the package it was given, as the test's proof of what was installed.
  fake("apt-get", `echo "apt-get $*" >> "$FAKE_LOG"\nfor a in "$@"; do last=$a; done\ncase "$last" in /*) cp "$last" "$FAKE_OUT/installed.deb" ;; esac\nexit \${FAKE_APT_EXIT:-0}`);
  // The Mac's: the "zip" here is a tar; codesign and ps answer what the test says.
  fake("ditto", `[ "$1" = -x ] && [ "$2" = -k ] || exit 2\ntar -xf "$3" -C "$4"`);
  fake("codesign", `exit \${FAKE_CODESIGN_EXIT:-0}`);
  fake("xattr", `exit 0`);
  fake("ps", `printf '%s\\n' "\${FAKE_PS:-}"`);
  fake("open", `echo "open $*" >> "$FAKE_LOG"`);
  return bin;
}

interface Run {
  code: number;
  out: string;
  err: string;
  log: string;
}

let runs = 0;
/** Runs install.sh; `FAKE_LOG` gets what sudo, apt-get and open were asked. */
function run(bin: string, args: string[], env: Record<string, string> = {}, script = SCRIPT): Promise<Run> {
  const n = ++runs;
  const log = path.join(dir, `log-${n}.txt`);
  const out = path.join(dir, `out-${n}`);
  mkdirSync(out, { recursive: true });
  const tmp = path.join(dir, `tmp-${n}`);
  mkdirSync(tmp, { recursive: true });
  const full = { PATH: bin, HOME: path.join(dir, "home"), TMPDIR: tmp, CHRISCUT_RELEASES: base, FAKE_LOG: log, FAKE_OUT: out, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", ...env };
  return new Promise((resolve) => {
    execFile(path.join(bin, "sh"), [script, ...args], { env: full, timeout: 60_000 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ code, out: stdout, err: stderr, log: existsSync(log) ? readFileSync(log, "utf8") : "" });
    });
  });
}

/** A stand-in ChrisCut.app in `dest`, with a mark to tell it from the one the script installs. */
function oldApp(dest: string): string {
  const app = path.join(dest, "ChrisCut.app");
  mkdirSync(path.join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(path.join(app, "Contents", "MacOS", "ChrisCut"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(path.join(app, "mark.txt"), "old");
  return app;
}

beforeAll(async () => {
  dir = await freshDir("install-script");
  mkdirSync(path.join(dir, "home"), { recursive: true });
  // The Mac package: ChrisCut.app with its executable, in an archive the stand-in ditto opens.
  const pkg = path.join(dir, "pkg");
  mkdirSync(path.join(pkg, "ChrisCut.app", "Contents", "MacOS"), { recursive: true });
  writeFileSync(path.join(pkg, "ChrisCut.app", "Contents", "MacOS", "ChrisCut"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(path.join(pkg, "ChrisCut.app", "mark.txt"), "new");
  execFileSync("tar", ["-cf", path.join(dir, "app.tar"), "-C", pkg, "ChrisCut.app"]);
  zipBytes = readFileSync(path.join(dir, "app.tar"));

  const files: Record<string, Buffer> = {
    [`/download/v${LATEST}/ChrisCut-${LATEST}-linux-x64.deb`]: debBytes,
    [`/download/v${LATEST}/ChrisCut-${LATEST}-mac-arm64.zip`]: zipBytes,
    "/download/v1.0.0/ChrisCut-1.0.0-linux-x64.deb": Buffer.from("the older one"),
  };
  server = http.createServer((req, res) => {
    const url = req.url ?? "";
    requests.push(`${req.method} ${url}`);
    if (url === "/latest") return void res.writeHead(302, { location: `${base}/tag/v${LATEST}` }).end();
    if (url === `/tag/v${LATEST}`) return void res.writeHead(200, { "content-type": "text/html" }).end("<html></html>");
    const file = files[url];
    if (!file) return void res.writeHead(404).end("Not Found");
    res.writeHead(200, { "content-length": file.length, "content-type": "application/octet-stream" }).end(req.method === "HEAD" ? undefined : file);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server?.close(r));
});

describe.skipIf(process.platform === "win32")("install.sh", () => {
  it("Ubuntu: finds the newest version, downloads its .deb and hands it to apt through sudo", async () => {
    const r = await run(toolbox("linux-curl", "Linux", "curl"), []);
    expect(r.err + r.out).toContain(`ChrisCut ${LATEST} is installed`);
    expect(r.code, r.err + r.out).toBe(0);
    expect(r.out).toContain("terms of use");
    const apt = r.log.split("\n").find((l) => l.startsWith("apt-get "))!;
    expect(apt).toMatch(/^apt-get install -y \/.+\/chriscut\.deb$/);
    expect(r.log).toContain(`sudo apt-get install -y`);
    expect(readFileSync(path.join(dir, `out-${runs}`, "installed.deb")).equals(debBytes)).toBe(true);
    // What it downloaded is gone when it ends.
    expect(existsSync(apt.split(" ").at(-1)!)).toBe(false);
    expect(readdirSync(path.join(dir, `tmp-${runs}`))).toEqual([]);
  });

  it.skipIf(!which("wget"))("Ubuntu without curl (as it comes): the same with wget", async () => {
    const before = requests.length;
    const r = await run(toolbox("linux-wget", "Linux", "wget"), []);
    expect(r.err + r.out).toContain(`ChrisCut ${LATEST} is installed`);
    expect(r.code, r.err + r.out).toBe(0);
    expect(readFileSync(path.join(dir, `out-${runs}`, "installed.deb")).equals(debBytes)).toBe(true);
    // The version came from the redirect alone: the page it points to is never fetched.
    expect(requests.slice(before).some((q) => q.endsWith("/latest"))).toBe(true);
    expect(requests.slice(before).some((q) => q.includes("/tag/"))).toBe(false);
  });

  it("--version installs that one; a version that is not there, or apt failing, is an error and says so", async () => {
    const bin = toolbox("linux-version", "Linux", "curl");
    const old = await run(bin, ["--version", "1.0.0"]);
    expect(old.code, old.err + old.out).toBe(0);
    expect(readFileSync(path.join(dir, `out-${runs}`, "installed.deb"), "utf8")).toBe("the older one");

    const missing = await run(bin, ["--version", "9.9.9"]);
    expect(missing.code, missing.err + missing.out).toBe(1);
    expect(missing.err).toContain("ChrisCut-9.9.9-linux-x64.deb");
    expect(missing.log).toBe("");

    const refused = await run(bin, [], { FAKE_APT_EXIT: "100" });
    expect(refused.code, refused.err + refused.out).toBe(1);
    expect(refused.err).toContain("apt could not install ChrisCut");
    expect(refused.out).not.toContain("is installed");

    for (const bad of ["latest", "1.2", "1.2.3/../x", "v1.2.3"]) {
      const r = await run(bin, ["--version", bad]);
      expect(r.code, `${bad}: ${r.err}`).toBe(1);
      expect(r.err, bad).toContain("is not a version");
    }
    expect((await run(bin, ["--what"])).err).toContain("unknown option --what");
  });

  it("a package already on disk is installed as it is, with nothing downloaded", async () => {
    const before = requests.length;
    const file = path.join(dir, "ChrisCut-4.5.6-linux-x64.deb");
    writeFileSync(file, "from the disk");
    const r = await run(toolbox("linux-file", "Linux", "none"), [], { CHRISCUT_INSTALL_FILE: file });
    expect(r.err + r.out).toContain("ChrisCut 4.5.6 is installed");
    expect(readFileSync(path.join(dir, `out-${runs}`, "installed.deb"), "utf8")).toBe("from the disk");
    expect(requests.length).toBe(before);
  });

  it("Mac: puts the app in the folder, over the one that was there, and opens it", async () => {
    const bin = toolbox("mac", "Darwin", "curl");
    const dest = path.join(dir, "Applications");
    const app = oldApp(dest);
    const r = await run(bin, ["--dir", dest]);
    expect(r.err + r.out).toContain(`ChrisCut ${LATEST} is installed in ${dest}`);
    expect(r.code, r.err + r.out).toBe(0);
    expect(readFileSync(path.join(app, "mark.txt"), "utf8")).toBe("new");
    expect(existsSync(path.join(app, "Contents", "MacOS", "ChrisCut"))).toBe(true);
    // Nothing else is left in the folder (the unpacked copy, the previous app).
    expect(readdirSync(dest)).toEqual(["ChrisCut.app"]);
    expect(r.log.trim()).toBe(`open ${app}`);
    expect(r.log).not.toContain("sudo");

    const quiet = await run(bin, ["--dir", dest, "--no-open"]);
    expect(quiet.code, quiet.err + quiet.out).toBe(0);
    expect(quiet.log).toBe("");
  });

  it("Mac: never replaces the app while it is open, nor with a download whose signature does not match", async () => {
    const bin = toolbox("mac-refuse", "Darwin", "curl");
    const dest = path.join(dir, "Applications-refuse");
    const app = oldApp(dest);
    const before = requests.length;
    const open = await run(bin, ["--dir", dest], { FAKE_PS: `${app}/Contents/MacOS/ChrisCut` });
    expect(open.code, open.err + open.out).toBe(1);
    expect(open.err).toContain("ChrisCut is open");
    // Refused before downloading anything.
    expect(requests.slice(before).some((q) => q.includes("/download/"))).toBe(false);

    const damaged = await run(bin, ["--dir", dest], { FAKE_CODESIGN_EXIT: "1" });
    expect(damaged.code, damaged.err + damaged.out).toBe(1);
    expect(damaged.err).toContain("damaged");
    expect(readFileSync(path.join(app, "mark.txt"), "utf8")).toBe("old");
    expect(readdirSync(dest)).toEqual(["ChrisCut.app"]);
    expect(damaged.log).toBe("");
  });

  it("--uninstall removes the app: the folder's on the Mac, the package on Ubuntu", async () => {
    const dest = path.join(dir, "Applications-remove");
    const app = oldApp(dest);
    const mac = await run(toolbox("mac-remove", "Darwin", "none"), ["--uninstall", "--dir", dest]);
    expect(mac.code, mac.err + mac.out).toBe(0);
    expect(existsSync(app)).toBe(false);
    expect(mac.out).toContain(`Removed ${app}`);

    const linux = await run(toolbox("linux-remove", "Linux", "none"), ["--uninstall"]);
    expect(linux.code, linux.err + linux.out).toBe(0);
    expect(linux.log.trim().split("\n")).toEqual(["sudo apt-get remove -y chriscut", "apt-get remove -y chriscut"]);
  });

  it("another system is told where the Windows installer is; a script cut short does nothing", async () => {
    const other = await run(toolbox("other", "FreeBSD", "curl"), []);
    expect(other.code, other.err + other.out).toBe(1);
    expect(other.err).toContain("macOS and Ubuntu");
    expect(other.log).toBe("");

    // A download cut anywhere before the last line: only definitions were read, or sh refuses the file.
    const bin = toolbox("cut", "Linux", "curl");
    const text = readFileSync(SCRIPT, "utf8");
    expect(text.trimEnd().endsWith('main "$@"')).toBe(true);
    // Plain ASCII: macOS's sh (bash 3.2) read the byte after "$VERSION…" as part of the variable's name.
    expect([...text].filter((c) => c.charCodeAt(0) > 127)).toEqual([]);
    for (const at of [0.3, 0.6, 0.9, text.lastIndexOf('main "$@"') / text.length]) {
      const cut = path.join(dir, `cut-${Math.round(at * 1000)}.sh`);
      writeFileSync(cut, text.slice(0, Math.floor(text.length * at)));
      const before = requests.length;
      const r = await run(bin, [], {}, cut);
      expect(r.log, `cut at ${at}`).toBe("");
      expect(requests.length, `cut at ${at}`).toBe(before);
      expect(r.out, `cut at ${at}`).toBe("");
    }
  });
});

// What can be checked of the Windows script without Windows; installers.yml runs it for real
// (Windows PowerShell 5.1, the built installer, the app opened).
describe("install.ps1", () => {
  const text = readFileSync(path.join(ROOT, "install.ps1"), "utf8");

  it("is plain ASCII with Unix or Windows line ends, and its work is one block run at the end", () => {
    // Windows PowerShell reads a script with no byte order mark in the system's code page.
    expect([...text].filter((c) => c.charCodeAt(0) > 127)).toEqual([]);
    // Everything after the parameters is inside `try { & { … } … } catch`: a download cut short does not parse.
    const body = text.slice(text.indexOf("$chrisCutInstallError = $null"));
    expect(body.startsWith("$chrisCutInstallError = $null\ntry {\n& {\n")).toBe(true);
    const opens = (t: string) => [...t].filter((c) => c === "{").length - [...t].filter((c) => c === "}").length;
    expect(opens(text)).toBe(0);
    for (const at of [0.3, 0.6, 0.9]) expect(opens(body.slice(0, Math.floor(body.length * at))), `cut at ${at}`).toBeGreaterThan(0);
    // Pasted in a window it never closes it: `exit` only when run as a file.
    expect(text.match(/\bexit\b/g)).toHaveLength(1);
    expect(text).toContain("if ($PSCommandPath) { exit 1 }");
  });

  it("downloads the installer the release publishes, from the address install.sh uses", () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { build: { win: { artifactName: string } } };
    expect(pkg.build.win.artifactName).toBe("ChrisCut-${version}-setup.${ext}");
    expect(text).toContain('$name = "ChrisCut-$Version-setup.exe"');
    expect(text).toContain('"$releases/download/v$Version/$name"');
    expect(text).toContain("'https://github.com/christianoguedes/ChrisCut'");
    const sh = readFileSync(SCRIPT, "utf8");
    expect(sh).toContain('REPO_URL="https://github.com/christianoguedes/ChrisCut"');
    expect(sh).toContain("install.ps1 | iex");
  });
});

