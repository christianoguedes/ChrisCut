import type { Msgs } from "./types.js";

export default {
  "transcriptCore.notAv": { en: "the asset \"{assetId}\" is neither a video nor an audio file", pt: "o asset \"{assetId}\" não é um vídeo nem um áudio", es: "el asset \"{assetId}\" no es un video ni un audio", zh: "素材“{assetId}”既不是视频也不是音频" },
  "transcriptCore.nothingLeft": { en: "nothing of the video is left after the cuts", pt: "nada sobra do vídeo depois dos cortes", es: "no queda nada del video después de los cortes", zh: "剪辑后视频没有剩余内容" },
  "transcriptCore.video": { en: "Video", pt: "Vídeo", es: "Video", zh: "视频" },
} satisfies Msgs;
