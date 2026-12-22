/**
 * What the person's own words fix in Edit with AI (docs/AI-JOURNEY.md 9.5b), read without a
 * model: "um resumo de 45 s com legenda em inglês" → text.level = summary, text.target = 45,
 * duration = 31-60, captions.on = yes, captions.language = en. Pure (also in the browser).
 *
 * The planner (the model) reads the request too and may find more; this reader is the floor:
 * an option the person wrote is never lost because the model missed it, failed or is not
 * there. Each answer carries `quote`, the exact words of the request that fix it, as the
 * model's `asked` entries do. Portuguese, English and Spanish, with a few Chinese words.
 * Patterns run over the request lower-cased with accents removed; the quote is cut from
 * the original text.
 */
import { durationBucket } from "./journey.js";

export interface RequestField {
  field: string;
  value: string;
  quote: string;
}

/** Lower case, accents removed, one character per character of `s` (so positions map back). */
function fold(s: string): string {
  let out = "";
  for (const ch of s) {
    const f = ch.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
    // Keep one unit per original unit, so an index in `out` is an index in `s`.
    out += f.length === ch.length ? f : f.length > ch.length ? f.slice(0, ch.length) : f.padEnd(ch.length, " ");
  }
  return out;
}

const NUM = String.raw`(\d+(?:[.,]\d+)?)`;
/** Words that make a number a moment of the material, not a length: "aos 45 s", "at 0:45". */
const MOMENT_BEFORE = /(?:\baos?|\bno|\bna|\bat|\bfrom|\bdesde|\ba partir d[eo]|\bentre|\bbetween|\bdepois d[eo]|\bafter|\bantes d[eo]|\bbefore|\bminuto|\bsegundo|\bminute|\bsecond)\s*$/;
const SEC = String.raw`(?:s|seg|segs|segundos?|sec|secs|seconds?|")`;
const MIN = String.raw`(?:min|mins|minutos?|minutes?|')`;
const WORD_MINUTES: [RegExp, number][] = [
  [/\b(?:meio minuto|half a minute|medio minuto)\b/, 30],
  [/\b(?:um minuto e meio|one and a half minutes?|a minute and a half|un minuto y medio)\b/, 90],
  [/\b(?:um minuto|one minute|a minute|un minuto)\b/, 60],
  [/\b(?:dois minutos|two minutes|dos minutos)\b/, 120],
  [/\b(?:tres minutos|three minutes)\b/, 180],
];

const LANGS: [RegExp, string][] = [
  [/^(?:ingles|english|en-?us|en-?gb)\b/, "en"],
  [/^(?:portugues|portuguese|pt-?br|pt)\b/, "pt-BR"],
  [/^(?:espanhol|castelhano|spanish|espanol|castellano)\b/, "es"],
  [/^(?:frances|french)\b/, "fr"],
  [/^(?:alemao|german|aleman)\b/, "de"],
  [/^(?:italiano|italian)\b/, "it"],
  [/^(?:chines|mandarim|chinese|mandarin|chino)\b/, "zh-CN"],
  [/^(?:japones|japanese)\b/, "ja"],
  [/^(?:coreano|korean)\b/, "ko"],
  [/^(?:russo|russian|ruso)\b/, "ru"],
  [/^(?:arabe|arabic)\b/, "ar"],
  [/^(?:hindi)\b/, "hi"],
];
const ZH_LANGS: [string, string][] = [
  ["英文", "en"],
  ["英语", "en"],
  ["葡萄牙语", "pt-BR"],
  ["西班牙语", "es"],
  ["法语", "fr"],
  ["德语", "de"],
  ["日语", "ja"],
  ["中文", "zh-CN"],
];

