import type { Msgs } from "./types.js";

export default {
  "eleven.noTts": { en: "the key has no permission for Text to Speech", pt: "a chave não tem permissão para Text to Speech", es: "la clave no tiene permiso para Text to Speech", zh: "此密钥没有 Text to Speech 权限" },
  "eleven.paidVoice": { en: "this voice is from the Voice Library, which needs a paid ElevenLabs plan (the Free plan speaks with the account's own and premade voices)", pt: "esta voz é da Voice Library, que exige um plano pago da ElevenLabs (o plano gratuito fala com as vozes próprias da conta e as pré-prontas)", es: "esta voz es de la Voice Library, que requiere un plan de pago de ElevenLabs (el plan gratuito habla con las voces propias de la cuenta y las predefinidas)", zh: "此声音来自 Voice Library，需要 ElevenLabs 付费套餐（免费套餐只能使用账户自己的声音和预置声音）" },
  "eleven.ttsError": { en: "Voice: {message}", pt: "Voz: {message}", es: "Voz: {message}", zh: "语音：{message}" },
  "tts.noAudio": { en: "ElevenLabs answered without audio", pt: "a ElevenLabs respondeu sem áudio", es: "ElevenLabs respondió sin audio", zh: "ElevenLabs 未返回音频" },
  "tts.noSample": { en: "This voice has no sample", pt: "Esta voz não tem amostra", es: "Esta voz no tiene muestra", zh: "此声音没有试听样本" },
} satisfies Msgs;
