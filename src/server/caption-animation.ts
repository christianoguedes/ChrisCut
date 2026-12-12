/**
 * Custom caption animations made by the assistant ("✦ <name> · AI"): the
 * `set_caption_animation` tool of the `editor` MCP. The file is checked and parsed, never run
 * (see src/core/caption-custom.ts for its contract), then the project's style
 * points at it.
 */
import { writeCustomCaption, type CustomCaptionInput } from "../core/caption-custom-file.js";
import type { Project } from "../schema/project.js";

/** Other style fields the tool may set together with the animation (font, size, colors…). */
const STYLE_KEYS = new Set([
  "fontFamily", "fontSize", "bold", "italic", "color", "outlineColor", "outlineWidth", "backgroundColor", "backgroundOpacity",
  "highlightColor", "boxColor", "dimOpacity", "emphasisScale", "wordsPerGroup", "letterSpacing", "lines", "uppercase", "shadow",
]);

export interface CustomCaptionRequest extends CustomCaptionInput {
  /** Other style fields to set at the same time (null removes a field). */
  style?: Record<string, unknown>;
}

/** Writes the animation and returns the project with it (validated by the caller when saved). */
export async function withCustomCaption(dir: string, project: Project, req: CustomCaptionRequest): Promise<Project> {
  const current = project.subtitles.style.custom;
  const custom = await writeCustomCaption(dir, req, current);
  const next = structuredClone(project);
  const style = next.subtitles.style as Record<string, unknown>;
  for (const [k, v] of Object.entries(req.style ?? {})) {
    if (!STYLE_KEYS.has(k)) continue;
    if (v === null || v === undefined) delete style[k];
    else style[k] = v;
  }
  style.custom = custom;
  style.animation = "custom";
  return next;
}
