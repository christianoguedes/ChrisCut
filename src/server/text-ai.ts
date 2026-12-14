/**
 * The AI jobs of the Text workspace (docs/TEXT-JOURNEY.md, 6.4): passages of a
 * file, summary to a target length, key words, highlights and translated captions.
 * Each is a one-shot Agent SDK query with no tools and a JSON answer (the same
 * pattern as transcript-analysis.ts), runs as a cancellable job and reports its
 * progress with the `text-ai` server event.
 *
 * Scaffold: `registerTextAiRoutes` is already called by server.ts with
 * everything the jobs need, and mounts no route yet.
 */
import type { Express } from "express";
import type { Sources } from "../core/edit.js";
import type { ScriptSources } from "../core/script.js";
import type { TranscriptBundle } from "../core/transcript.js";
import type { Project } from "../schema/project.js";
import type { AgentQuery } from "./chat.js";
import type { JobQueue } from "./jobs.js";
import type { UserSettings } from "./settings.js";
import type { ServerEvent } from "./types.js";

/** What the Text AI jobs get from the server. */
export interface TextAiHost {
  /** The project folder. */
  dir(): string;
  project(): Project;
  /** Probe info of the project's files (the `sources` of buildScript). */
  sources(): Sources;
  /** The cached transcript bundles of the files on the timeline (as the chat's get_script reads them). */
  scripts(): Promise<ScriptSources>;
  /** One file's cached bundle (null: not transcribed). */
  transcript(assetId: string): Promise<TranscriptBundle | null>;
  settings: UserSettings;
  jobs: JobQueue;
  agent: { query?: AgentQuery; executable?: () => string | undefined; env?: () => Record<string, string> };
  emit(ev: ServerEvent): void;
}

/** Mounts the /api/text-ai routes. `close()` aborts the jobs still running (server shutdown). */
export function registerTextAiRoutes(app: Express, host: TextAiHost): { close(): void } {
  void app;
  void host;
  return { close() {} };
}
