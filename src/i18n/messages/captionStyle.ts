import type { Msgs } from "./types.js";

export default {
  "captionStyle.noAnimation": { en: "No animation", pt: "Sem animação", es: "Sin animación", zh: "无动画" },
  "captionStyle.noAnimationHint": { en: "Still text, the whole sentence.", pt: "Texto parado, a frase inteira.", es: "Texto fijo, la frase completa.", zh: "静态文字，整句显示。" },
  "captionStyle.animation": { en: "Animation", pt: "Animação", es: "Animación", zh: "动画" },
  "captionStyle.text": { en: "Text", pt: "Texto", es: "Texto", zh: "文字" },
  "captionStyle.font": { en: "Font", pt: "Fonte", es: "Fuente", zh: "字体" },
  "captionStyle.size": { en: "Size", pt: "Tamanho", es: "Tamaño", zh: "大小" },
  "captionStyle.color": { en: "Text color", pt: "Cor do texto", es: "Color del texto", zh: "文字颜色" },
  "captionStyle.wordsPerLine": { en: "Words per phrase", pt: "Palavras por frase", es: "Palabras por frase", zh: "每句词数" },
  "captionStyle.letterSpacing": { en: "Letter spacing", pt: "Espaço entre letras", es: "Espacio entre letras", zh: "字间距" },
  "captionStyle.letterSpacingTip": { en: "Space between letters (kerning), in px. Drag sideways or click to type.", pt: "Espaço entre as letras (kerning), em px. Arraste para os lados ou clique para digitar.", es: "Espacio entre letras (kerning), en px. Arrastra hacia los lados o haz clic para escribir.", zh: "字母间距（字距），单位 px。左右拖动或点击输入。" },
  "captionStyle.sizeTip": { en: "Text size in px. Drag sideways (Shift = faster) or click to type.", pt: "Tamanho do texto em px. Arraste para os lados (Shift = mais rápido) ou clique para digitar.", es: "Tamaño del texto en px. Arrastra hacia los lados (Shift = más rápido) o haz clic para escribir.", zh: "文字大小（px）。左右拖动（Shift 更快）或点击输入。" },
  "captionStyle.lines": { en: "Shows", pt: "Mostra", es: "Muestra", zh: "显示" },
  "captionStyle.lineOne": { en: "One line: the words that fit (re-split when the size changes)", pt: "Uma linha: as palavras que cabem (se reajusta quando muda o tamanho)", es: "Una línea: las palabras que caben (se reajusta al cambiar el tamaño)", zh: "一行：放得下的词（改变大小时自动重排）" },
  "captionStyle.lineTwo": { en: "Two lines (re-split when the size changes)", pt: "Duas linhas (se reajusta quando muda o tamanho)", es: "Dos líneas (se reajusta al cambiar el tamaño)", zh: "两行（改变大小时自动重排）" },
  "captionStyle.lineWord": { en: "Only the word being said", pt: "Só a palavra falada", es: "Solo la palabra que se dice", zh: "只显示正在说的词" },
  "captionStyle.saveDefault": { en: "Save this look as my default (new projects start with it)", pt: "Salvar este estilo como meu padrão (novos projetos começam com ele)", es: "Guardar este estilo como mi predeterminado (los proyectos nuevos empiezan con él)", zh: "将此样式存为我的默认（新项目使用它）" },
  "captionStyle.savedDefault": { en: "Saved as your default style", pt: "Salvo como seu estilo padrão", es: "Guardado como tu estilo predeterminado", zh: "已保存为默认样式" },
  "captionStyle.useDefault": { en: "Apply my default style", pt: "Aplicar meu estilo padrão", es: "Aplicar mi estilo predeterminado", zh: "应用我的默认样式" },
} satisfies Msgs;