/** The kinds of cut the Text step makes, by the words that name them. */
const KIND_NOUNS: [field: string, nouns: string][] = [
  ["text.cut.fillers", String.raw`vicios(?: de linguagem)?|ehs?|ees?|ahns?|hesitac\w*|filler(?: words)?|fillers|ums|uhs|muletillas`],
  ["text.cut.repeats", String.raw`repetic\w*|repeti\w*|repeats|repetitions|repeated (?:words|lines)`],
  ["text.cut.mistakes", String.raw`erros|mistakes|errores|tropecos|gaffes|flubs`],
  ["text.cut.offtopic", String.raw`(?:as )?partes fora do (?:assunto|tema)|fora do (?:assunto|tema)|off[- ]topic(?: parts)?|fuera de tema`],
  ["text.cut.sounds", String.raw`risos|risadas|respirac\w*|respiros|barulhos|laughs?|laughter|breaths|breathing|risas|ruidos`],
  ["text.cut.pauses", String.raw`pausas|pauses|silencios|silences`],
];
const ART = String.raw`(?: (?:as|os|a|o|the|las|los|el|la|todas as|todos os|all the|all))?`;
const kindRules = (): Rule[] =>
  KIND_NOUNS.flatMap(([field, nouns]): Rule[] => [
    [field, "no", new RegExp(String.raw`\b(?:nao (?:cort\w*|tir\w*|remov\w*|elimin\w*)|sem cortar|mant\w*|deix\w*|keep|leave|don'?t (?:cut|remove)|do not (?:cut|remove)|no (?:cort\w*|quit\w*|elimin\w*)|dej\w*)${ART} (?:${nouns})\b`)],
    [field, "yes", new RegExp(String.raw`\b(?:cort\w*|tir\w*|remov\w*|limp\w*|cut\w*|quit\w*|elimin\w*|sem|without|sin|no more|get rid of)${ART} (?:${nouns})\b`)],
  ]);

