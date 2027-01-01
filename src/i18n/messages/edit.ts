import type { Msgs } from "./types.js";

export default {
  "edit.noClip": { en: "clip \"{id}\" does not exist", pt: "clip \"{id}\" não existe", es: "el clip \"{id}\" no existe", zh: "片段“{id}”不存在" },
  "edit.speedVideoOnly": { en: "Speed does not apply to images", pt: "A velocidade não vale para imagens", es: "La velocidad no se aplica a las imágenes", zh: "速度不适用于图片" },
  "renderSrv.stageReverse": { en: "reversing clips", pt: "invertendo clipes", es: "invirtiendo clips", zh: "正在倒放片段" },
  "edit.reverseVideoOnly": { en: "Only video clips play in reverse", pt: "Só clipes de vídeo tocam ao contrário", es: "Solo los clips de vídeo se reproducen al revés", zh: "只有视频片段可以倒放" },
  "edit.noAsset": { en: "asset \"{assetId}\" does not exist", pt: "asset \"{assetId}\" não existe", es: "el asset \"{assetId}\" no existe", zh: "素材“{assetId}”不存在" },
  "edit.trackN": { en: "Track {n}", pt: "Trilha {n}", es: "Pista {n}", zh: "轨道 {n}" },
  "edit.trackBase": { en: "Base", pt: "Base", es: "Base", zh: "底层" },
  "edit.trackMiddle": { en: "Middle", pt: "Meio", es: "Medio", zh: "中层" },
  "edit.trackTop": { en: "Top", pt: "Topo", es: "Arriba", zh: "顶层" },
  "edit.noTrackId": { en: "track \"{id}\" does not exist", pt: "trilha \"{id}\" não existe", es: "la pista \"{id}\" no existe", zh: "轨道“{id}”不存在" },
  "edit.noCaption": { en: "caption {index} does not exist", pt: "legenda {index} não existe", es: "el subtítulo {index} no existe", zh: "字幕 {index} 不存在" },
  "edit.newCaption": { en: "New caption", pt: "Nova legenda", es: "Nuevo subtítulo", zh: "新字幕" },
} satisfies Msgs;
