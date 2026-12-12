import type { Msgs } from "./types.js";

/** "Remove background": the inspector, the server's jobs and the model's errors. */
export default {
  "cutout.noModel": { en: "The background removal model (MODNet) is missing. Install ChrisCut again.", pt: "O modelo de remoção de fundo (MODNet) não foi encontrado. Reinstale o ChrisCut.", es: "Falta el modelo para quitar el fondo (MODNet). Vuelve a instalar ChrisCut.", zh: "缺少背景移除模型（MODNet）。请重新安装 ChrisCut。" },
  "cutout.noRuntime": { en: "Could not start the background removal model: {message}", pt: "Não deu para iniciar o modelo de remoção de fundo: {message}", es: "No se pudo iniciar el modelo para quitar el fondo: {message}", zh: "无法启动背景移除模型：{message}" },
  "cutout.noFrames": { en: "No picture to work on in this part of the video.", pt: "Não há imagem para recortar neste trecho do vídeo.", es: "No hay imagen que recortar en este tramo del video.", zh: "视频的这一段没有可处理的画面。" },
  "cutout.job": { en: "Remove background: {label}", pt: "Remover fundo: {label}", es: "Quitar fondo: {label}", zh: "移除背景：{label}" },
  "cutout.noClip": { en: "This clip does not remove its background.", pt: "Este clipe não está removendo o fundo.", es: "Este clip no está quitando el fondo.", zh: "此片段未启用移除背景。" },
  "renderSrv.stageCutout": { en: "removing backgrounds", pt: "removendo fundos", es: "quitando fondos", zh: "正在移除背景" },
  "cutout.title": { en: "Remove background", pt: "Remover fundo", es: "Quitar fondo", zh: "移除背景" },
  "cutout.tip": { en: "A small AI model on this computer finds the person in every frame (or in the photo) and makes everything around them transparent: the tracks below (or the blurred backdrop) show through. Works best with one or a few people in front of the camera. Free and offline; the original file is not changed.", pt: "Um pequeno modelo de IA neste computador encontra a pessoa em cada quadro (ou na foto) e deixa tudo em volta transparente: as trilhas de baixo (ou o fundo desfocado) aparecem. Funciona melhor com uma ou poucas pessoas na frente da câmera. Grátis e offline; o arquivo original não muda.", es: "Un pequeño modelo de IA en este equipo encuentra a la persona en cada fotograma (o en la foto) y deja todo lo de alrededor transparente: se ven las pistas de abajo (o el fondo desenfocado). Funciona mejor con una o pocas personas frente a la cámara. Gratis y sin conexión; el archivo original no cambia.", zh: "本机上的小型 AI 模型会在每一帧（或照片）中找到人物，并让周围全部变为透明：下方轨道（或模糊背景）会显示出来。画面前只有一个或少数几个人时效果最好。免费、离线；原始文件不会改变。" },
  "cutout.working": { en: "Finding the person… {pct}% (the original plays meanwhile)", pt: "Recortando a pessoa… {pct}% (enquanto isso toca o original)", es: "Recortando a la persona… {pct}% (mientras tanto se ve el original)", zh: "正在抠出人物……{pct}%（期间播放原始画面）" },
  "cutout.workingPhoto": { en: "Finding the person… {pct}% (the photo shows as it is meanwhile)", pt: "Recortando a pessoa… {pct}% (enquanto isso aparece a foto como está)", es: "Recortando a la persona… {pct}% (mientras tanto se ve la foto tal cual)", zh: "正在抠出人物……{pct}%（期间显示原始照片）" },
  "cutout.savePng": { en: "Save PNG without background", pt: "Salvar PNG sem fundo", es: "Guardar PNG sin fondo", zh: "保存无背景 PNG" },
  "cutout.pngName": { en: "{name} (no background).png", pt: "{name} (sem fundo).png", es: "{name} (sin fondo).png", zh: "{name}（无背景）.png" },
  "cutout.ready": { en: "Background removed in the preview and the export.", pt: "Fundo removido na prévia e na exportação.", es: "Fondo quitado en la vista previa y la exportación.", zh: "已在预览和导出中移除背景。" },
  "cutout.failed": { en: "Could not remove the background: {message}", pt: "Não deu para remover o fundo: {message}", es: "No se pudo quitar el fondo: {message}", zh: "无法移除背景：{message}" },
  "cutout.on": { en: "Remove the background around the person", pt: "Remover o fundo em volta da pessoa", es: "Quitar el fondo alrededor de la persona", zh: "移除人物周围的背景" },
  "cutout.retry": { en: "Try again", pt: "Tentar de novo", es: "Intentar de nuevo", zh: "重试" },
  "cutout.hint": { en: "Tip: turn on the blurred backdrop for a portrait look, or put a video or image on the track below.", pt: "Dica: ligue o fundo desfocado para um efeito retrato, ou coloque um vídeo ou imagem na trilha de baixo.", es: "Consejo: activa el fondo desenfocado para un efecto retrato, o pon un video o imagen en la pista de abajo.", zh: "提示：开启模糊背景可获得人像效果，或在下方轨道放置视频或图片。" },
} satisfies Msgs;
