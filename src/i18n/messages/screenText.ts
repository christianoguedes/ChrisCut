import type { Msgs } from "./types.js";

/** The text on screen: the reading model, its offer in the search field, the background lane, the cache, the visual log. */
export default {
  "screenText.title": { en: "Read the text on screen", pt: "Ler o texto na tela", es: "Leer el texto en pantalla", zh: "读取屏幕上的文字" },
  "screenText.onboardingTip": {
    en: "Reads titles, captions, signs and name tags in your videos, so a search finds them and the assistant knows what is written. Runs on this computer; nothing is sent anywhere.",
    pt: "Lê títulos, legendas, placas e nomes nos seus vídeos, para a busca achar e o assistente saber o que está escrito. Roda neste computador; nada é enviado.",
    es: "Lee títulos, subtítulos, carteles y nombres en tus videos, para que la búsqueda los encuentre y el asistente sepa qué está escrito. Se ejecuta en esta computadora; no se envía nada.",
    zh: "读取视频中的标题、字幕、标牌和名牌，让搜索能找到它们，助手也知道画面上写了什么。在本机运行，不会发送任何内容。",
  },
  "screenText.onScreen": { en: "Found in the text on screen", pt: "Encontrado no texto da tela", es: "Encontrado en el texto en pantalla", zh: "在屏幕文字中找到" },
  "screenText.offer": { en: "Search the text on screen: download the model, {size}", pt: "Buscar no texto da tela: baixar o modelo, {size}", es: "Buscar en el texto en pantalla: descargar el modelo, {size}", zh: "搜索屏幕文字：下载模型（{size}）" },
  "screenText.offerProgress": { en: "Downloading the text reading model: {pct}%", pt: "Baixando o modelo de leitura de texto: {pct}%", es: "Descargando el modelo de lectura de texto: {pct}%", zh: "正在下载文字识别模型：{pct}%" },
  "screenText.offerPaused": { en: "Text reading model: download paused at {pct}%", pt: "Modelo de leitura de texto: download pausado em {pct}%", es: "Modelo de lectura de texto: descarga en pausa al {pct}%", zh: "文字识别模型：下载已暂停于 {pct}%" },
  "screenText.lookedTip.one": {
    en: "The text on screen of {n} file is still being read.",
    pt: "O texto na tela de {n} arquivo ainda está sendo lido.",
    es: "El texto en pantalla de {n} archivo todavía se está leyendo.",
    zh: "仍在读取 {n} 个文件的屏幕文字。",
  },
  "screenText.lookedTip.other": {
    en: "The text on screen of {n} files is still being read.",
    pt: "O texto na tela de {n} arquivos ainda está sendo lido.",
    es: "El texto en pantalla de {n} archivos todavía se está leyendo.",
    zh: "仍在读取 {n} 个文件的屏幕文字。",
  },
  "screenText.bg": { en: "Reading the text on screen: {label} ({pct}%)", pt: "Lendo o texto na tela: {label} ({pct}%)", es: "Leyendo el texto en pantalla: {label} ({pct}%)", zh: "正在读取屏幕文字：{label}（{pct}%）" },
  "screenText.downloadFailed": {
    en: "the text reading model could not be downloaded (HTTP {status})",
    pt: "não foi possível baixar o modelo de leitura de texto (HTTP {status})",
    es: "no se pudo descargar el modelo de lectura de texto (HTTP {status})",
    zh: "无法下载文字识别模型（HTTP {status}）",
  },
  "screenText.modelMissing": {
    en: "The text reading model is not downloaded: download it in Settings.",
    pt: "O modelo de leitura de texto não foi baixado: baixe em Configurações.",
    es: "El modelo de lectura de texto no está descargado: descárgalo en Configuración.",
    zh: "尚未下载文字识别模型：请在设置中下载。",
  },
  "screenText.noRuntime": { en: "Could not start the text reading model: {message}", pt: "Não deu para iniciar o modelo de leitura de texto: {message}", es: "No se pudo iniciar el modelo de lectura de texto: {message}", zh: "无法启动文字识别模型：{message}" },
  "screenText.noFrames": { en: "No frames could be read from this file.", pt: "Não foi possível ler quadros deste arquivo.", es: "No se pudieron leer cuadros de este archivo.", zh: "无法从此文件读取画面。" },
  "screenText.modelRemoveConfirm": {
    en: "Remove the text reading model? What was already read is kept, and you can download it again at any time.",
    pt: "Remover o modelo de leitura de texto? O que já foi lido fica, e você pode baixar de novo quando quiser.",
    es: "¿Quitar el modelo de lectura de texto? Lo ya leído se conserva y puedes descargarlo de nuevo cuando quieras.",
    zh: "要移除文字识别模型吗？已读取的内容会保留，之后可以随时重新下载。",
  },
  "screenText.modelRemoved": { en: "Text reading model removed.", pt: "Modelo de leitura de texto removido.", es: "Modelo de lectura de texto quitado.", zh: "已移除文字识别模型。" },
  "screenText.modelDownloaded": { en: "Text reading model downloaded.", pt: "Modelo de leitura de texto baixado.", es: "Modelo de lectura de texto descargado.", zh: "文字识别模型已下载。" },
  "screenText.badChecksum": {
    en: "the downloaded text reading model is damaged (checksum does not match): download it again",
    pt: "o modelo de leitura de texto baixado está corrompido (checksum não confere): baixe de novo",
    es: "el modelo de lectura de texto descargado está dañado (la suma de verificación no coincide): descárgalo de nuevo",
    zh: "下载的文字识别模型已损坏（校验和不匹配）：请重新下载",
  },
  "screenText.toolRead": { en: "Reading the text on screen of {file}", pt: "Lendo o texto na tela de {file}", es: "Leyendo el texto en pantalla de {file}", zh: "正在读取 {file} 的屏幕文字" },
  "screenText.logSection": { en: "Written on screen", pt: "Escrito na tela", es: "Escrito en pantalla", zh: "屏幕上的文字" },
} satisfies Msgs;
