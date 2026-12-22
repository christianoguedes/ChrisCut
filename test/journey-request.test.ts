/**
 * The request read without a model (src/core/journey-request.ts, docs/AI-JOURNEY.md 9.5b):
 * every option the person wrote becomes a field with the words that fix it. Pure.
 */
import { describe, expect, it } from "vitest";
import { allowedValue, fieldDef } from "../src/core/journey.js";
import { asksUsual, readRequest } from "../src/core/journey-request.js";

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

  it("a translation asked without a language: the language the request is written in; 'without' keeps the spoken one", () => {
    expect(read("resumo de 45s traduzido")).toMatchObject({ "text.target": "45", "captions.language": "pt-BR", "captions.on": "yes" });
    expect(read("faça um resumo e traduza")["captions.language"]).toBe("pt-BR");
    expect(read("resumen de 45s traducido")["captions.language"]).toBe("es");
    expect(read("translate it, 45s summary")["captions.language"]).toBe("en");
    expect(read("做一个45秒的摘要并翻译")["captions.language"]).toBe("zh-CN");
    expect(read("翻译成英文")["captions.language"]).toBe("en");
    expect(read("resumo de 45s sem tradução")).toEqual({ "text.level": "summary", "text.target": "45", duration: "31-60", "captions.language": "spoken" });
    expect(read("summary without translation")["captions.language"]).toBe("spoken");
    expect(read("不要翻译")["captions.language"]).toBe("spoken");
    // A summary that says nothing of the language fixes none.
    expect(read("resumo de 45s")["captions.language"]).toBeUndefined();
  });

  it("a language alone after em/in/para is the video's language: its captions are in it", () => {
    expect(read("quero um resumo de 45 segundos em inglês")).toMatchObject({ "text.target": "45", "captions.language": "en", "captions.on": "yes" });
    expect(read("faça uma versão em espanhol")["captions.language"]).toBe("es");
    expect(read("um resumo de 45s e tradução pro inglês")["captions.language"]).toBe("en");
    expect(read("45s summary in Spanish")["captions.language"]).toBe("es");
    expect(read("o vídeo em português")["captions.language"]).toBe("pt-BR");
    // A word that only starts like a language is not one.
    expect(read("um vídeo em inglesa")["captions.language"]).toBeUndefined();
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

  it("the kinds of cut: kept or cut, by name", () => {
    expect(read("não corte as repetições e deixe os éé")).toMatchObject({ "text.cut.repeats": "no", "text.cut.fillers": "no" });
    expect(read("tire os vícios de linguagem, corte as repetições")).toMatchObject({ "text.cut.fillers": "yes", "text.cut.repeats": "yes" });
    expect(read("keep the pauses, remove the filler words")).toMatchObject({ "text.cut.pauses": "no", "text.cut.fillers": "yes" });
    // "não corte as repetições" is not "sem cortes".
    expect(read("não corte as repetições")["text.on"]).toBeUndefined();
  });

  it("the captions' look: position, text and highlight colours, font", () => {
    expect(read("legenda amarela com destaque vermelho, legenda em cima")).toMatchObject({ "captions.color": "#FFD400", "captions.highlight": "#FF3B30", "captions.position": "top" });
    expect(read("captions at the bottom, highlight yellow, font Bebas Neue")).toMatchObject({ "captions.position": "bottom", "captions.highlight": "#FFD400", "captions.font": "Bebas Neue" });
    expect(read("subtítulos en el centro, fuente Montserrat")).toMatchObject({ "captions.position": "middle", "captions.font": "Montserrat" });
    expect(read("legenda com destaque amarelo")).toEqual({ "captions.highlight": "#FFD400", "captions.on": "yes" });
  });

  it("a narrator's voice by its name, only a voice the person has; never a name on screen", () => {
    const voices = [{ id: "v1", name: "Ana" }, { id: "v9", name: "Liam - calm narrator" }];
    const r = (text: string) => Object.fromEntries(readRequest(text, { voices }).map((x) => [x.field, x.value]));
    expect(r("com narração na voz da Ana")).toMatchObject({ "narration.voice": "v1", "narration.on": "yes" });
    expect(r("narrated by Liam")["narration.voice"]).toBe("v9");
    expect(r("tarja com o nome Ana")["narration.voice"]).toBeUndefined();
    expect(r("voz da Bia")["narration.voice"]).toBeUndefined();
  });

  it("every value is one the registry allows", () => {
    const all = readRequest(
      "resumo de 45 s vertical com legenda em inglês, legenda amarela em cima, destaque azul, fonte Inter, uma linha, karaokê, maiúsculas, sem música, narração, seguir quem fala, tarja, imagens de apoio, melhore o áudio, ritmo rápido, efeitos sonoros, zoom nos cortes, cortando pausas, deixe as repetições",
    );
    expect(all.length).toBeGreaterThan(12);
    for (const r of all) expect(allowedValue(fieldDef(r.field)!, r.value), `${r.field}=${r.value}`).toBe(true);
  });
});

describe('"the usual" in the request\'s own words', () => {
  it("asks for the habits; other uses of the words do not", () => {
    for (const x of ["Um Reels da entrevista, no jeito do último", "mesma pegada do último", "edite como sempre", "do jeito de sempre", "igual ao último vídeo", "Edit it like the last one", "the usual, please", "as usual", "lo de siempre", "como el último video", "和平时一样"]) expect(asksUsual(x), x).toBe(true);
    for (const x of ["corte a última frase", "coloque legendas e arrume o enquadramento", "música como na última cena", "deixe o último trecho mais lento", "add captions", ""]) expect(asksUsual(x), x).toBe(false);
  });
});
