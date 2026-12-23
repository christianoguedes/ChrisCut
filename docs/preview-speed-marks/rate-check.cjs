// Which playback rates Chromium plays with sound, and which it refuses.
// Run by hand: node docs/preview-speed-marks/rate-check.cjs   (needs the repo's Playwright)
// Result on Chromium 159: sound and the asked speed up to 12x; at 14x the sound is there but the
// element only reaches about 12.6x; 16x is silent; over 16 (and under 0.0625) the assignment throws.
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage();
  console.log("chromium", browser.version());

  console.log(
    "accepted values:",
    await page.evaluate(() => {
      const el = document.createElement("video");
      const out = {};
      for (const r of [0.06, 0.0625, 16, 16.01, 40]) {
        try {
          el.playbackRate = r;
          out[r] = "ok";
        } catch (e) {
          out[r] = e.name;
        }
      }
      return out;
    }),
  );

  const rows = await page.evaluate(async () => {
    // 20 s of a 440 Hz sine, 16-bit mono WAV.
    const sr = 44100;
    const n = sr * 20;
    const buf = new ArrayBuffer(44 + n * 2);
    const dv = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
    w(0, "RIFF"), dv.setUint32(4, 36 + n * 2, true), w(8, "WAVEfmt "), dv.setUint32(16, 16, true), dv.setUint16(20, 1, true), dv.setUint16(22, 1, true);
    dv.setUint32(24, sr, true), dv.setUint32(28, sr * 2, true), dv.setUint16(32, 2, true), dv.setUint16(34, 16, true), w(36, "data"), dv.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.sin((2 * Math.PI * 440 * i) / sr) * 16000, true);
    const url = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
    const ac = new AudioContext();
    const out = [];
    for (const rate of [1, 1.5, 2, 2.5, 3, 4, 8, 12, 14, 16]) {
      const el = new Audio(url);
      const src = ac.createMediaElementSource(el);
      const an = ac.createAnalyser();
      an.fftSize = 8192;
      src.connect(an);
      el.playbackRate = rate;
      await el.play();
      await new Promise((r) => setTimeout(r, 900));
      const t0 = el.currentTime;
      const w0 = performance.now();
      await new Promise((r) => setTimeout(r, 600));
      const speed = (el.currentTime - t0) / ((performance.now() - w0) / 1000);
      const td = new Float32Array(an.fftSize);
      an.getFloatTimeDomainData(td);
      const loudness = Math.sqrt(td.reduce((a, x) => a + x * x, 0) / td.length);
      const fd = new Float32Array(an.frequencyBinCount);
      an.getFloatFrequencyData(fd);
      let k = 0;
      for (let i = 1; i < fd.length; i++) if (fd[i] > fd[k]) k = i;
      // pitchHz stays 440 when the pitch is kept (preservesPitch, the default).
      out.push({ rate, measuredSpeed: +speed.toFixed(2), loudness: +loudness.toFixed(3), pitchHz: loudness ? Math.round((k * ac.sampleRate) / an.fftSize) : 0 });
      el.pause();
      src.disconnect();
    }
    return out;
  });
  console.table(rows);
  await browser.close();
})();
