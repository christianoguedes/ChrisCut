/**
 * Memory and learning: the assistant's memory tools (src/server/memory-tools.ts), the
 * memory cards of the chat (web/src/ui/chat.ts) and the tags of the Auto edit card.
 */
import type { Msgs } from "./types.js";

export default {
  // ----- the tools, as the chat names them while they run
  "memory.toolRemember": { en: "Saving to memory", pt: "Salvando na memória", es: "Guardando en la memoria", zh: "正在保存到记忆" },
  "memory.toolForget": { en: "Removing a memory", pt: "Removendo uma memória", es: "Quitando un recuerdo", zh: "正在移除一条记忆" },
  "memory.toolApplied": { en: "Using your preferences", pt: "Usando suas preferências", es: "Usando tus preferencias", zh: "正在使用你的偏好" },
  // ----- the cards
  "memory.scopeProject": { en: "Project", pt: "Projeto", es: "Proyecto", zh: "项目" },
  "memory.scopeGlobal": { en: "General", pt: "Geral", es: "General", zh: "通用" },
  "memory.saved": { en: "Saved to memory", pt: "Salvo na memória", es: "Guardado en la memoria", zh: "已保存到记忆" },
  "memory.updated": { en: "Memory updated", pt: "Memória atualizada", es: "Memoria actualizada", zh: "记忆已更新" },
  "memory.removed": { en: "Memory removed", pt: "Memória removida", es: "Recuerdo quitado", zh: "记忆已移除" },
  "memory.undo": { en: "Undo: forget this", pt: "Desfazer: esquecer isto", es: "Deshacer: olvidar esto", zh: "撤销：忘记这条" },
  "memory.moveToGlobal": { en: "Keep for every project", pt: "Guardar para todos os projetos", es: "Guardar para todos los proyectos", zh: "保留给所有项目" },
  "memory.moveToProject": { en: "Keep for this project only", pt: "Guardar só para este projeto", es: "Guardar solo para este proyecto", zh: "只保留给本项目" },
  "memory.applied": { en: "Memory applied", pt: "Memória aplicada", es: "Memoria aplicada", zh: "已应用记忆" },
  // ----- errors of the two buttons
  "memory.gone": { en: "This memory is no longer there.", pt: "Esta memória não existe mais.", es: "Este recuerdo ya no existe.", zh: "这条记忆已不存在。" },
  "memory.error": { en: "Memory: {message}", pt: "Memória: {message}", es: "Memoria: {message}", zh: "记忆：{message}" },
} satisfies Msgs;
