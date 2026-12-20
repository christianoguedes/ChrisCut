import type { Msgs } from "./types.js";

/** Search what is said by its meaning: the model, its offer in the search field, the background lane, the cache. */
export default {
  "meaning.title": { en: "Search what is said by meaning", pt: "Busca pelo sentido do que é dito", es: "Búsqueda por el sentido de lo que se dice", zh: "按语义搜索所说内容" },
  "meaning.onboardingTip": {
    en: "Finds where something is talked about even when you don't remember the words (\"where I explain the price\"). Runs on this computer; nothing is sent anywhere.",
    pt: "Encontra onde se fala de um assunto mesmo sem lembrar as palavras (\"onde eu explico o preço\"). Roda neste computador; nada é enviado.",
    es: "Encuentra dónde se habla de un tema aunque no recuerdes las palabras (\"donde explico el precio\"). Se ejecuta en esta computadora; no se envía nada.",
    zh: "即使记不住原话，也能找到谈论某个话题的地方（“我讲价格的地方”）。在本机运行，不会发送任何内容。",
  },
  "meaning.byMeaning": { en: "Found by the meaning of what is said", pt: "Encontrado pelo sentido do que é dito", es: "Encontrado por el sentido de lo que se dice", zh: "按所说内容的语义找到" },
  "meaning.offer": { en: "Search by meaning: download the model, {size}", pt: "Busca pelo sentido: baixar o modelo, {size}", es: "Búsqueda por sentido: descargar el modelo, {size}", zh: "按语义搜索：下载模型（{size}）" },
  "meaning.offerProgress": { en: "Downloading the meaning model: {pct}%", pt: "Baixando o modelo de sentido: {pct}%", es: "Descargando el modelo de sentido: {pct}%", zh: "正在下载语义模型：{pct}%" },
  "meaning.offerPaused": { en: "Meaning model: download paused at {pct}%", pt: "Modelo de sentido: download pausado em {pct}%", es: "Modelo de sentido: descarga en pausa al {pct}%", zh: "语义模型：下载已暂停于 {pct}%" },
  "meaning.lookedTip.one": {
    en: "What is said in {n} file is still being read for the search by meaning.",
    pt: "O que é dito em {n} arquivo ainda está sendo lido para a busca pelo sentido.",
    es: "Lo que se dice en {n} archivo todavía se está leyendo para la búsqueda por sentido.",
    zh: "仍在读取 {n} 个文件中所说的内容，以供按语义搜索。",
  },
  "meaning.lookedTip.other": {
    en: "What is said in {n} files is still being read for the search by meaning.",
    pt: "O que é dito em {n} arquivos ainda está sendo lido para a busca pelo sentido.",
    es: "Lo que se dice en {n} archivos todavía se está leyendo para la búsqueda por sentido.",
    zh: "仍在读取 {n} 个文件中所说的内容，以供按语义搜索。",
  },
  "meaning.bg": { en: "Reading what is said: {label} ({pct}%)", pt: "Lendo o que é dito: {label} ({pct}%)", es: "Leyendo lo que se dice: {label} ({pct}%)", zh: "正在读取所说内容：{label}（{pct}%）" },
  "meaning.downloadFailed": {
    en: "the meaning model could not be downloaded (HTTP {status})",
    pt: "não foi possível baixar o modelo de sentido (HTTP {status})",
    es: "no se pudo descargar el modelo de sentido (HTTP {status})",
    zh: "无法下载语义模型（HTTP {status}）",
  },
  "meaning.modelMissing": { en: "The meaning model is not downloaded: download it in Settings.", pt: "O modelo de sentido não foi baixado: baixe em Configurações.", es: "El modelo de sentido no está descargado: descárgalo en Configuración.", zh: "尚未下载语义模型：请在设置中下载。" },
  "meaning.noRuntime": { en: "Could not start the meaning model: {message}", pt: "Não deu para iniciar o modelo de sentido: {message}", es: "No se pudo iniciar el modelo de sentido: {message}", zh: "无法启动语义模型：{message}" },
  "meaning.modelRemoveConfirm": { en: "Remove the meaning model? The indexes already made are kept, and you can download it again at any time.", pt: "Remover o modelo de sentido? Os índices já feitos ficam, e você pode baixar de novo quando quiser.", es: "¿Quitar el modelo de sentido? Los índices ya hechos se conservan y puedes descargarlo de nuevo cuando quieras.", zh: "要移除语义模型吗？已建好的索引会保留，之后可以随时重新下载。" },
  "meaning.modelRemoved": { en: "Meaning model removed.", pt: "Modelo de sentido removido.", es: "Modelo de sentido quitado.", zh: "已移除语义模型。" },
  "meaning.modelDownloaded": { en: "Meaning model downloaded.", pt: "Modelo de sentido baixado.", es: "Modelo de sentido descargado.", zh: "语义模型已下载。" },
  "meaning.badChecksum": {
    en: "the downloaded meaning model is damaged (checksum does not match): download it again",
    pt: "o modelo de sentido baixado está corrompido (checksum não confere): baixe de novo",
    es: "el modelo de sentido descargado está dañado (la suma de verificación no coincide): descárgalo de nuevo",
    zh: "下载的语义模型已损坏（校验和不匹配）：请重新下载",
  },
} satisfies Msgs;
