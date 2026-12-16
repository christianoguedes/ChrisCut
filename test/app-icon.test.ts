/**
 * The app's Windows icon (build/icon.ico, made by scripts/file-icons.cjs from build/icon.png).
 * Windows only reads PNG reliably in the 256 px image: the smaller ones must be plain bitmaps,
 * or the taskbar and the shortcuts show the blank document icon.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { appIcon } = require("../scripts/file-icons.cjs") as { appIcon: () => Buffer };
const ICO = path.join(import.meta.dirname, "..", "build", "icon.ico");

describe("Windows app icon", () => {
  it("the committed build/icon.ico is the one made from build/icon.png", () => {
    expect(readFileSync(ICO).equals(appIcon())).toBe(true);
  });

  it("has every size Windows asks for: PNG at 256 px, 32-bit bitmaps below", () => {
    const ico = readFileSync(ICO);
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1]);
    const sizes: number[] = [];
    for (let i = 0; i < ico.readUInt16LE(4); i++) {
      const o = 6 + 16 * i;
      const size = ico[o] || 256;
      const length = ico.readUInt32LE(o + 8), offset = ico.readUInt32LE(o + 12);
      sizes.push(size);
      expect(offset + length).toBeLessThanOrEqual(ico.length);
      const png = ico.readUInt32BE(offset) === 0x89504e47;
      expect(png, `${size} px`).toBe(size === 256);
      if (!png) {
        // BITMAPINFOHEADER: 40 bytes, the size, twice the height (colour + mask), 32 bits.
        expect([ico.readUInt32LE(offset), ico.readInt32LE(offset + 4), ico.readInt32LE(offset + 8), ico.readUInt16LE(offset + 14)]).toEqual([40, size, size * 2, 32]);
        expect(length).toBe(40 + size * size * 4 + Math.ceil(size / 32) * 4 * size);
      }
    }
    expect(sizes).toEqual([256, 128, 64, 48, 40, 32, 24, 20, 16]);
  });

  // The installer writes package.json's description as the comment of the shortcuts, and a shortcut
  // holds 259 characters: a longer one left the shortcut's icon path as garbage (a blank document).
  it("package.json's description fits in a shortcut's comment", () => {
    const pkg = JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")) as { description: string };
    expect(pkg.description.length).toBeLessThan(200);
  });
});
