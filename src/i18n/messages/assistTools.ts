import type { Msgs } from "./types.js";

/** The assistant's tools for capabilities, narration and beats: what the chat shows while one runs, and narration's names. */
export default {
  // ----- the capability catalog (src/server/capabilities.ts)
  "cap.toolGet": { en: "Checked what the editor can do here", pt: "Conferiu o que o editor pode fazer aqui", es: "Revisó lo que el editor puede hacer aquí", zh: "查看了编辑器在此可以做什么" },
  // ----- narration (src/server/narration.ts)
  "narration.track": { en: "Narration", pt: "Narração", es: "Narración", zh: "旁白" },
  "narration.toolEstimate": { en: "Estimated the narration (about {seconds} s)", pt: "Estimou a narração (cerca de {seconds} s)", es: "Estimó la narración (unos {seconds} s)", zh: "估算了旁白（约 {seconds} 秒）" },
  "narration.toolGenerate": { en: "Narrated “{short}”", pt: "Narrou “{short}”", es: "Narró “{short}”", zh: "生成了旁白“{short}”" },
  // ----- freeze frame (src/server/freeze-frame.ts)
  "freeze.tool": { en: "Froze the frame at {time} s", pt: "Congelou o quadro em {time} s", es: "Congeló el fotograma en {time} s", zh: "在 {time} 秒处定格了画面" },
  // ----- beats (src/server/beats.ts)
  "beats.toolFind": { en: "Found the beats of {name}", pt: "Achou as batidas de {name}", es: "Encontró los pulsos de {name}", zh: "找出了 {name} 的节拍" },
} satisfies Msgs;
