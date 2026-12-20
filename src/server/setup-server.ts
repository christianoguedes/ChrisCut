/**
 * The first-run setup (onboarding) server: the web UI plus the settings and
 * AI-assistant routes, without a project. The desktop app opens it before
 * the start screen while `settings.onboarded` is false, and again from the
 * menu (Help › First-run setup). In development:
 * `npm run dev -- setup` opens it in the browser.
 *
 *   GET /onboarding.html          the setup page (dist/web)
 *   /api/settings…                see settings-routes.ts
 *   /api/agents…, /api/agent…     see agents-routes.ts
 *   /api/remotion…                see remotion-routes.ts
 *   /api/settings/reframe-model…  see reframe-model.ts (finishing the setup with
 *                                 `downloadReframeModel` on starts the download)
 *   /api/settings/footage-model…  see footage-model.ts (the same, with `downloadFootageModel`)
 *   /api/settings/meaning-model…  see meaning-model.ts (the same, with `downloadMeaningModel`)
 *   /api/settings/screen-text-model…  see screen-text-model.ts (the same, with `downloadScreenTextModel`)
 *   /api/settings/face-model…     see face-model.ts (the face model of "Who speaks": with `downloadReframeModel`)
 */
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import { AgentManager, type AgentManagerOptions } from "./agents.js";
import { registerAgentRoutes } from "./agents-routes.js";
import { RemotionKit, type RemotionKitOptions } from "./remotion-kit.js";
import { applyRemotion, registerRemotionRoutes } from "./remotion-routes.js";
import { agentEnv } from "./claude-code.js";
import type { ElevenFetch } from "./elevenlabs.js";
import { netFetch } from "./net.js";
import { defaultRecursosDir } from "./recursos.js";
import { registerSettingsRoutes } from "./settings-routes.js";
import { reframeModelDir, reframeModelFor, registerReframeModelRoutes, type ReframeModelOptions } from "./reframe-model.js";
import { footageModelDir, footageModelFor, registerFootageModelRoutes, type FootageModelOptions } from "./footage-model.js";
import { meaningModelDir, meaningModelFor, registerMeaningModelRoutes, type MeaningModelOptions } from "./meaning-model.js";
import { registerScreenTextModelRoutes, screenTextModelDir, screenTextModelFor, type ScreenTextModelOptions } from "./screen-text-model.js";
import { faceModelDir, faceModelFor, registerFaceModelRoutes, type FaceModelOptions } from "./face-model.js";
import { followLocaleSetting } from "./locale.js";
import type { UserSettings } from "./settings.js";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "web");

export interface SetupServerOptions {
  settings: UserSettings;
  agents?: Partial<AgentManagerOptions>;
  openExternal?: (url: string) => void;
  desktop?: boolean;
  elevenLabsFetch?: ElevenFetch;
  keyCheck?: (key: string, model: string) => Promise<void>;
  /** Claude Code's sign-in status (tests fake it). */
  agentAuthStatus?: () => Promise<{ loggedIn: boolean; authMethod?: string; email?: string; error?: string }>;
  port?: number;
  /** Remotion install: overrides for tests. */
  remotionKit?: Partial<RemotionKitOptions>;
  /** Auto reframe detector model: overrides for tests (fake model server; never the real one). */
  reframeModel?: Partial<ReframeModelOptions>;
  /** Footage search model: overrides for tests (fake model server; never the real one). */
  footageModel?: Partial<FootageModelOptions>;
  meaningModel?: Partial<MeaningModelOptions>;
  screenTextModel?: Partial<ScreenTextModelOptions>;
  /** Tests: the face model's fake server. */
  faceModel?: Partial<FaceModelOptions>;
}

export async function startSetupServer(o: SetupServerOptions): Promise<{ url: string; agents: AgentManager; close: () => Promise<void> }> {
  const { settings } = o;
  followLocaleSetting(settings);
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  if (existsSync(WEB_DIR)) app.use(express.static(WEB_DIR, { index: "onboarding.html" }));
  const agents = new AgentManager({
    dir: path.join(path.dirname(settings.file), "agentes"),
    savedKey: (p) => (p === "anthropic" ? (settings.apiKey ?? undefined) : settings.agentKey(p)),
    claudeKeyActive: () => settings.value.agentAuth === "apiKey",
    ...o.agents,
  });
  const recursosDir = () => path.resolve(settings.value.recursosDir || defaultRecursosDir());
  const reframeModel = reframeModelFor({ dir: reframeModelDir(settings.file), ...o.reframeModel });
  registerReframeModelRoutes(app, reframeModel);
  const footageModel = footageModelFor({ dir: footageModelDir(settings.file), ...o.footageModel });
  registerFootageModelRoutes(app, footageModel);
  const meaningModel = meaningModelFor({ dir: meaningModelDir(settings.file), ...o.meaningModel });
  registerMeaningModelRoutes(app, meaningModel);
  const screenTextModel = screenTextModelFor({ dir: screenTextModelDir(settings.file), ...o.screenTextModel });
  registerScreenTextModelRoutes(app, screenTextModel);
  const faceModel = faceModelFor({ dir: faceModelDir(settings.file), ...o.faceModel });
  registerFaceModelRoutes(app, faceModel);
  registerSettingsRoutes(app, {
    settings,
    reframeModel,
    footageModel,
    meaningModel,
    screenTextModel,
    faceModel,
    recursosDir,
    recursosDirIsDefault: () => !settings.value.recursosDir,
    desktop: o.desktop,
    keyCheck: o.keyCheck,
    elevenFetch: o.elevenLabsFetch ?? netFetch,
  });
  const routes = registerAgentRoutes(app, {
    agents,
    settings,
    env: () => agentEnv({ binDir: path.join(path.dirname(settings.file), "bin"), apiKey: settings.value.agentAuth === "apiKey" ? settings.apiKey : null }),
    openExternal: o.openExternal,
    claudeStatus: o.agentAuthStatus,
  });
  const remotionKit = new RemotionKit({ dir: path.join(path.dirname(settings.file), "remotion"), ...o.remotionKit });
  applyRemotion(remotionKit, settings);
  registerRemotionRoutes(app, { kit: remotionKit, settings });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: (err as Error).message });
  });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(o.port ?? 0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    agents,
    close: async () => {
      routes.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
