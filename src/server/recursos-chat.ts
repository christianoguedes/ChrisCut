/**
 * The library ("resources") for the assistant: four tools of the `editor`
 * server, as a ChatExtension.
 *
 *   list_recursos({ folder?, query?, limit? })   the files, with what each comes with
 *   use_recurso({ path, start?, track? })         ONE clip at the playhead or at `start`, with the file's preset
 *   add_recurso({ path | asset | clip, folder?, name?, tags?, description?, preset?, … })
 *                                                 a copy into the library (a clip's look becomes the file's preset)
 *   update_recurso({ path, tags?, description?, note?, preset?, move_to?, with?, detect_chroma?, … })
 *
 * No tool deletes a library file: the model tells the person, or uses its
 * shell, which goes through the approval prompt. Every refusal is an English
 * error result that says what to do next. The `<resources>` outline of the
 * system prompt is built in src/server/chat.ts from `Recursos.outline`.
 */
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { compactPreset, ResourcePresetSchema, type ResolvedPreset, type ResourcePreset } from "../core/resource-preset.js";
import { flatFolders, flatItems, presetText, resourcesList, visible, type Engines } from "../core/resources-text.js";
import { t } from "../i18n/index.js";
import type { Project } from "../schema/project.js";
import { errorResult, textResult, type ChatExtension, type ToolDef } from "./chat-extensions.js";
import { cleanRel, MEDIA_EXT, RecursosError } from "./recursos.js";
import type { MetaPatch, RecursosState } from "./types.js";

export interface RecursosChatHost {
  state(): Promise<RecursosState>;
  engines(): Engines;
  project(): Project;
  /** The project folder (relative `path`s of add_recurso start there). */
  projectDir(): string;
  playhead(): number;
  describe(): unknown;
  /** Imports the file into the project and places it (one updateProject, reason "chat"). */
  use(o: { path: string; start?: number; track?: string }): Promise<{ clipId: string; also?: string; applied: ResolvedPreset; start: number }>;
  /** Copies into the library. `from` is exactly one of: a path on this computer, an asset id, a clip id. */
  add(o: { from: { path?: string; asset?: string; clip?: string }; folder: string; name?: string; meta: MetaPatch; allowDuplicate?: boolean; noticeChroma: boolean }): Promise<{ path: string; duplicateOf?: string; noticed?: { chroma?: string } }>;
  update(o: { path: string; meta: MetaPatch; moveTo?: string; detectChroma?: boolean }): Promise<{ path: string }>;
  /** The resolved preset of a library path (file or folder). */
  resolved(path: string): Promise<ResolvedPreset>;
}

const DESC = {
  list: "Lists the person's resources: their own reusable media, shared between projects, in folders they organise (logos, transitions, stings, music, anything they keep). `folder`: only that folder and what is under it. `query`: words that must all be in the file's path, tags or description. Each file comes with its kind, length, size in pixels, tags, description, licence, `comes_with` (the clip settings it carries: a chroma key, a size and corner, a volume…) and `in_project` (its asset id when the project already has it). `more` counts the files left out by `limit` (default 200).",
  use: "Puts a file of the resources (`path` from list_recursos) on the timeline as ONE clip: at the playhead, or at `start` (timeline seconds); on a new track, or on `track` (a track id). The clip gets the settings the file carries (`applied` in the result). It does not choose the moment or the length: give `start` yourself (for a transition over a cut: the cut's time minus half the clip's length) and change the clip afterwards with patch_project (for a logo during the whole video: its `duration`). A file with a sound that plays together places both; `also` is the sound's clip. For an animation, `variables` lists its texts: set them on the clip.",
  add: "Keeps something in the person's resources for other projects: a copy is made, the original stays where it is. Give exactly one source: `path` (a file on this computer, absolute or relative to the project folder), `asset` (an asset id of this project) or `clip` (a clip id: the file is copied and how the clip looks on the timeline, its chroma key, corner and size, volume and fades, becomes the settings the file carries). `folder`: where, relative to the resources folder (created when missing; use the folder where that kind of file already is, see the <resources> block). `tags` and `description` (one line) are what the file is found by: write them in the person's language. `preset`: the settings the file carries, instead of the clip's (same keys as `comes_with`: chromaKey, fit, place {anchor, width, margin}, opacity, duration, speed, audio {volume, muted, duck}, fadeIn, fadeOut, crop, backdrop, cutout, role, variables). `credit`, `license`, `source` when known. Only add what the person has the right to use. A file on a solid background colour is keyed by itself (`noticed`). A file that is already there is not copied again: the result names the existing one (`duplicate_of`). An animation asset or clip is kept whole, as a model.",
  update: "Changes a file or a folder of the resources: `tags`, `description` (files), `note` (folders: one line about what the folder holds), `preset` (replaces the settings the file or folder carries; a folder's apply to every file under it; a key set to null switches off what a parent folder gives; null or {} removes them all), `move_to` (a new path relative to the resources folder: renames or moves), `credit`, `license`, `source`. `with`: a sound of the resources that plays together with this file. `detect_chroma: true` measures the file's background colour and keys it. Use it when the person wants a file to always come some way; a change for this video only is made on the clip. Deleting is not possible here.",
};

