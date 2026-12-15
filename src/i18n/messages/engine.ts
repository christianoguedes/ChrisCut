import type { Msgs } from "./types.js";

export default {
  "engine.noWebgl": { en: "WebGL2 is not available in this browser", pt: "WebGL2 indisponível neste navegador", es: "WebGL2 no está disponible en este navegador", zh: "此浏览器不支持 WebGL2" },
  "engine.animationNoResponse": { en: "The animation did not respond (the HyperFrames runtime did not start).", pt: "A animação não respondeu (o runtime do HyperFrames não iniciou).", es: "La animación no respondió (el runtime de HyperFrames no se inició).", zh: "动画没有响应（HyperFrames 运行时未启动）。" },
  "engine.captionsLoading": { en: "Loading the animated captions…", pt: "Carregando as legendas animadas…", es: "Cargando los subtítulos animados…", zh: "正在加载动态字幕…" },
  "engine.captionsFailed": { en: "The captions' animation did not load: the preview may differ from the export. Reload the page.", pt: "A animação das legendas não carregou: a prévia pode diferir da exportação. Recarregue a página.", es: "La animación de los subtítulos no se cargó: la vista previa puede diferir de la exportación. Recarga la página.", zh: "字幕动画未能加载：预览可能与导出结果不同。请重新加载页面。" },
} satisfies Msgs;
