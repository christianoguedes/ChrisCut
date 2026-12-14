/** Text mode: the loading patterns of the AI steps. Package P7. */
import type { Msgs } from "./types.js";

export default {
  "aiBusy.working": { en: "Working", pt: "Trabalhando", es: "Trabajando", zh: "处理中" },
  "aiBusy.cancel": { en: "Cancel", pt: "Cancelar", es: "Cancelar", zh: "取消" },
  "aiBusy.cancelJob": { en: "Cancel {name}", pt: "Cancelar {name}", es: "Cancelar {name}", zh: "取消{name}" },
  "aiBusy.undo": { en: "Undo", pt: "Desfazer", es: "Deshacer", zh: "撤销" },
  "aiBusy.retry": { en: "Try again", pt: "Tentar de novo", es: "Intentar de nuevo", zh: "重试" },
  "aiBusy.skip": { en: "Go on without waiting", pt: "Seguir sem esperar", es: "Seguir sin esperar", zh: "不等待，继续" },
  "aiBusy.slow": { en: "Taking longer than usual", pt: "Está demorando mais que o normal", es: "Está tardando más de lo normal", zh: "比平时用时更长" },
  "aiBusy.usual": { en: "usually under {n} min", pt: "costuma levar menos de {n} min", es: "suele tardar menos de {n} min", zh: "通常不到 {n} 分钟" },
  "aiBusy.of": { en: "{done} of {total}", pt: "{done} de {total}", es: "{done} de {total}", zh: "{done} / {total}" },
  "aiBusy.progress": { en: "Progress", pt: "Progresso", es: "Progreso", zh: "进度" },
  "aiBusy.jobs": { en: "AI working · {n}", pt: "IA trabalhando · {n}", es: "IA trabajando · {n}", zh: "AI 处理中 · {n}" },
  "aiBusy.jobsTip": { en: "Work that goes on while you edit: click to see it", pt: "Trabalhos que continuam enquanto você edita: clique para ver", es: "Trabajos que siguen mientras editas: haz clic para verlos", zh: "编辑时仍在进行的任务：点击查看" },
  "aiBusy.openTip": { en: "Go to the screen of this job", pt: "Ir para a tela deste trabalho", es: "Ir a la pantalla de este trabajo", zh: "前往此任务的界面" },
  "aiBusy.ready": { en: "ready", pt: "pronto", es: "listo", zh: "完成" },
  "aiBusy.failed": { en: "failed", pt: "falhou", es: "falló", zh: "失败" },
  "aiBusy.dismiss": { en: "Close", pt: "Fechar", es: "Cerrar", zh: "关闭" },
} satisfies Msgs;
