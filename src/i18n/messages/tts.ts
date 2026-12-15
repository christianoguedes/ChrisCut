import type { Msgs } from "./types.js";

export default {
  "eleven.noTts": { en: "the key has no permission for Text to Speech", pt: "a chave não tem permissão para Text to Speech", es: "la clave no tiene permiso para Text to Speech", zh: "此密钥没有 Text to Speech 权限" },
  "eleven.ttsError": { en: "Voice: {message}", pt: "Voz: {message}", es: "Voz: {message}", zh: "语音：{message}" },
  "tts.noAudio": { en: "ElevenLabs answered without audio", pt: "a ElevenLabs respondeu sem áudio", es: "ElevenLabs respondió sin audio", zh: "ElevenLabs 未返回音频" },
  "tts.noSample": { en: "This voice has no sample", pt: "Esta voz não tem amostra", es: "Esta voz no tiene muestra", zh: "此声音没有试听样本" },
  "tts.badRequest": { en: "Choose a voice and write the text", pt: "Escolha uma voz e escreva o texto", es: "Elige una voz y escribe el texto", zh: "请选择声音并输入文本" },
} satisfies Msgs;
