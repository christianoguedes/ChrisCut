/**
 * The request read without a model (src/core/journey-request.ts, docs/AI-JOURNEY.md 9.5b):
 * every option the person wrote becomes a field with the words that fix it. Pure.
 */
import { describe, expect, it } from "vitest";
import { allowedValue, fieldDef } from "../src/core/journey.js";
import { readRequest } from "../src/core/journey-request.js";

const read = (text: string) => Object.fromEntries(readRequest(text).map((r) => [r.field, r.value]));

describe("readRequest", () => {
  it("a summary of 45 s with captions in English (the owner's report)", () => {
    const r = readRequest("Um resumo de 45s com legenda em inglês");
    expect(Object.fromEntries(r.map((x) => [x.field, x.value]))).toEqual({
      "text.level": "summary",
      "text.target": "45",
      duration: "31-60",
      "captions.on": "yes",
      "captions.language": "en",
    });
    // Each quote is the person's own words, as written.
    expect(r.find((x) => x.field === "captions.language")!.quote).toBe("legenda em inglês");
    expect(r.find((x) => x.field === "text.level")!.quote).toBe("resumo");
  });

  it("lengths: seconds, minutes, both, words, m:ss after a length word; never a moment or a frame", () => {
    expect(read("vídeo de 1 minuto e 30 segundos")["text.target"]).toBe("90");
    expect(read("a 2 min video")["text.target"]).toBe("120");
    expect(read("1min30 no máximo")["text.target"]).toBe("90");
    expect(read("um minuto")["text.target"]).toBe("60");
    expect(read("Resumen de 1:30")["text.target"]).toBe("90");
    expect(read("make it 30 seconds")).toMatchObject({ "text.target": "30", duration: "≤30" });
    expect(read("corte a parte aos 45 s")["text.target"]).toBeUndefined();
    expect(read("starting at 30 seconds")["text.target"]).toBeUndefined();
    expect(read("formato de 9:16")).toEqual({ "format.aspect": "9:16" });
    expect(read("做一个45秒的摘要")).toMatchObject({ "text.target": "45", "text.level": "summary" });
  });

  it("caption languages in four languages; captions on with them", () => {
    expect(read("subtitles in Spanish")["captions.language"]).toBe("es");
    expect(read("english captions")["captions.language"]).toBe("en");
    expect(read("subtítulos en francés")["captions.language"]).toBe("fr");
    expect(read("traduzir as legendas para o português")).toMatchObject({ "captions.language": "pt-BR", "captions.on": "yes" });
    expect(read("英文字幕")["captions.language"]).toBe("en");
    expect(read("legendas em todo o vídeo")).toEqual({ "captions.on": "yes" });
  });

  it("a negative wins over the positive it contains", () => {
    expect(read("sem música")["music.on"]).toBe("no");
    expect(read("sin subtítulos")["captions.on"]).toBe("no");
    expect(read("no narration")["narration.on"]).toBe("no");
    expect(read("sem cortes")["text.on"]).toBe("no");
  });

  it("the other options of the journey", () => {
    expect(read("vertical, seguir quem fala, tarja com o nome, música calma, uma linha, maiúsculas, zoom nos cortes")).toMatchObject({
      "format.aspect": "9:16",
      "framing.follow": "speaker",
      "animations.lowerThird": "yes",
      "music.mood": "calm",
      "music.on": "yes",
      "captions.lines": "one",
      "captions.uppercase": "yes",
      "text.jumpZoom": "yes",
    });
    expect(read("melhore o áudio, imagens de apoio, ritmo rápido, cortes no ritmo da música, com narração")).toMatchObject({
      "voice.improve": "yes",
      "broll.on": "yes",
      "cuts.pace": "fast",
      "music.beatCuts": "yes",
      "narration.on": "yes",
    });
    expect(read("cortando as pausas")["text.pause"]).toBe("1");
    expect(read("tight cuts, key words only")).toMatchObject({ "text.level": "tight", "captions.what": "keywords" });
    // Words that only look like options: no "story" format, no level from "leve" music.
    expect(read("tell the story of the trip")).toEqual({});
    expect(read("música leve")["text.level"]).toBeUndefined();
  });

  it("every value is one the registry allows", () => {
    const all = readRequest(
      "resumo de 45 s vertical com legenda em inglês, uma linha, karaokê, maiúsculas, sem música, narração, seguir quem fala, tarja, imagens de apoio, melhore o áudio, ritmo rápido, efeitos sonoros, zoom nos cortes, cortando pausas",
    );
    expect(all.length).toBeGreaterThan(12);
    for (const r of all) expect(allowedValue(fieldDef(r.field)!, r.value), `${r.field}=${r.value}`).toBe(true);
  });
});
