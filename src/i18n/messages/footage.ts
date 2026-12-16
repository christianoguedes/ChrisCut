import type { Msgs } from "./types.js";

/** Footage index and search: the model, the index of a file, the search, the assistant's tools, the first-run setup. */
export default {
  "footage.downloadFailed": { en: "the footage search model could not be downloaded (HTTP {status})", pt: "não foi possível baixar o modelo de busca nas imagens (HTTP {status})", es: "no se pudo descargar el modelo de búsqueda en las imágenes (HTTP {status})", zh: "无法下载画面搜索模型（HTTP {status}）" },
  "footage.badChecksum": { en: "the downloaded footage search model is damaged (checksum does not match): download it again", pt: "o modelo de busca nas imagens baixado está corrompido (checksum não confere): baixe de novo", es: "el modelo de búsqueda en las imágenes descargado está dañado (la suma de verificación no coincide): descárgalo de nuevo", zh: "下载的画面搜索模型已损坏（校验和不匹配）：请重新下载" },
  "footage.modelMissing": { en: "The footage search model is not downloaded: download it in Settings.", pt: "O modelo de busca nas imagens não foi baixado: baixe em Configurações.", es: "El modelo de búsqueda en las imágenes no está descargado: descárgalo en Configuración.", zh: "尚未下载画面搜索模型：请在设置中下载。" },
  "footage.noRuntime": { en: "Could not start the footage search model: {message}", pt: "Não deu para iniciar o modelo de busca nas imagens: {message}", es: "No se pudo iniciar el modelo de búsqueda en las imágenes: {message}", zh: "无法启动画面搜索模型：{message}" },
  "footage.noFrames": { en: "No picture could be read from this file.", pt: "Não deu para ler nenhuma imagem deste arquivo.", es: "No se pudo leer ninguna imagen de este archivo.", zh: "无法从此文件读取任何画面。" },
  "footage.noAsset": { en: "This media file was not found in the project.", pt: "Esta mídia não foi encontrada no projeto.", es: "Este archivo no se encontró en el proyecto.", zh: "在项目中找不到此媒体文件。" },
  "footage.notIndexable": { en: "Only videos and photos can be searched by what they show.", pt: "Só vídeos e fotos podem ser buscados pelo que mostram.", es: "Solo los videos y las fotos se pueden buscar por lo que muestran.", zh: "只有视频和照片可以按画面内容搜索。" },
  "footage.badQuery": { en: "Say what to look for: a text, or a moment of a file.", pt: "Diga o que procurar: um texto ou um momento de um arquivo.", es: "Indica qué buscar: un texto o un momento de un archivo.", zh: "请说明要找什么：一段文字，或某个文件中的一个时刻。" },
  "footage.badTime": { en: "Give the moment's time in seconds.", pt: "Informe o tempo do momento em segundos.", es: "Indica el tiempo del momento en segundos.", zh: "请以秒为单位给出该时刻的时间。" },
  // ----- the chat's line while a tool runs
  "footage.toolSearch": { en: "Searching the footage: {query}", pt: "Buscando nas imagens: {query}", es: "Buscando en las imágenes: {query}", zh: "正在搜索画面：{query}" },
  "footage.toolSimilar": { en: "Looking for similar moments", pt: "Procurando momentos parecidos", es: "Buscando momentos parecidos", zh: "正在查找相似的时刻" },
  // ----- the first-run setup (web/src/onboarding.ts)
  "footage.title": { en: "Search in the footage", pt: "Busca nas imagens", es: "Búsqueda en las imágenes", zh: "画面搜索" },
  "footage.onboardingTip": { en: "Finds a moment by describing what it shows (\"dog running on the beach\"). Runs on your computer; nothing is sent anywhere. If you leave it unchecked, the search still looks in what is said, and the app offers the download the first time you search.", pt: "Encontra um momento pela descrição do que aparece (\"cachorro correndo na praia\"). Roda no seu computador; nada é enviado. Se deixar desmarcado, a busca ainda procura no que é dito, e o app oferece o download na primeira vez que você buscar.", es: "Encuentra un momento describiendo lo que muestra (\"perro corriendo en la playa\"). Se ejecuta en tu computadora; no se envía nada. Si lo dejas sin marcar, la búsqueda igual revisa lo que se dice, y la app ofrece la descarga la primera vez que busques.", zh: "通过描述画面内容来查找某个时刻（“在海滩上奔跑的狗”）。在本机运行，不会发送任何内容。如果不勾选，搜索仍会查找所说的话，并在你首次搜索时提供下载。" },
} satisfies Msgs;
