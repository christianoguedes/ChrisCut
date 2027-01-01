/**
 * Names of the folders and files ChrisCut creates on disk, in the language of
 * the app. A new one is named in the current language; an existing one is
 * found in any language (a project made in Portuguese opens the same in
 * English), see src/server/localized-paths.ts. Pure: the interface uses it too.
 */
import { getLocale, LOCALES, type Locale } from "../i18n/index.js";

export type FolderKind = "animations" | "attachments" | "resources" | "transitions" | "logos" | "bumpers" | "music" | "soundEffects" | "memory" | "transcripts" | "subtitles" | "captions" | "narration" | "visualLog" | "autoEdit" | "footageIndex" | "meaningIndex" | "screenText" | "frameShot" | "frameShotMarked" | "stills" | "renderDraft" | "luts";

/** Every name per language. The first is today's; older spellings follow (still found when opening). */
const NAMES: Record<FolderKind, Record<Locale, string[]>> = {
  animations: { "en-US": ["animations"], "pt-BR": ["animacoes", "animações"], es: ["animaciones"], "zh-CN": ["动画"] },
  attachments: { "en-US": ["attachments"], "pt-BR": ["anexos"], es: ["adjuntos"], "zh-CN": ["附件"] },
  resources: { "en-US": ["Resources"], "pt-BR": ["Recursos"], es: ["Recursos"], "zh-CN": ["素材"] },
  transitions: { "en-US": ["Transitions"], "pt-BR": ["Transições"], es: ["Transiciones"], "zh-CN": ["转场"] },
  logos: { "en-US": ["Logos"], "pt-BR": ["Logos"], es: ["Logos"], "zh-CN": ["标志"] },
  bumpers: { "en-US": ["Bumpers"], "pt-BR": ["Vinhetas"], es: ["Cortinillas"], "zh-CN": ["片头片尾"] },
  music: { "en-US": ["Music"], "pt-BR": ["Músicas"], es: ["Música"], "zh-CN": ["音乐"] },
  /** In the resources folder: sound effects, downloaded from the free catalog or made to order. */
  soundEffects: { "en-US": ["Sound effects"], "pt-BR": ["Efeitos sonoros"], es: ["Efectos de sonido"], "zh-CN": ["音效"] },
  memory: { "en-US": ["memory.md"], "pt-BR": ["memoria.md"], es: ["memoria.md"], "zh-CN": ["记忆.md"] },
  subtitles: { "en-US": ["subtitles"], "pt-BR": ["legendas"], es: ["subtitulos"], "zh-CN": ["字幕"] },
  /** Inside the animations folder: the caption animations made by the assistant (subtitles.style.custom). */
  captions: { "en-US": ["captions"], "pt-BR": ["legendas"], es: ["subtitulos"], "zh-CN": ["字幕动画"] },
  /** In the project folder: the audio files of the narrations the assistant generates (text to speech). */
  narration: { "en-US": ["narration"], "pt-BR": ["narracao"], es: ["narracion"], "zh-CN": ["旁白"] },
  transcripts: { "en-US": ["transcripts"], "pt-BR": ["transcricoes"], es: ["transcripciones"], "zh-CN": ["转录"] },
  /** Inside .chris-cache: the visual logs (what is seen in each file) and their contact sheets. */
  visualLog: { "en-US": ["visual-log"], "pt-BR": ["decupagem"], es: ["minutado"], "zh-CN": ["画面记录"] },
  /** Inside the cache folder: the checkpoint of the last auto edit ("Undo auto edit") and its run. */
  autoEdit: { "en-US": ["auto-edit"], "pt-BR": ["auto-edicao"], es: ["auto-edicion"], "zh-CN": ["自动剪辑"] },
  /** Inside the cache folder: the footage search's index of each media file (src/server/footage-index.ts). */
  footageIndex: { "en-US": ["footage-index"], "pt-BR": ["indice-de-imagens"], es: ["indice-de-imagenes"], "zh-CN": ["画面索引"] },
  /** Inside the cache folder: the passages of each transcript read for the search by meaning (src/server/meaning-index.ts). */
  meaningIndex: { "en-US": ["meaning-index"], "pt-BR": ["indice-de-significado"], es: ["indice-de-significado"], "zh-CN": ["语义索引"] },
  screenText: { "en-US": ["screen-text"], "pt-BR": ["texto-na-tela"], es: ["texto-en-pantalla"], "zh-CN": ["屏幕文字"] },
  /** In the attachments folder: the stem of a frame of the edit the person marked for the assistant (frame markup). */
  frameShot: { "en-US": ["frame"], "pt-BR": ["quadro"], es: ["fotograma"], "zh-CN": ["帧"] },
  /** Suffix of the same picture with the marks drawn on it. */
  frameShotMarked: { "en-US": ["marked"], "pt-BR": ["marcado"], es: ["marcado"], "zh-CN": ["标注"] },
  /** In the project folder: the stills of "Freeze frame" (PNG of a video's frame at its full size; project content, not cache). */
  stills: { "en-US": ["stills"], "pt-BR": ["quadros"], es: ["fotogramas"], "zh-CN": ["定格"] },
  /** The end of a draft render's file name: "<project name> - draft.mp4" (the name the render window suggests). */
  renderDraft: { "en-US": ["draft"], "pt-BR": ["rascunho"], es: ["borrador"], "zh-CN": ["草稿"] },
  /** In the project folder: the LUT files (.cube) chosen for the clips' colour (project content, not cache). */
  luts: { "en-US": ["luts"], "pt-BR": ["luts"], es: ["luts"], "zh-CN": ["LUT"] },
};

/** The name a new folder (or file) of this kind gets, in the app's language (or the one given). */
export function folderName(kind: FolderKind, locale: Locale = getLocale()): string {
  return NAMES[kind][locale][0];
}

/** Every name of this kind: the app's language first, then the others (no repeats). */
export function folderNames(kind: FolderKind, locale: Locale = getLocale()): string[] {
  const order = [locale, ...LOCALES.map((l) => l.id).filter((l) => l !== locale)];
  return [...new Set(order.flatMap((l) => NAMES[kind][l]))];
}

/** Is this a name of that kind, in any language? (Case and accents as written on disk.) */
export function isFolderName(kind: FolderKind, name: string): boolean {
  return folderNames(kind).some((n) => n.normalize("NFC").toLowerCase() === name.normalize("NFC").toLowerCase());
}
