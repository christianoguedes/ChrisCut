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
  // ----- shift (src/server/shift.ts)
  "shift.toolLater": { en: "Moved everything from {from} s on {by} s later", pt: "Moveu tudo a partir de {from} s em {by} s para frente", es: "Movió todo desde {from} s {by} s hacia adelante", zh: "将 {from} 秒之后的全部内容后移 {by} 秒" },
  "shift.toolEarlier": { en: "Moved everything from {from} s on {by} s earlier", pt: "Moveu tudo a partir de {from} s em {by} s para trás", es: "Movió todo desde {from} s {by} s hacia atrás", zh: "将 {from} 秒之后的全部内容前移 {by} 秒" },
  // ----- level volume (src/server/loudness.ts)
  "level.toolOn": { en: "Levelled the volume of the clips", pt: "Nivelou o volume dos clipes", es: "Niveló el volumen de los clips", zh: "已统一片段音量" },
  "level.toolOff": { en: "Turned the volume levelling off", pt: "Desligou o nivelamento de volume", es: "Desactivó la nivelación de volumen", zh: "已关闭音量统一" },
  // ----- a render's state and its link in Drive (src/server/render-share.ts)
  "renderShare.toolStatus": { en: "Checked the render", pt: "Conferiu o render", es: "Revisó el render", zh: "查看了渲染" },
  "renderShare.toolSend": { en: "Sent {name} to Google Drive", pt: "Enviou {name} ao Google Drive", es: "Envió {name} a Google Drive", zh: "已将 {name} 发送到 Google 云端硬盘" },
  "renderShare.theRender": { en: "the render", pt: "o render", es: "el render", zh: "渲染文件" },
  "renderShare.uploadJob": { en: "Google Drive: {name}", pt: "Google Drive: {name}", es: "Google Drive: {name}", zh: "Google 云端硬盘：{name}" },
  // ----- beats (src/server/beats.ts)
  "beats.toolFind": { en: "Found the beats of {name}", pt: "Achou as batidas de {name}", es: "Encontró los pulsos de {name}", zh: "找出了 {name} 的节拍" },
  // ----- the record of edits (src/server/edit-digest.ts)
  "edits.toolList": { en: "Looked at your recent edits", pt: "Consultou suas edições recentes", es: "Consultó tus ediciones recientes", zh: "查看了你最近的剪辑" },
  "edits.toolRead": { en: "Read the record of “{title}”", pt: "Leu o registro de “{title}”", es: "Leyó el registro de “{title}”", zh: "读取了“{title}”的记录" },
  "edits.toolReadAny": { en: "Read the record of an edit", pt: "Leu o registro de uma edição", es: "Leyó el registro de una edición", zh: "读取了一个剪辑的记录" },
  "edits.forgotEdit": { en: "Forgot the edit “{title}”", pt: "Esqueceu a edição “{title}”", es: "Olvidó la edición “{title}”", zh: "忘记了剪辑“{title}”" },
  "edits.forgotStyle": { en: "Stopped suggesting “{value}” for {field}", pt: "Parou de sugerir “{value}” para {field}", es: "Dejó de sugerir “{value}” para {field}", zh: "不再为{field}建议“{value}”" },
} satisfies Msgs;