const COLORS: [RegExp, string][] = [
  [/^(?:branc[oa]s?|white|blanc[oa]s?)\b/, "#FFFFFF"],
  [/^(?:amarel[oa]s?|yellow|amarill[oa]s?)\b/, "#FFD400"],
  [/^(?:pret[oa]s?|black|negr[oa]s?)\b/, "#000000"],
  [/^(?:vermelh[oa]s?|red|roj[oa]s?)\b/, "#FF3B30"],
  [/^(?:azul|azuis|blue|azules)\b/, "#2F80ED"],
  [/^(?:verde|verdes|green)\b/, "#27C46B"],
  [/^(?:laranja|laranjas|orange|naranja)\b/, "#FC831E"],
  [/^(?:rosa|rosas|pink)\b/, "#FF5FA2"],
  [/^(?:rox[oa]s?|lilas|purple|morad[oa]s?|violeta)\b/, "#8B5CF6"],
  [/^(?:ciano|cyan|turquesa)\b/, "#22D3EE"],
  [/^#([0-9a-f]{6})\b/, "hex"],
];
const COLOR_WORD = String.raw`(?:branc[oa]s?|white|blanc[oa]s?|amarel[oa]s?|yellow|amarill[oa]s?|pret[oa]s?|black|negr[oa]s?|vermelh[oa]s?|red|roj[oa]s?|azul|azuis|blue|azules|verde|verdes|green|laranja|laranjas|orange|naranja|rosa|rosas|pink|rox[oa]s?|lilas|purple|morad[oa]s?|violeta|ciano|cyan|turquesa|#[0-9a-f]{6})`;
function colorAt(f: string, i: number): string | undefined {
  const rest = f.slice(i);
  for (const [re, hex] of COLORS) {
    const m = re.exec(rest);
    if (m) return hex === "hex" ? `#${m[1].toUpperCase()}` : hex;
  }
  return undefined;
}

/** The caption colours: the highlight ("destaque amarelo") and the text ("legenda branca"). */
function captionColors(f: string): { field: string; value: string; at: number; end: number }[] {
  const out: { field: string; value: string; at: number; end: number }[] = [];
  const hl = new RegExp(String.raw`\b(?:destaque|destacad[oa]|highlight\w*|realce|resalt\w*|palavra (?:falada|atual|em destaque))(?: (?:em|de|na cor|in|en|color|cor))? (${COLOR_WORD})|\b(${COLOR_WORD}) (?:highlights?|destaque)\b`).exec(f);
  if (hl) {
    const word = hl[1] ?? hl[2];
    const v = colorAt(f, hl.index + hl[0].lastIndexOf(word));
    if (v) out.push({ field: "captions.highlight", value: v, at: hl.index, end: hl.index + hl[0].length });
  }
  const re = new RegExp(String.raw`\b(?:legend\w*|captions?|subtitles?|subtitul\w*|letras? (?:da|das) legendas?|texto da legenda)(?: (?:em|de|na cor|com letra|com letras|in|en|color|cor|on|with))? (${COLOR_WORD})|\b(${COLOR_WORD}) (?:captions?|subtitles?)\b`, "g");
  for (let m = re.exec(f); m; m = re.exec(f)) {
    if (hl && m.index < hl.index + hl[0].length && hl.index < m.index + m[0].length) continue;
    const word = m[1] ?? m[2];
    const v = colorAt(f, m.index + m[0].lastIndexOf(word));
    if (v) {
      out.push({ field: "captions.color", value: v, at: m.index, end: m.index + m[0].length });
      break;
    }
  }
  return out;
}

/** "legenda em cima", "captions at the bottom", "subtítulos en el centro". */
const CAP = String.raw`(?:legend\w*|captions?|subtitles?|subtitul\w*)(?: \w+){0,2}?`;
const WHERE = String.raw`(?: (?:fica\w*|stay\w*|go|ficam|vai|van|posicionad\w*|placed))?(?: (?:no|na|em|at|on|in|en|a|pra|para|to))?(?: (?:the|el|la|o|a|parte de|parte))?`;
const POSITION_RULES: Rule[] = [
  ["captions.position", "top", new RegExp(String.raw`\b${CAP}${WHERE} (?:topo|cima|alto|top|arriba|superior)\b`)],
  ["captions.position", "middle", new RegExp(String.raw`\b${CAP}${WHERE} (?:meio|centro|middle|center|centre|medio)\b`)],
  ["captions.position", "bottom", new RegExp(String.raw`\b${CAP}${WHERE} (?:baixo|embaixo|rodape|bottom|abajo|inferior)\b`)],
];

/** A simple option: the first match of `re` sets `field` to `value`. */
type Rule = [field: string, value: string, re: RegExp];

const NO = String.raw`(?:sem|nada de|nao (?:quero|coloque|ponha|use|bote|precisa)(?: de)?|no|without|sin|without any|nenhuma?)`;

const RULES: Rule[] = [
  // The kinds of cut (before the levels: "não corte as repetições" is not "no cuts").
  ...kindRules(),
  // Cuts by the text.
  ["text.level", "summary", /\b(?:resum[oiae]\w*|sintetiz\w*|summar(?:y|ise|ize|ised|ized)|recap|resumen\w*|condens\w*)\b/],
  ["text.on", "no", new RegExp(String.raw`\b(?:${NO} cortes?|sem cortar|nao cort\w+ nada|no cuts|without cutting|don'?t cut|sin cortar)\b`)],
  ["text.level", "tight", /\b(?:cortes? (?:enxut\w*|agressiv\w*|apertad\w*)|(?:enxut\w*|bem cortad\w*|tight(?:ly)? (?:cut|edit)\w*)|tight cuts?|edicion ajustada|cortes? agresiv\w*)\b/],
  ["text.level", "light", /\b(?:cortes? leves?|poucos cortes|corte pouco|light (?:cut|edit)\w*|edicao leve|cortes? suaves?|pocos cortes)\b/],
  ["text.pause", "0.5", /\b(?:todas as pausas|all (?:the )?pauses|todas las pausas|every pause)\b/],
  ["text.pause", "1", /\b(?:cort\w* (?:as |os |de )?(?:pausas|silencios)|tir\w* (?:as )?(?:pausas|silencios)|remov\w* (?:as )?(?:pausas|silencios)|sem (?:pausas|silencios)|cut\w* (?:the |out )?(?:pauses|silences)|remov\w* (?:the )?(?:pauses|silences)|no pauses|sin pausas|quit\w* (?:las )?pausas)\b/],
  ["text.jumpZoom", "no", /\b(?:sem zoom|no zoom|without zoom|sin zoom)\b/],
  ["text.jumpZoom", "yes", /\b(?:zoom (?:(?:nos|em cada|a cada|en los|en cada) )?cortes?|zoom (?:on|at) (?:the |each )?cuts?|jump ?zoom|punch[- ]?ins?)\b/],
  // Framing.
  ["framing.on", "no", new RegExp(String.raw`\b(?:${NO} (?:reenquadr\w*|enquadr\w*)|no reframe|don'?t reframe|sin reencuadr\w*)\b`)],
  ["framing.follow", "speaker", /\b(?:(?:segu\w*|acompanh\w*|sig\w*) (?:quem|a quien|o que|a pessoa que) (?:esta |estiver )?fal\w*|follow\w* (?:the |whoever is |who is )?(?:speaker|talking|speaking)|quem (?:esta|estiver) falando|(?:na|a|em|on|en la) (?:pessoa|person|persona) (?:que|who|who's|que esta) (?:esta |is )?(?:fal\w*|speak\w*|talk\w*|habl\w*)|who(?:ever)? (?:is )?(?:speaking|talking)|quien habla)\b/],
  ["framing.on", "yes", /\b(?:reenquadr\w*|reframe\w*|auto ?reframe|reencuadr\w*|enquadr\w*|encuadr\w*|framing|frame (?:the|on the) (?:speaker|person|face))\b/],
  ["framing.framing", "tight", /\b(?:enquadramento fechado|close(?:-| )?up|plano fechado|primer plano|bem fechado|(?:pouco|menos|sem muito|nao deixe muito|nao deixa muito|not much|less|little) (?:espaco|headroom|room|space) (?:n[ao] |sobre a |above the |acima da )?(?:cabeca|head)?|pouco espaco|less headroom)\b/],
  ["framing.framing", "wide", /\b(?:enquadramento aberto|plano aberto|wide shot|plano abierto)\b/],
  // Narration.
  ["narration.on", "no", new RegExp(String.raw`\b(?:${NO} (?:narracao|narrador|locucao|voz off|voice ?over|narration|narracion|locucion))\b`)],
  ["narration.on", "yes", /\b(?:narra(?:cao|do|da|r|ção|cion)|narration|narrated|narrator|narrador\w*|locu(?:cao|tor|tora|cion)|voz off|voice ?over)\b/],
  // Music.
  ["music.on", "no", new RegExp(String.raw`\b(?:${NO} (?:musica|trilha)|no music|without music|sin musica)\b`)],
  ["music.mood", "calm", /\b(?:musica (?:calma|tranquila|suave|leve|relaxante|lenta)|calm music|chill|lo-?fi|soft music|relaxing music|musica (?:tranquila|relajante))\b/],
  ["music.mood", "upbeat", /\b(?:musica (?:animada|agitada|alegre|energetica|empolgante|rapida)|upbeat|energetic music|happy music|musica (?:movida|energica))\b/],
  ["music.beatCuts", "yes", /\b(?:(?:cortes?|corte) no (?:ritmo|beat|compasso)|no ritmo da musica|on (?:the )?beats?|to the beat|al ritmo|al compas|cut\w* (?:to|on) (?:the )?(?:beat|music))\b/],
  ["music.on", "yes", /\b(?:musica|trilha(?: sonora)?|music|soundtrack|cancion|song)\b/],
  ["music.level", "low", /\b(?:musica (?:mais )?(?:baixa|baixinha|bem baixa|de fundo baixa)|low music|quiet(?:er)? music|music (?:low|quiet)|musica (?:bajita|baja))\b/],
  ["music.level", "high", /\b(?:musica (?:mais )?(?:alta|forte)|loud(?:er)? music|music (?:loud(?:er)?|up)|musica fuerte)\b/],
  ["music.duck", "no", /\b(?:sem abaixar a musica|nao abaix\w* a musica|no ducking|don'?t duck)\b/],
  // Captions.
  ...POSITION_RULES,
  ["captions.on", "no", new RegExp(String.raw`\b(?:${NO} (?:legendas?|captions?|subtitles?|subtitulos?))\b`)],
  ["captions.what", "keywords", /\b(?:palavras?[- ]chaves?|key ?words?|palabras? clave)\b/],
  ["captions.lines", "word", /\b(?:palavra (?:por|a) palavra|uma palavra (?:por vez|de cada vez)|word by word|one word at a time|palabra (?:por|a) palabra)\b/],
  ["captions.lines", "one", /\b(?:(?:em )?uma (?:so )?linha|one line|single line|una (?:sola )?linea)\b/],
  ["captions.lines", "two", /\b(?:duas linhas|two lines|dos lineas)\b/],
  ["captions.uppercase", "yes", /\b(?:maiusculas?|caixa alta|upper ?case|all caps|capital letters|mayusculas?)\b/],
  ["captions.uppercase", "no", /\b(?:minusculas?|caixa baixa|lower ?case|sem maiusculas)\b/],
  ["captions.animation", "karaoke", /\bkaraoke\b/],
  ["captions.animation", "maquina", /\b(?:maquina de escrever|typewriter|maquina de escribir)\b/],
  ["captions.on", "yes", /\b(?:legend\w*|captions?|captioned|subtitles?|subtitled|subtitul\w*)\b/],
  // The format.
  ["format.aspect", "9:16", /(?:\b9 ?[:x/] ?16\b|\b(?:vertical|reels?|tik ?tok|shorts|stories)\b)/],
  ["format.aspect", "16:9", /(?:\b16 ?[:x/] ?9\b|\b(?:horizontal|paisagem|landscape|widescreen)\b)/],
  ["format.aspect", "1:1", /(?:\b1 ?[:x/] ?1\b|\b(?:quadrad[oa]|square|cuadrad[oa])\b)/],
  ["format.aspect", "4:5", /\b4 ?[:x/] ?5\b/],
  // What the script may use.
  ["animations.lowerThird", "yes", /\b(?:tarjas?|lower ?thirds?|nome na tela|nome e cargo|rotulos?|zocalos?|cintillos?|name on screen)\b/],
  ["animations.on", "no", new RegExp(String.raw`\b(?:${NO} (?:animac\w*|animations?|grafismos?|motion))\b`)],
  ["animations.on", "yes", /\b(?:animac(?:ao|oes|ion|iones)|animations?|animated (?:text|titles?|graphics?)|motion graphics?|grafismos?)\b/],
  ["broll.on", "yes", /\b(?:imagens? de apoio|b-? ?roll|cobertura|cutaways?|imagenes de apoyo|tomas de recurso)\b/],
  ["voice.improve", "yes", /\b(?:melhor\w* (?:a |o )?(?:voz|audio|som)|limp\w* (?:o |a )?(?:audio|voz|som)|tir\w* (?:o )?(?:ruido|chiado)|remov\w* (?:o )?(?:ruido|chiado)|remove (?:the )?noise|reduce (?:the )?noise|clean\w* (?:up )?(?:the )?(?:audio|voice|sound)|improve (?:the )?(?:voice|audio|sound)|mejor\w* (?:la |el )?(?:voz|audio|sonido)|quit\w* (?:el )?ruido)\b/],
  ["sounds.on", "yes", /\b(?:efeitos? sonoros?|sound effects?|sfx|efectos? de sonido)\b/],
  ["cuts.pace", "fast", /\b(?:ritmo (?:rapido|acelerado|dinamico|agil)|fast[- ]paced|fast pace|quick pace|dinamic[oa]|dynamic)\b/],
  ["cuts.pace", "slow", /\b(?:ritmo (?:lento|calmo|tranquilo)|slow[- ]paced|slow pace|ritmo pausado)\b/],
];

/** The same over the original text (Chinese has no accents to fold and no word boundaries). */
const ZH: Rule[] = [
  ["text.level", "summary", /(?:摘要|总结|精华)/],
  ["captions.on", "no", /(?:不要字幕|无字幕|没有字幕)/],
  ["captions.on", "yes", /字幕/],
  ["music.on", "no", /(?:不要音乐|无音乐|不要配乐)/],
  ["music.on", "yes", /(?:配乐|背景音乐|音乐)/],
  ["format.aspect", "9:16", /竖屏/],
  ["format.aspect", "16:9", /横屏/],
  ["narration.on", "yes", /(?:旁白|配音)/],
];

/** A length the person gave for the whole video, in seconds, with the words that give it. */
function lengthAsked(f: string): { seconds: number; at: number; end: number } | null {
  const tries: { seconds: number; at: number; end: number }[] = [];
  const take = (re: RegExp, sec: (m: RegExpExecArray) => number) => {
    re.lastIndex = 0;
    for (let m = re.exec(f); m; m = re.exec(f)) {
      if (MOMENT_BEFORE.test(f.slice(Math.max(0, m.index - 14), m.index))) continue;
      const s = sec(m);
      if (Number.isFinite(s) && s >= 3 && s <= 7200) tries.push({ seconds: Math.round(s), at: m.index, end: m.index + m[0].length });
    }
  };
  const n = (x: string) => Number(x.replace(",", "."));
  take(new RegExp(String.raw`\b${NUM}\s*${MIN}\s*(?:e\s*|and\s*|y\s*)?(\d+)\s*${SEC}(?![a-z])`, "g"), (m) => n(m[1]) * 60 + n(m[2]));
  take(new RegExp(String.raw`\b(\d+)\s*min(\d{1,2})\b`, "g"), (m) => n(m[1]) * 60 + n(m[2]));
  take(new RegExp(String.raw`\b${NUM}\s*${MIN}(?![a-z])`, "g"), (m) => n(m[1]) * 60);
  take(new RegExp(String.raw`\b${NUM}\s*${SEC}(?![a-z])`, "g"), (m) => n(m[1]));
  // m:ss only after words that say "a length": "de 1:30", "até 0:45", "up to 1:00", "in 0:45".
  take(/(?:\bde|\bcom|\bate|\bup to|\bunder|\bin|\bof|\bmax(?:imo)?|\bmenos de|\bless than|\bhasta|\bcon)\s+(\d{1,2}):([0-5]\d)\b/g, (m) => (m[1] === "9" && m[2] === "16" ? NaN : n(m[1]) * 60 + n(m[2])));
  // A bare number after words that say "fit in": "para caber em 45", "fit it in 45", "en 45".
  take(/(?:\bcaber em|\bcabe em|\bfit(?: it)? (?:in|into)|\bquepa en|\bcaiba em|\bem ate|\bno maximo|\bat most|\bmax(?:imo)?)\s+(\d{1,3})\b(?!\s*(?:[a-z]|:|%|\d))/g, (m) => n(m[1]));
  for (const [re, s] of WORD_MINUTES) {
    const m = re.exec(f);
    if (m && !MOMENT_BEFORE.test(f.slice(Math.max(0, m.index - 14), m.index))) tries.push({ seconds: s, at: m.index, end: m.index + m[0].length });
  }
  tries.sort((a, b) => a.at - b.at || b.end - a.end);
  return tries[0] ?? null;
}

/** "legenda em inglês", "subtitles in Spanish", "traduzir para o francês", "英文字幕". */
function captionLanguage(f: string, raw: string): { code: string; at: number; end: number } | null {
  const re = /\b(?:legend\w*|captions?|subtitles?|subtitul\w*|traduz\w*|tradu[cç]\w*|translat\w*|traduc\w*)\b(?:\s+\w+){0,2}?\s+(?:em|in|en|para|pra|pro|to|into|al|a)\s+(?:o |a |el |the )?/g;
  for (let m = re.exec(f); m; m = re.exec(f)) {
    const rest = f.slice(m.index + m[0].length);
    for (const [lre, code] of LANGS) {
      const l = lre.exec(rest);
      if (l) return { code, at: m.index, end: m.index + m[0].length + l[0].length };
    }
  }
  // "legenda inglesa", "english captions", "subtítulos en inglés" handled above; "captions: English".
  const before = /\b(english|portuguese|spanish|french|german|italian|japanese|chinese|korean)\s+(?:captions?|subtitles?)\b/.exec(f);
  if (before) {
    const code = LANGS.find(([lre]) => lre.test(before[1]))?.[1];
    if (code) return { code, at: before.index, end: before.index + before[0].length };
  }
  // A language alone after "em/in/para": "um resumo de 45 s em inglês", "versão em inglês",
  // "45s summary in Spanish". The video is said in that language, so its captions are; when it
  // is the language spoken already, the resolver makes it "spoken" (no translation).
  const bare = /\b(?:em|in|en|para|pra|pro|into)\s+(?:o |a |el |the )?/g;
  for (let m = bare.exec(f); m; m = bare.exec(f)) {
    const rest = f.slice(m.index + m[0].length);
    for (const [lre, code] of LANGS) {
      const l = lre.exec(rest);
      if (l) return { code, at: m.index, end: m.index + m[0].length + l[0].length };
    }
  }
  for (const [word, code] of ZH_LANGS) {
    const i = raw.indexOf(`${word}字幕`);
    if (i >= 0) return { code, at: i, end: i + word.length + 2 };
  }
  return null;
}

/**
 * A translation asked without naming the language ("faça um resumo traduzido", "translate
 * it"): the language the person wrote in, told by the word itself. "sem tradução" keeps the
 * language spoken.
 */
function translationAsked(f: string, raw: string): { code: string; at: number; end: number } | null {
  const no = /\b(?:sem|nao|without|no|not|sin|don't|dont)\s+(?:\w+\s+)?(?:traduz\w*|traduc\w*|translat\w*)/.exec(f);
  if (no) return { code: "spoken", at: no.index, end: no.index + no[0].length };
  const zhNo = /(?:不要|不用|无需|不)(?:翻译|翻譯)/.exec(raw);
  if (zhNo) return { code: "spoken", at: zhNo.index, end: zhNo.index + zhNo[0].length };
  const words: [RegExp, string][] = [
    [/\btraduzca\w*|\btradujo\b/, "es"],
    [/\btraduz\w*|\btraduca?o\b|\btraducoes\b/, "pt-BR"],
    [/\btraduc\w*/, "es"],
    [/\btranslat\w*/, "en"],
  ];
  for (const [re, code] of words) {
    const m = re.exec(f);
    if (m) return { code, at: m.index, end: m.index + m[0].length };
  }
  const zh = /翻译|翻譯|译成/.exec(raw);
  if (zh) {
    // "翻译成英文": the language after it, else Chinese (the language written).
    const after = raw.slice(zh.index);
    const named = ZH_LANGS.find(([w]) => after.includes(w));
    return { code: named?.[1] ?? "zh-CN", at: zh.index, end: zh.index + zh[0].length };
  }
  return null;
}

const USUAL = /\b(?:(?:como|igual a?o?) (?:de |o |a )?(?:sempre|siempre|costume|costumbre)|(?:do|no|de|ao) (?:meu )?(?:jeito|estilo|padrao) (?:de sempre|de costume|usual)|(?:meu|mi) (?:padrao|estilo|jeito) (?:de sempre|usual|habitual)|o de sempre|lo de siempre|como de costumbre|(?:as|like) (?:usual|always)|(?:my|the) usual)\b/;

/** "No jeito do último", "mesma pegada do último vídeo", "like the last one": the last edit, not a last scene of this one. */
const LIKE_LAST = /\b(?:(?:jeito|estilo|pegada|padrao|manera|style|way) (?:do|da|del|de la|of the|of my|as the|as my|que o)(?: meu| minha| mi)?|(?:como|igual)(?: ao| a| o| el| la| al)?(?: meu| minha| mi)?|(?:like|same as)(?: the| my)?) (?:ultim[oa]|last)(?= ?(?:$|[.,;!?)]|video|edicao|edicion|projeto|proyecto|vez|one|edit|time))/;

/** Did the person ask for "the usual", or for it to be like the last one? Then their habits count as asked (`resolvePlan`). */
export function asksUsual(text: string): boolean {
  const f = fold(text.slice(0, 4000));
  return USUAL.test(f) || LIKE_LAST.test(f) || /(?:照旧|老样子|跟平时一样|和平时一样|像往常一样)/.test(text);
}

/**
 * The options the request fixes, in the registry's terms. At most one value per field (the
 * first that matches: negatives are written before positives so "sem música" wins over
 * "música"). Values are always allowed ones (`allowedValue`).
 */
export function readRequest(text: string, o: { voices?: readonly { id: string; name: string }[] } = {}): RequestField[] {
  const raw = text.slice(0, 4000);
  if (!raw.trim()) return [];
  const f = fold(raw);
  const out = new Map<string, RequestField>();
  const quote = (at: number, end: number) => raw.slice(at, end).trim();
  const put = (field: string, value: string, at: number, end: number) => {
    if (out.has(field)) return;
    const q = quote(at, end);
    if (q.length >= 2) out.set(field, { field, value, quote: q });
  };

  const len = lengthAsked(f);
  if (len) {
    put("text.target", String(len.seconds), len.at, len.end);
    put("duration", durationBucket(len.seconds), len.at, len.end);
  }
  // The captions' language: a language named, else a translation asked (in the language the
  // person wrote), else nothing (the language spoken stays, 9.5b).
  const lang = captionLanguage(f, raw) ?? translationAsked(f, raw);
  if (lang) {
    if (lang.code !== "spoken") put("captions.on", "yes", lang.at, lang.end);
    put("captions.language", lang.code, lang.at, lang.end);
  }
  for (const c of captionColors(f)) put(c.field, c.value, c.at, c.end);
  // The font: a name written with capitals after "fonte"/"font" ("fonte Montserrat", "font Bebas Neue").
  const font = /\b(?:fonte|font|tipografia|typeface|fuente)\s+(?:a |the |la )?["“']?((?:[A-Z][\w-]*)(?:\s+[A-Z][\w-]*){0,2})/.exec(raw);
  if (font && font[1].length >= 2 && font[1].length <= 40) put("captions.font", font[1], font.index, font.index + font[0].length);
  // A narrator's voice by its name ("com a voz da Ana", "narrated by Liam"): only voices the person has.
  for (const v of o.voices ?? []) {
    const name = fold(v.name.trim()).split(/[\s(-]/)[0];
    if (name.length < 3 || !/^[a-z0-9]+$/.test(name)) continue;
    const m = new RegExp(String.raw`\b(?:voz|voice|narrad\w*|narrated|narration|locuc\w*|locut\w*|narrador\w*)(?: \w+){0,2}? (?:da|do|de|of|by|por|com|with)?\s*${name}\b|\b${name}(?:'s)? (?:voice|narrando|narrating|narra)\b`).exec(f);
    if (m) {
      put("narration.voice", v.id, m.index, m.index + m[0].length);
      put("narration.on", "yes", m.index, m.index + m[0].length);
      break;
    }
  }
  const rules = (list: Rule[], over: string) => {
    for (const [field, value, re] of list) {
      if (out.has(field)) continue;
      const m = re.exec(over);
      if (m) put(field, value, m.index, m.index + m[0].length);
    }
  };
  rules(RULES, f);
  rules(ZH, raw);
  // Chinese lengths: "45秒", "1分钟".
  if (!out.has("text.target")) {
    const zs = /(\d+)\s*秒/.exec(raw) ?? null;
    const zm = /(\d+)\s*分钟/.exec(raw) ?? null;
    const s = zm ? Number(zm[1]) * 60 + (zs && zs.index > zm.index ? Number(zs[1]) : 0) : zs ? Number(zs[1]) : 0;
    const m = zm ?? zs;
    if (m && s >= 3 && s <= 7200) {
      put("text.target", String(s), m.index, m.index + m[0].length);
      put("duration", durationBucket(s), m.index, m.index + m[0].length);
    }
  }
  return [...out.values()];
}
