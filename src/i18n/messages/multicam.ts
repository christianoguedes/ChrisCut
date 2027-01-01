import type { Msgs } from "./types.js";

/** Automatic multicamera (src/core/multicam.ts, src/server/multicam.ts, web/src/ui/multicam-dialog.ts). */
export default {
  "multicam.track": { en: "Multicam", pt: "Multicâmera", es: "Multicámara", zh: "多机位" },
  "multicam.noSet": { en: "This multicam set no longer exists.", pt: "Este conjunto multicâmera não existe mais.", es: "Este conjunto multicámara ya no existe.", zh: "该多机位组已不存在。" },
  "multicam.notInSet": { en: "That file is not a camera of this multicam set.", pt: "Esse arquivo não é uma câmera deste conjunto multicâmera.", es: "Ese archivo no es una cámara de este conjunto multicámara.", zh: "该文件不是这个多机位组中的机位。" },
  "multicam.needTwo": { en: "Choose at least two files recorded at the same time.", pt: "Escolha pelo menos dois arquivos gravados ao mesmo tempo.", es: "Elige al menos dos archivos grabados al mismo tiempo.", zh: "请至少选择两个同时录制的文件。" },
  "multicam.tooMany": { en: "At most {max} files in one multicam.", pt: "No máximo {max} arquivos em um multicâmera.", es: "Como máximo {max} archivos en un multicámara.", zh: "一个多机位组最多 {max} 个文件。" },
  "multicam.badFile": { en: "“{name}” is not a video or sound file of this project.", pt: "“{name}” não é um vídeo nem um arquivo de som deste projeto.", es: "“{name}” no es un video ni un archivo de sonido de este proyecto.", zh: "“{name}”不是本项目中的视频或音频文件。" },
  "multicam.noSound": { en: "“{name}” has no sound, so it cannot be lined up with the others.", pt: "“{name}” não tem som, então não dá para alinhar com os outros.", es: "“{name}” no tiene sonido, así que no se puede alinear con los demás.", zh: "“{name}”没有声音，无法与其他文件对齐。" },
  "multicam.needVideo": { en: "Choose at least one video.", pt: "Escolha pelo menos um vídeo.", es: "Elige al menos un video.", zh: "请至少选择一个视频。" },
  "multicam.soundNotChosen": { en: "The sound must be one of the chosen files.", pt: "O som precisa ser um dos arquivos escolhidos.", es: "El sonido debe ser uno de los archivos elegidos.", zh: "声音必须来自所选文件之一。" },
  "multicam.canceled": { en: "The multicam analysis did not finish.", pt: "A análise do multicâmera não terminou.", es: "El análisis del multicámara no terminó.", zh: "多机位分析未完成。" },
  "multicam.noPerson": { en: "Nobody called “{name}” speaks in the transcript.", pt: "Ninguém chamado “{name}” fala na transcrição.", es: "Nadie llamado “{name}” habla en la transcripción.", zh: "转录中没有名为“{name}”的说话人。" },
  "multicam.badRange": { en: "The stretch must end after it starts.", pt: "O trecho precisa terminar depois de começar.", es: "El tramo debe terminar después de empezar.", zh: "片段的结束时间必须晚于开始时间。" },
  "multicam.nothingThere": { en: "The sound file of this multicam does not play in that stretch.", pt: "O arquivo de som deste multicâmera não toca nesse trecho.", es: "El archivo de sonido de este multicámara no suena en ese tramo.", zh: "该多机位组的声音文件不在这个片段中播放。" },
  "multicam.toolMulticam": { en: "Made the multicam edit", pt: "Montou o multicâmera", es: "Montó el multicámara", zh: "完成了多机位剪辑" },
  "multicam.toolSwitch": { en: "Switched the camera", pt: "Trocou a câmera", es: "Cambió la cámara", zh: "切换了机位" },
  "multicam.job": { en: "Multicam: {label}", pt: "Multicâmera: {label}", es: "Multicámara: {label}", zh: "多机位：{label}" },
} satisfies Msgs;
