import type { Msgs } from "./types.js";

/** Visual log ("decupagem"): what is seen in each file, for the assistant. Server errors, the library's mark and menu, the dialog and Settings. */
export default {
  "visualLog.noAsset": { en: "This file is not in the project ({assetId}).", pt: "Este arquivo não está no projeto ({assetId}).", es: "Este archivo no está en el proyecto ({assetId}).", zh: "此文件不在项目中（{assetId}）。" },
  "visualLog.notVisual": { en: "Only videos and images have a visual log.", pt: "Só vídeos e imagens têm decupagem.", es: "Solo los videos y las imágenes tienen minutado.", zh: "只有视频和图片才有画面记录。" },
  "visualLog.none": { en: "This file has no visual log yet.", pt: "Este arquivo ainda não tem decupagem.", es: "Este archivo aún no tiene minutado.", zh: "此文件还没有画面记录。" },
  "visualLog.noAssistant": { en: "No assistant is signed in to describe the footage: sign in in Settings.", pt: "Nenhum assistente conectado para descrever as imagens: conecte um em Configurações.", es: "No hay ningún asistente conectado para describir las imágenes: conecta uno en Configuración.", zh: "没有已登录的助手来描述画面：请在设置中登录。" },
  "visualLog.noImages": { en: "{name} does not accept images here: ask for the visual log in the chat, or use another assistant.", pt: "{name} não aceita imagens aqui: peça a decupagem no chat ou use outro assistente.", es: "{name} no acepta imágenes aquí: pide el minutado en el chat o usa otro asistente.", zh: "{name} 在这里不接受图片：请在聊天中请求画面记录，或使用其他助手。" },
  "visualLog.noPicture": { en: "No picture could be read from this file.", pt: "Não foi possível ler nenhuma imagem deste arquivo.", es: "No se pudo leer ninguna imagen de este archivo.", zh: "无法从此文件读取任何画面。" },
  "visualLog.badAnswer": { en: "The assistant's answer could not be used ({detail}).", pt: "Não deu para usar a resposta do assistente ({detail}).", es: "No se pudo usar la respuesta del asistente ({detail}).", zh: "无法使用助手的回答（{detail}）。" },
  "visualLog.aiError": { en: "The assistant could not describe this file.", pt: "O assistente não conseguiu descrever este arquivo.", es: "El asistente no pudo describir este archivo.", zh: "助手无法描述此文件。" },
  "visualLog.job": { en: "Visual log: {label}", pt: "Decupagem: {label}", es: "Minutado: {label}", zh: "画面记录：{label}" },
  // ----- what the chat shows while a tool runs
  "visualLog.toolMake": { en: "Preparing the visual log of {name}", pt: "Preparando a decupagem de {name}", es: "Preparando el minutado de {name}", zh: "正在准备 {name} 的画面记录" },
  "visualLog.toolSave": { en: "Saving the visual log of {name}", pt: "Salvando a decupagem de {name}", es: "Guardando el minutado de {name}", zh: "正在保存 {name} 的画面记录" },
  "visualLog.toolRead": { en: "Reading the visual log of {name}", pt: "Lendo a decupagem de {name}", es: "Leyendo el minutado de {name}", zh: "正在读取 {name} 的画面记录" },
  "visualLog.toolReadAll": { en: "Reading the visual logs", pt: "Lendo as decupagens", es: "Leyendo los minutados", zh: "正在读取画面记录" },
  // ----- the library's mark and menu, the dialog (web/src/ui/visual-log.ts)
  "visualLog.title": { en: "Visual log", pt: "Decupagem", es: "Minutado", zh: "画面记录" },
  "visualLog.menuOpen": { en: "Open visual log", pt: "Abrir decupagem", es: "Abrir minutado", zh: "打开画面记录" },
  "visualLog.menuMake": { en: "Make visual log", pt: "Fazer decupagem", es: "Hacer minutado", zh: "生成画面记录" },
  "visualLog.menuRedo": { en: "Make visual log again", pt: "Refazer decupagem", es: "Rehacer minutado", zh: "重新生成画面记录" },
  "visualLog.markReady.one": { en: "Visual log: {n} scene\nClick to open", pt: "Decupagem: {n} cena\nClique para abrir", es: "Minutado: {n} escena\nHaz clic para abrir", zh: "画面记录：{n} 个场景\n点击打开" },
  "visualLog.markReady.other": { en: "Visual log: {n} scenes\nClick to open", pt: "Decupagem: {n} cenas\nClique para abrir", es: "Minutado: {n} escenas\nHaz clic para abrir", zh: "画面记录：{n} 个场景\n点击打开" },
  "visualLog.markQueued": { en: "Visual log: waiting its turn", pt: "Decupagem: aguardando a vez", es: "Minutado: esperando su turno", zh: "画面记录：排队中" },
  "visualLog.markRunning": { en: "Making the visual log: {pct}%", pt: "Fazendo a decupagem: {pct}%", es: "Haciendo el minutado: {pct}%", zh: "正在生成画面记录：{pct}%" },
  "visualLog.markError": { en: "The visual log failed: {error}\nRight click to try again", pt: "A decupagem falhou: {error}\nClique com o botão direito para tentar de novo", es: "El minutado falló: {error}\nHaz clic derecho para intentarlo de nuevo", zh: "画面记录失败：{error}\n右键单击以重试" },
  "visualLog.summary": { en: "Summary", pt: "Resumo", es: "Resumen", zh: "摘要" },
  "visualLog.madeBy": { en: "What is seen in this file, described by {by} on {date}. The assistant reads it to edit by what is on screen.", pt: "O que se vê neste arquivo, descrito por {by} em {date}. O assistente lê isto para editar pelo que aparece na tela.", es: "Lo que se ve en este archivo, descrito por {by} el {date}. El asistente lo lee para editar según lo que aparece en pantalla.", zh: "此文件中看到的内容，由 {by} 于 {date} 描述。助手会阅读它，以便根据画面内容进行剪辑。" },
  "visualLog.seek": { en: "Go to this scene", pt: "Ir para esta cena", es: "Ir a esta escena", zh: "跳转到此场景" },
  // ----- Settings
  "visualLog.auto": { en: "Visual log of the media on the timeline", pt: "Decupagem das mídias na linha do tempo", es: "Minutado de los medios en la línea de tiempo", zh: "为时间线上的素材生成画面记录" },
  "visualLog.autoTip": { en: "In the background, the assistant describes what is seen in the videos and images on the timeline, so it can edit by what is on screen.\nFrames of those files are sent to the AI provider of the assistant in use.", pt: "Em segundo plano, o assistente descreve o que se vê nos vídeos e imagens da linha do tempo, para poder editar pelo que aparece na tela.\nQuadros desses arquivos são enviados ao provedor de IA do assistente em uso.", es: "En segundo plano, el asistente describe lo que se ve en los videos e imágenes de la línea de tiempo, para poder editar según lo que aparece en pantalla.\nSe envían fotogramas de esos archivos al proveedor de IA del asistente en uso.", zh: "助手会在后台描述时间线上视频和图片中看到的内容，以便根据画面内容进行剪辑。\n这些文件的画面帧会发送给所用助手的 AI 提供商。" },
} satisfies Msgs;
