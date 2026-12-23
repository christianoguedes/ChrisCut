// electron-builder "beforePack" hook: makes the icons of .chris project files
// from the document icon, build/file-icon.png (square PNG, 512 or 1024 px):
//   build/file-icon.ico  — Windows (installed as resources\file-icon.ico, used by build/installer.nsh)
//   build/file-icon.icns — macOS (mac.fileAssociations / UTExportedTypeDeclarations)
// The ICO gets copies scaled down here (PNG at 256 px, 32-bit bitmaps below: Windows
// does not reliably read small PNG images), with Node's zlib only: no image tools needed. The generated files
// are not committed (.gitignore).
// It also makes the app's Windows icon, build/icon.ico (from build/icon.png, sizes
// 256 down to 16 px): the .exe, the shortcuts, the taskbar and the installer use it.
// That one is committed, because electron-builder reads it before this hook runs.
// And the app's Linux icons, build/icons/<size>x<size>.png (512 down to 16 px, not
// committed): the icon theme of a desktop has no folder for the 1024 px original, so the
// .deb needs the sizes it knows (linux.icon in package.json names the folder).
// Also runs by hand: `node scripts/file-icons.cjs`.
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const BUILD = path.join(__dirname, "..", "build");
const SRC = path.join(BUILD, "file-icon.png");

/** Width and height from the PNG header. */
function pngSize(png) {
  if (png.readUInt32BE(0) !== 0x89504e47 || png.toString("latin1", 12, 16) !== "IHDR") throw new Error(`${SRC} is not a PNG`);
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/** Decodes an 8-bit, non-interlaced RGB/RGBA PNG into RGBA pixels. */
function decodePng(png) {
  const { width, height } = pngSize(png);
  const depth = png[24], color = png[25], interlace = png[28];
  if (depth !== 8 || (color !== 6 && color !== 2) || interlace !== 0) throw new Error(`${SRC}: use an 8-bit RGBA PNG without interlacing`);
  const chunks = [];
  for (let o = 8; o < png.length; ) {
    const len = png.readUInt32BE(o);
    const type = png.toString("latin1", o + 4, o + 8);
    if (type === "IDAT") chunks.push(png.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  const bpp = color === 6 ? 4 : 3;
  const stride = width * bpp;
  const cur = Buffer.alloc(stride);
  const prev = Buffer.alloc(stride);
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = v & 255;
    }
    for (let x = 0; x < width; x++) {
      for (let k = 0; k < 3; k++) out[(y * width + x) * 4 + k] = cur[x * bpp + k];
      out[(y * width + x) * 4 + 3] = bpp === 4 ? cur[x * bpp + 3] : 255;
    }
    cur.copy(prev);
  }
  return { width, height, data: out };
}

/** Box-filtered (alpha-weighted) square scale-down. */
function scale(img, size) {
  const out = Buffer.alloc(size * size * 4);
  const s = img.width / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const x0 = Math.floor(x * s), x1 = Math.max(x0 + 1, Math.floor((x + 1) * s));
      const y0 = Math.floor(y * s), y1 = Math.max(y0 + 1, Math.floor((y + 1) * s));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++)
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * img.width + xx) * 4, al = img.data[i + 3];
          r += img.data[i] * al; g += img.data[i + 1] * al; b += img.data[i + 2] * al; a += al; n++;
        }
      const o = (y * size + x) * 4;
      if (a) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); }
      out[o + 3] = Math.round(a / n);
    }
  }
  return out;
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function chunk(type, data) {
  const t = Buffer.from(type, "latin1");
  let c = -1;
  for (const byte of Buffer.concat([t, data])) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
  const len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  crc.writeUInt32BE((c ^ -1) >>> 0);
  return Buffer.concat([len, t, data, crc]);
}

