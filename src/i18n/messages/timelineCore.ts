import type { Msgs } from "./types.js";

export default {
  "timelineCore.noInfo": { en: "no media info for asset \"{id}\"", pt: "no media info for asset \"{id}\"", es: "no hay información del medio para el asset \"{id}\"", zh: "素材“{id}”没有媒体信息" },
  "timelineCore.unavailable": { en: "clip \"{clip}\": file of \"{asset}\" not available — left out", pt: "clip \"{clip}\": file of \"{asset}\" not available — left out", es: "clip \"{clip}\": el archivo de \"{asset}\" no está disponible; se omitió", zh: "片段“{clip}”：“{asset}”的文件不可用，已略过" },
  "timelineCore.trimmed": { en: "clip \"{clip}\": asks for {want}s but \"{asset}\" is only {len}s long — trimmed", pt: "clip \"{clip}\": asks for {want}s but \"{asset}\" is only {len}s long — trimmed", es: "clip \"{clip}\": pide {want}s pero \"{asset}\" solo dura {len}s; se recortó", zh: "片段“{clip}”：需要 {want} 秒，但“{asset}”只有 {len} 秒，已裁剪" },
  "timelineCore.empty": { en: "clip \"{clip}\": empty after trimming — skipped", pt: "clip \"{clip}\": empty after trimming — skipped", es: "clip \"{clip}\": vacío después de recortar; se omitió", zh: "片段“{clip}”：裁剪后为空，已略过" },
  "timelineCore.emptyProject": { en: "the project is empty (duration 0)", pt: "o projeto está vazio (duração 0)", es: "el proyecto está vacío (duración 0)", zh: "项目为空（时长为 0）" },
  "timelineCore.noHandles": { en: "dissolve between \"{a}\" and \"{b}\": no extra footage around the cut — skipped", pt: "dissolve between \"{a}\" and \"{b}\": no extra footage around the cut — skipped", es: "disolvencia entre \"{a}\" y \"{b}\": no hay material extra alrededor del corte; se omitió", zh: "“{a}”和“{b}”之间的叠化：剪辑点前后没有多余素材，已略过" },
  "timelineCore.shortHandles": { en: "dissolve between \"{a}\" and \"{b}\": only {len}s of extra footage — shortened", pt: "dissolve between \"{a}\" and \"{b}\": only {len}s of extra footage — shortened", es: "disolvencia entre \"{a}\" y \"{b}\": solo hay {len}s de material extra; se acortó", zh: "“{a}”和“{b}”之间的叠化：只有 {len} 秒多余素材，已缩短" },
} satisfies Msgs;
