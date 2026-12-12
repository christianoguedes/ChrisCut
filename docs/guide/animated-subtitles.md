# Animated subtitles

[← Guide](README.md) · [README](../../README.md)

Subtitles from the **transcription** (with each word's timing) are animated. Pick the animation in the caption bar over the preview on the **Text** screen (or in the inspector, with a caption selected):

| Animation | What it does |
|---|---|
| **Highlight** (default) | words come in one by one as they are spoken; the spoken one takes the highlight color |
| **Rise** | each word rises and appears when spoken |
| **Typewriter** | letters appear at the pace of speech |
| **Bold on speech** | the sentence shows dimmed and the spoken word turns bold and colored |
| **Karaoke** | the sentence lights up as it is spoken |
| **Word box** | a colored box follows the spoken word |
| **Word in focus** | the spoken word grows and changes color; the words beside it move aside |
| **Color only** | the sentence stands still and only the spoken word changes color; the next sentence comes when it ends |

Each has its own parameters (highlight color, box color, how much the other words dim, size of the word in focus), plus font, size, letter spacing (**AV**), color and how much shows at once: **one line**, **two lines** or **only the spoken word** (icons next to "Shows"), re-split by itself when the size or the width changes. Size and letter spacing are dragged sideways in px, like the position (Shift = faster, click to type). The preview, the draft and the render show the same animation: the preview runs the export's composition itself. Hand-typed subtitles (without word timing) stay still. The default style is white Work Sans with a dark outline and an orange `#FC831E` highlight, above Instagram's interface; lines move up when a name lower third is on screen. **Looks** (the chips at the top, drawn in the look itself, name in the tooltip) set the whole look in one click: Highlight, Clean, Yellow karaoke, News box, Word marker and Word pop; they change colors, outline, box, shadow, capitals, size, animation and the line mode, and keep the font and the position. The line mode is exact: if a phrase does not fit in one line (or two) with the chosen font, it is scaled down to fit, in the preview and in the render. The subtitles inspector has the style (the looks, the animation menu, its parameters and the line mode, so it can be changed without reopening the transcription), **Text** (font, size and letter spacing, **B** bold / *I* italic / **AB** capitals / shadow toggles, colors, outline color and thickness, box with its color and opacity, alignment) and **Placement** (X and Y, and the maximum width, for all subtitles). The transcription screen's caption tab has the same looks and text controls. Editing one subtitle: **Enter** keeps the text, **Shift+Enter** breaks the line (with an animation, a new phrase starts there), **Esc** undoes; double-clicking a phrase in the preview edits the whole subtitle the same way. A corrected word keeps the timing of the word it replaces, so the animation follows the edit. The font can be any font installed on the computer (Work Sans ships with the app); the font for new projects is in **Settings › General**. In the app the list holds every font installed on the computer (the first click on the field may be needed for the browser to hand it over). **☆ Save as my default** keeps the look (font, size, colors, outline, box, shadow, capitals, animation and its parameters, line mode, letter spacing) for new projects and for **↺ Apply my default**; sizes follow the frame, so the same look fits a vertical or a horizontal project.

Drag the subtitle in the preview to change the position and **double-click** to change the text (Enter saves, Esc cancels).

**Subtitles linked to the video:** subtitles from the transcription stay attached to the piece of video the speech came from (🔗 icon on the clip). Moving, cutting or deleting the clip does the same to the subtitles, and dragging the subtitle moves the clip. **Right-click → Unlink** separates them.
