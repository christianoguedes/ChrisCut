/** The Text workspace's AI jobs (src/server/text-ai.ts). Package P4. */
import type { Msgs } from "./types.js";

export default {
  "textAi.aiError": { en: "The AI could not answer.", pt: "A IA não conseguiu responder.", es: "La IA no pudo responder.", zh: "AI 无法回答。" },
  "textAi.badAnswer": {
    en: "The AI answered in an invalid format twice: {detail}",
    pt: "A IA respondeu num formato inválido duas vezes: {detail}",
    es: "La IA respondió en un formato no válido dos veces: {detail}",
    zh: "AI 连续两次以无效格式回复：{detail}",
  },
  "textAi.canceled": { en: "Canceled.", pt: "Cancelado.", es: "Cancelado.", zh: "已取消。" },
  "textAi.stale": {
    en: "The text changed while the AI was reading it. Try again.",
    pt: "O texto mudou enquanto a IA o lia. Tente de novo.",
    es: "El texto cambió mientras la IA lo leía. Inténtalo de nuevo.",
    zh: "AI 读取期间文本已更改。请重试。",
  },
  "textAi.noScript": {
    en: "Nothing on the timeline is transcribed yet.",
    pt: "Nada na timeline foi transcrito ainda.",
    es: "Todavía no hay nada transcrito en la línea de tiempo.",
    zh: "时间线上还没有已转录的内容。",
  },
  "textAi.notTranscribed": {
    en: "This file is not transcribed yet.",
    pt: "Este arquivo ainda não foi transcrito.",
    es: "Este archivo todavía no está transcrito.",
    zh: "此文件尚未转录。",
  },
  "textAi.noCaptions": {
    en: "The project has no captions to translate.",
    pt: "O projeto não tem legendas para traduzir.",
    es: "El proyecto no tiene subtítulos para traducir.",
    zh: "项目中没有可翻译的字幕。",
  },
  "textAi.badCaptions": {
    en: "The captions to translate must be a list of texts.",
    pt: "As legendas a traduzir devem ser uma lista de textos.",
    es: "Los subtítulos a traducir deben ser una lista de textos.",
    zh: "要翻译的字幕必须是文本列表。",
  },
  "textAi.badLanguage": {
    en: "Unknown language: \"{language}\".",
    pt: "Idioma desconhecido: \"{language}\".",
    es: "Idioma desconocido: \"{language}\".",
    zh: "未知语言：\"{language}\"。",
  },
  "textAi.badTarget": {
    en: "The wanted length must be a number of seconds greater than zero.",
    pt: "A duração desejada deve ser um número de segundos maior que zero.",
    es: "La duración deseada debe ser un número de segundos mayor que cero.",
    zh: "目标时长必须是大于零的秒数。",
  },
  "textAi.badJob": {
    en: "Invalid job id.",
    pt: "Identificador de tarefa inválido.",
    es: "Identificador de tarea no válido.",
    zh: "任务 ID 无效。",
  },
  "textAi.jobRunning": {
    en: "A job with this id is already running.",
    pt: "Uma tarefa com este identificador já está em andamento.",
    es: "Ya hay una tarea en curso con este identificador.",
    zh: "具有此 ID 的任务已在运行。",
  },
  "textAi.unknownJob": { en: "No such job.", pt: "Tarefa não encontrada.", es: "No se encontró la tarea.", zh: "找不到该任务。" },
  "textAi.tooLong": {
    en: "The text is too long for the AI to read in one go ({words} words; the limit is {max}). Shorten the edit first, or ask for one part at a time.",
    pt: "O texto é longo demais para a IA ler de uma vez ({words} palavras; o limite é {max}). Encurte a edição antes, ou peça uma parte de cada vez.",
    es: "El texto es demasiado largo para que la IA lo lea de una vez ({words} palabras; el límite es {max}). Acorta la edición primero o pide una parte cada vez.",
    zh: "文本太长，AI 无法一次读完（{words} 个词；上限为 {max}）。请先缩短剪辑，或一次只处理一部分。",
  },
} satisfies Msgs;