/** Encodes RGBA pixels as a PNG. */
function encodePng(data, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) data.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** One ICO image as a 32-bit bitmap (BITMAPINFOHEADER, bottom-up BGRA rows, then the 1-bit transparency mask). */
function icoBitmap(rgba, size) {
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0);
  head.writeInt32LE(size, 4);
  head.writeInt32LE(size * 2, 8); // colour rows + mask rows
  head.writeUInt16LE(1, 12); // planes
  head.writeUInt16LE(32, 14); // bits per pixel
  const maskStride = Math.ceil(size / 32) * 4;
  const xor = Buffer.alloc(size * size * 4);
  const and = Buffer.alloc(maskStride * size);
  head.writeUInt32LE(xor.length + and.length, 20);
  for (let y = 0; y < size; y++) {
    const row = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4, o = (row * size + x) * 4;
      xor[o] = rgba[i + 2]; xor[o + 1] = rgba[i + 1]; xor[o + 2] = rgba[i]; xor[o + 3] = rgba[i + 3];
      if (rgba[i + 3] === 0) and[row * maskStride + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([head, xor, and]);
}

/**
 * ICO in the layout Windows expects: PNG only for the 256 px image, plain 32-bit
 * bitmaps for the smaller ones. Windows does not reliably read small PNG images
 * (the taskbar, shortcuts and the title bar fall back to the blank document icon).
 */
function ico(png, sizes = [256, 64, 48, 32, 24, 16]) {
  const img = decodePng(png);
  const images = sizes.map((size) => {
    const rgba = scale(img, size);
    return { size, data: size >= 256 ? encodePng(rgba, size) : icoBitmap(rgba, size) };
  });
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2); // type: icon
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, data }, i) => {
    const o = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, o);
    head.writeUInt8(size >= 256 ? 0 : size, o + 1);
    head.writeUInt16LE(1, o + 4); // planes
    head.writeUInt16LE(32, o + 6); // bits per pixel
    head.writeUInt32LE(data.length, o + 8);
    head.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.data)]);
}

/** ICNS with one PNG image, under the type for its size. */
function icns(png, size) {
  const types = { 16: "icp4", 32: "icp5", 64: "icp6", 128: "ic07", 256: "ic08", 512: "ic09", 1024: "ic10" };
  const type = types[size];
  if (!type) throw new Error(`${SRC}: size ${size}px does not fit .icns (use 512 or 1024)`);
  const entry = Buffer.alloc(8);
  entry.write(type, 0, "latin1");
  entry.writeUInt32BE(8 + png.length, 4);
  const head = Buffer.alloc(8);
  head.write("icns", 0, "latin1");
  head.writeUInt32BE(8 + 8 + png.length, 4);
  return Buffer.concat([head, entry, png]);
}

function makeFileIcons() {
  const png = fs.readFileSync(SRC);
  const { width, height } = pngSize(png);
  if (width !== height || width < 256) throw new Error(`${SRC} must be square, 256 px or more (${width}x${height})`);
  fs.writeFileSync(path.join(BUILD, "file-icon.ico"), ico(png));
  fs.writeFileSync(path.join(BUILD, "file-icon.icns"), icns(png, width));
  // The app's icon: every size Windows asks for (title bar 16/24, taskbar 32/48, Explorer up to 256).
  fs.writeFileSync(path.join(BUILD, "icon.ico"), appIcon());
  makeLinuxIcons();
}

/** The app's Linux icons (build/icons), from build/icon.png. */
const LINUX_ICON_SIZES = [512, 256, 128, 96, 64, 48, 32, 24, 16];
function makeLinuxIcons() {
  const img = decodePng(fs.readFileSync(path.join(BUILD, "icon.png")));
  const dir = path.join(BUILD, "icons");
  fs.mkdirSync(dir, { recursive: true });
  for (const size of LINUX_ICON_SIZES) fs.writeFileSync(path.join(dir, `${size}x${size}.png`), encodePng(scale(img, size), size));
}

/** The app's Windows icon (build/icon.ico), from build/icon.png. */
const APP_ICON_SIZES = [256, 128, 64, 48, 40, 32, 24, 20, 16];
function appIcon() {
  return ico(fs.readFileSync(path.join(BUILD, "icon.png")), APP_ICON_SIZES);
}

module.exports = async function beforePack() {
  makeFileIcons();
};
module.exports.makeFileIcons = makeFileIcons;
module.exports.appIcon = appIcon;
module.exports.makeLinuxIcons = makeLinuxIcons;

if (require.main === module) {
  makeFileIcons();
  console.log("build/file-icon.ico, build/file-icon.icns and build/icon.ico written");
}
