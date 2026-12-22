/**
 * The edit digest's own wording when no model writes it (src/core/edit-digest.ts
 * `factsSummary`), and the render dialog's line about it.
 */
import type { Msgs } from "./types.js";

export default {
  "editDigest.kind.talk": { en: "Talking video", pt: "Vídeo de fala", es: "Video hablado", zh: "口播视频" },
  "editDigest.kind.footage": { en: "Footage video", pt: "Vídeo de imagens", es: "Video de imágenes", zh: "素材视频" },
  "editDigest.kind.animated": { en: "Animated video", pt: "Vídeo animado", es: "Video animado", zh: "动画视频" },
  "editDigest.seconds": { en: "{n} s", pt: "{n} s", es: "{n} s", zh: "{n} 秒" },
  "editDigest.min": { en: "{m} min", pt: "{m} min", es: "{m} min", zh: "{m} 分钟" },
  "editDigest.minSec": { en: "{m} min {s} s", pt: "{m} min {s} s", es: "{m} min {s} s", zh: "{m} 分 {s} 秒" },
  "editDigest.captions1": { en: "one-line captions ({animation})", pt: "legenda em uma linha ({animation})", es: "subtítulos en una línea ({animation})", zh: "单行字幕（{animation}）" },
  "editDigest.captions2": { en: "two-line captions ({animation})", pt: "legenda em duas linhas ({animation})", es: "subtítulos en dos líneas ({animation})", zh: "双行字幕（{animation}）" },
  "editDigest.captionsWord": { en: "one word at a time captions ({animation})", pt: "legenda palavra por palavra ({animation})", es: "subtítulos palabra por palabra ({animation})", zh: "逐词字幕（{animation}）" },
  "editDigest.music": { en: "music", pt: "música", es: "música", zh: "音乐" },
  "editDigest.musicUnder": { en: "music under the voice", pt: "música sob a voz", es: "música bajo la voz", zh: "人声下的背景音乐" },
  "editDigest.narration": { en: "narration", pt: "narração", es: "narración", zh: "旁白" },
  "editDigest.followSpeaker": { en: "camera follows who speaks", pt: "câmera segue quem fala", es: "la cámara sigue a quien habla", zh: "镜头跟随说话的人" },
  "editDigest.followPerson": { en: "camera follows a person", pt: "câmera segue uma pessoa", es: "la cámara sigue a una persona", zh: "镜头跟随一个人" },
  "editDigest.animations.one": { en: "{n} animation", pt: "{n} animação", es: "{n} animación", zh: "{n} 个动画" },
  "editDigest.animations.other": { en: "{n} animations", pt: "{n} animações", es: "{n} animaciones", zh: "{n} 个动画" },
  "editDigest.overlays.one": { en: "{n} overlay", pt: "{n} sobreposição", es: "{n} superposición", zh: "{n} 个叠加层" },
  "editDigest.overlays.other": { en: "{n} overlays", pt: "{n} sobreposições", es: "{n} superposiciones", zh: "{n} 个叠加层" },
  "editDigest.sentence": { en: "{kind} of {length} in {aspect}.", pt: "{kind} de {length} em {aspect}.", es: "{kind} de {length} en {aspect}.", zh: "{aspect} 的{kind}，时长 {length}。" },
  "editDigest.with": { en: "With {list}.", pt: "Com {list}.", es: "Con {list}.", zh: "包含{list}。" },
} satisfies Msgs;