const failure = (e: unknown) => errorResult(e instanceof RecursosError || e instanceof z.ZodError ? (e instanceof z.ZodError ? zodText(e) : e.message) : `Failed: ${(e as Error).message}`);
const zodText = (e: z.ZodError) => e.issues.map((i) => `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`).join("; ");
const base = (p: unknown) => String(p ?? "").split(/[\\/]/).pop() ?? "";

/** A preset from the model, validated; the zod message goes back as an error. */
function presetOf(v: unknown): { preset?: ResourcePreset | null; error?: string } {
  if (v === undefined) return {};
  if (v === null) return { preset: null };
  const r = ResourcePresetSchema.safeParse(v);
  if (!r.success) return { error: `The preset is not valid: ${zodText(r.error)}. Keys: chromaKey {color, similarity, blend}, fit, place {anchor, width, margin}, opacity, rotation, duration, speed, audio {volume, muted, fadeIn, fadeOut, duck}, fadeIn, fadeOut, crop, backdrop, cutout, role, variables.` };
  return { preset: compactPreset(r.data) ?? null };
}

export function recursosChatExtension(h: RecursosChatHost): ChatExtension {
  const tools: Record<string, ToolDef> = {
    list_recursos: {
      description: DESC.list,
      shape: { folder: z.string().optional(), query: z.string().optional(), limit: z.number().int().min(1).max(500).optional() },
      run: async (i) => {
        try {
          return textResult(resourcesList(await h.state(), { folder: i.folder as string | undefined, query: i.query as string | undefined, limit: i.limit as number | undefined, engines: h.engines() }));
        } catch (e) {
          return failure(e);
        }
      },
    },
    use_recurso: {
      description: DESC.use,
      shape: { path: z.string().min(1), start: z.number().min(0).optional(), track: z.string().optional() },
      run: async (i) => {
        try {
          const rel = cleanRel(i.path);
          const st = await h.state();
          const it = flatItems(st.root).find((x) => x.path === rel);
          if (!it) return errorResult(`No such file in the resources: ${rel}. Call list_recursos.`);
          if (!visible(it, h.engines())) return errorResult("This item needs an animation engine that is not enabled here.");
          if (!it.kind) return errorResult(`${rel} cannot be read as media.`);
          if (i.track !== undefined && !h.project().tracks.some((tt) => tt.id === i.track)) return errorResult(`There is no track "${String(i.track)}". Tracks: ${h.project().tracks.map((tt) => tt.id).join(", ") || "(none)"}; leave \`track\` out for a new one.`);
          const r = await h.use({ path: rel, start: i.start as number | undefined, track: i.track as string | undefined });
          return textResult({
            ok: true,
            clip: r.clipId,
            ...(r.also ? { also: r.also } : {}),
            start: r.start,
            applied: r.applied,
            ...(it.kind === "animation" && it.variables?.length ? { variables: Object.fromEntries(it.variables.map((v) => [v.name, r.applied.variables?.[v.name] ?? v.value])) } : {}),
            summary: h.describe(),
          });
        } catch (e) {
          return failure(e);
        }
      },
    },
    add_recurso: {
      description: DESC.add,
      shape: {
        path: z.string().optional(),
        asset: z.string().optional(),
        clip: z.string().optional(),
        folder: z.string().optional(),
        name: z.string().optional(),
        tags: z.array(z.string()).optional(),
        description: z.string().optional(),
        preset: z.record(z.string(), z.unknown()).optional(),
        credit: z.string().optional(),
        license: z.string().optional(),
        source: z.string().optional(),
        allow_duplicate: z.boolean().optional(),
      },
      run: async (i) => {
        const sources = (["path", "asset", "clip"] as const).filter((k) => typeof i[k] === "string" && i[k]);
        if (sources.length !== 1) return errorResult("Give exactly one source: `path` (a file on this computer), `asset` (an asset id of this project) or `clip` (a clip id).");
        const p = presetOf(i.preset);
        if (p.error) return errorResult(p.error);
        const from: { path?: string; asset?: string; clip?: string } = {};
        if (i.path) {
          const abs = path.resolve(h.projectDir(), String(i.path));
          const st = existsSync(abs) ? statSync(abs) : null;
          if (!st) return errorResult(`There is no file at ${abs}.`);
          if (st.isFile() && !MEDIA_EXT.test(abs)) return errorResult(`${path.basename(abs)} is not a video, image or sound file the editor reads.`);
          if (st.isDirectory() && !existsSync(path.join(abs, "index.html")) && !existsSync(path.join(abs, "remotion.chris.json"))) return errorResult(`${path.basename(abs)} is a folder, not a file (only an animation folder can be added whole).`);
          from.path = abs;
        } else if (i.asset) {
          if (!h.project().assets.some((a) => a.id === i.asset)) return errorResult(`There is no asset "${String(i.asset)}" in this project.`);
          from.asset = String(i.asset);
        } else {
          if (!h.project().clips.some((c) => c.id === i.clip)) return errorResult(`There is no clip "${String(i.clip)}" on the timeline.`);
          from.clip = String(i.clip);
        }
        try {
          const r = await h.add({
            from,
            folder: String(i.folder ?? ""),
            name: i.name ? String(i.name) : undefined,
            meta: {
              ...(i.tags ? { tags: i.tags as string[] } : {}),
              ...(i.description ? { description: String(i.description) } : {}),
              ...(p.preset ? { preset: p.preset } : {}),
              ...(i.credit ? { credit: String(i.credit) } : {}),
              ...(i.license ? { license: String(i.license) } : {}),
              ...(i.source ? { source: String(i.source) } : {}),
            },
            allowDuplicate: !!i.allow_duplicate,
            noticeChroma: !p.preset && !from.clip,
          });
          if (r.duplicateOf) return textResult({ ok: true, duplicate_of: r.duplicateOf, note: "The same file is already in the resources: nothing was copied." });
          const folder = r.path.includes("/") ? r.path.slice(0, r.path.lastIndexOf("/")) : "";
          return textResult({ ok: true, path: r.path, folder, ...(r.noticed?.chroma ? { noticed: { chroma: r.noticed.chroma } } : {}), comes_with: presetText(await h.resolved(r.path)) });
        } catch (e) {
          return failure(e);
        }
      },
    },
    update_recurso: {
      description: DESC.update,
      shape: {
        path: z.string(),
        tags: z.array(z.string()).optional(),
        description: z.string().optional(),
        note: z.string().optional(),
        preset: z.record(z.string(), z.unknown()).nullable().optional(),
        move_to: z.string().optional(),
        credit: z.string().optional(),
        license: z.string().optional(),
        source: z.string().optional(),
        with: z.string().nullable().optional(),
        detect_chroma: z.boolean().optional(),
      },
      run: async (i) => {
        const rel = cleanRel(i.path);
        const st = await h.state();
        const isFolder = flatFolders(st.root).some((f) => f.path === rel);
        const isFile = flatItems(st.root).some((f) => f.path === rel);
        if (!isFolder && !isFile) return errorResult(`No such file or folder in the resources: ${rel || "(root)"}. Call list_recursos.`);
        const p = presetOf(i.preset);
        if (p.error) return errorResult(p.error);
        const meta: MetaPatch = {};
        for (const k of ["tags", "description", "note", "credit", "license", "source", "with"] as const) if (i[k] !== undefined) (meta as Record<string, unknown>)[k] = i[k];
        if (i.preset !== undefined) meta.preset = p.preset ?? null;
        try {
          const r = await h.update({ path: rel, meta, moveTo: i.move_to ? String(i.move_to) : undefined, detectChroma: !!i.detect_chroma });
          return textResult({ ok: true, path: r.path, comes_with: presetText(await h.resolved(r.path)) });
        } catch (e) {
          return failure(e);
        }
      },
    },
  };
  return {
    tools,
    label: (name, i) => {
      if (name === "list_recursos") return t("chatSrv.toolRecursos");
      if (name === "use_recurso") return t("chatSrv.toolUseRecurso", { base: base(i.path) });
      if (name === "add_recurso") return t("chatSrv.toolAddRecurso", { name: base(i.name ?? i.path ?? i.asset ?? i.clip) });
      if (name === "update_recurso") return t("chatSrv.toolUpdateRecurso", { base: base(i.path) || "/" });
      return undefined;
    },
  };
}
