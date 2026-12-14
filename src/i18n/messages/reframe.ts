import type { Msgs } from "./types.js";

/** Auto reframe ("Enquadramento automático"): the detector model, the analysis, the dialog, the inspector and Settings. */
export default {
  "reframe.downloadFailed": { en: "the auto reframe model could not be downloaded (HTTP {status})", pt: "não foi possível baixar o modelo de enquadramento automático (HTTP {status})", es: "no se pudo descargar el modelo de encuadre automático (HTTP {status})", zh: "无法下载自动构图模型（HTTP {status}）" },
  "reframe.badChecksum": { en: "the downloaded auto reframe model is damaged (checksum does not match): download it again", pt: "o modelo de enquadramento automático baixado está corrompido (checksum não confere): baixe de novo", es: "el modelo de encuadre automático descargado está dañado (la suma de verificación no coincide): descárgalo de nuevo", zh: "下载的自动构图模型已损坏（校验和不匹配）：请重新下载" },
  "reframe.modelMissing": { en: "The auto reframe model is not downloaded: download it in Settings.", pt: "O modelo de enquadramento automático não foi baixado: baixe em Configurações.", es: "El modelo de encuadre automático no está descargado: descárgalo en Configuración.", zh: "尚未下载自动构图模型：请在设置中下载。" },
} satisfies Msgs;
