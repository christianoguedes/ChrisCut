/**
 * The user's settings over HTTP, shared by the editor's server and the
 * first-run setup (onboarding) server:
 *
 *   GET/PUT /api/settings · POST /api/settings/check-key · GET /api/settings/acceleration (GPU found)
 *   POST /api/settings/elevenlabs-keys {key, label?} | {fromEnv: true} | DELETE /api/settings/elevenlabs-keys/:id
 *   PUT  /api/settings/elevenlabs-keys/order {ids} | POST /api/settings/elevenlabs-keys/:id/test
 *   (the local transcription model's routes, /api/settings/whisper…, are in whisper.ts;
 *   the auto reframe model's, /api/settings/reframe-model…, in reframe-model.ts)
 *
 * The first-run setup's "download the reframe model" choice is the setting
 * `downloadReframeModel` (default true): a PUT that sets `onboarded: true`
 * while it is on starts that download (`reframeModel` option).
 *
 * Keys go in, never come back: the view only says where a key comes from
 * and its last characters.
 */
import path from "node:path";
import type { Express, NextFunction, Request, Response } from "express";
import { accelerationStatus, isAcceleration } from "../core/gpu.js";
import { CHAT_EFFORTS, CHAT_MODELS } from "./chat.js";
import { checkElevenLabsKey, ElevenLabsError, type ElevenFetch } from "./elevenlabs.js";
import { captionStylesOf, checkApiKey, type SettingsPatch, type UserSettings } from "./settings.js";
import { MAX_CAPTION_STYLES } from "../core/captions.js";
import { UPDATE_SETTING_KEYS } from "../core/app-update.js";
import type { AccelerationView, SettingsView } from "./types.js";
import { APP_VERSION } from "./version.js";
import { getLocale, isLocale } from "../i18n/index.js";
import { SubtitleStyleSchema } from "../schema/project.js";
import { checkCustomCaptionCode, checkCustomCaptionColors } from "../core/caption-custom.js";
import { t } from "../i18n/index.js";

class RouteError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

type StoredPreset = NonNullable<SettingsPatch["captionStyle"]>;

/** A caption look sent by the interface (`CaptionPreset`): only a look a project could hold is kept. Returns the error otherwise. */
function checkPreset(v: unknown): StoredPreset | string {
  const cs = v as { ref?: unknown; style?: unknown; custom?: unknown; place?: unknown } | null;
  const ok =
    !!cs &&
    typeof cs.ref === "number" &&
    cs.ref > 0 &&
    !!cs.style &&
    typeof cs.style === "object" &&
    SubtitleStyleSchema.safeParse(Object.fromEntries(Object.entries(cs.style).filter(([, x]) => x !== null))).success;
  if (!ok) return t("settingsSrv.badCaptionStyle");
  // A custom animation travels with its code: checked like the file itself (never run).
  const custom = cs.custom as { name?: unknown; code?: unknown; colors?: unknown; letters?: unknown } | undefined;
  if (custom !== undefined) {
    const bad =
      !custom ||
      typeof custom.name !== "string" ||
      !custom.name.trim() ||
      custom.name.length > 40 ||
      typeof custom.code !== "string" ||
      (custom.letters !== undefined && typeof custom.letters !== "boolean") ||
      checkCustomCaptionCode(custom.code) ||
      checkCustomCaptionColors(custom.colors);
    if (bad) return typeof bad === "string" ? bad : t("settingsSrv.badCaptionStyle");
  }
  // Position and width: numbers in the frame the look was saved in.
  const place = cs.place as Record<string, unknown> | undefined;
  if (place !== undefined) {
    const num = (x: unknown, positive = false) => typeof x === "number" && Number.isFinite(x) && (!positive || x > 0);
    const good =
      !!place &&
      typeof place === "object" &&
      num(place.w, true) &&
      num(place.h, true) &&
      (place.x === undefined || num(place.x)) &&
      (place.y === undefined || num(place.y)) &&
      (place.maxWidth === undefined || num(place.maxWidth, true)) &&
      (place.align === undefined || ["left", "center", "right"].includes(place.align as string));
    if (!good) return t("settingsSrv.badCaptionStyle");
  }
  return {
    ref: cs.ref as number,
    style: cs.style as Record<string, string | number | boolean | null>,
    ...(custom ? { custom: custom as NonNullable<StoredPreset["custom"]> } : {}),
    ...(place ? { place: place as NonNullable<StoredPreset["place"]> } : {}),
  };
}

export interface SettingsRoutesOptions {
  settings: UserSettings;
  /** The recursos folder in use. */
  recursosDir(): string;
  recursosDirIsDefault(): boolean;
  desktop?: boolean;
  /** Tests replace the call to Anthropic that checks a key. */
  keyCheck?: (key: string, model: string) => Promise<void>;
  elevenFetch: ElevenFetch;
  /** After a change is saved (the editor applies the default model to the open chat). */
  onPatch?: (patch: SettingsPatch) => Promise<void>;
  env?: NodeJS.ProcessEnv;
  /** The auto reframe model: its download starts when the setup is finished with `downloadReframeModel` on. */
  reframeModel?: { download(): Promise<void> };
  /** The footage search model: its download starts when the setup is finished with `downloadFootageModel` on. */
  footageModel?: { download(): Promise<void> };
  /** The speech meaning model: its download starts when the setup is finished with `downloadMeaningModel` on. */
  meaningModel?: { download(): Promise<void> };
  /** The model that reads the text on screen: its download starts when the setup is finished with `downloadScreenTextModel` on. */
  screenTextModel?: { download(): Promise<void> };
  /** The face model of "Who speaks": downloaded with the person detector (the same `downloadReframeModel` choice). */
  faceModel?: { download(): Promise<void> };
}

export function registerSettingsRoutes(app: Express, o: SettingsRoutesOptions): { view(): SettingsView } {
  const { settings } = o;
  const env = o.env ?? process.env;
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((e: unknown) => {
      if (e instanceof RouteError) res.status(e.status).json({ error: e.message });
      else next(e);
    });

  function view(): SettingsView {
    const v = settings.value;
    const key = settings.apiKey;
    return {
      model: v.model,
      effort: v.effort,
      recursosDir: o.recursosDir(),
      recursosDirIsDefault: o.recursosDirIsDefault(),
      proxySize: v.proxySize,
      animationPreview: v.animationPreview,
      acceleration: v.acceleration,
      apiKey: key ? { source: "settings", hint: `…${key.slice(-4)}` } : { source: env.ANTHROPIC_API_KEY ? "env" : "none" },
      agentAuth: v.agentAuth,
      agent: v.agent,
      onboarded: v.onboarded,
      locale: v.locale,
      captionFont: v.captionFont,
      captionStyle: v.captionStyle as SettingsView["captionStyle"],
      ...(() => {
        // Built from the old "my default" and the built-in styles when the settings have none yet.
        const { styles, defaultId } = captionStylesOf(v);
        return { captionStyles: styles.map((x) => ({ id: x.id, name: x.name, style: x.style as NonNullable<SettingsView["captionStyle"]> })), captionStyleDefault: defaultId };
      })(),
      captionStyleLast: v.captionStyleLast as SettingsView["captionStyleLast"],
      activeLocale: getLocale(),
      models: CHAT_MODELS,
      efforts: CHAT_EFFORTS,
      elevenLabsKeys: settings.elevenLabsSummary(),
      elevenLabsEnv: !!env.ELEVENLABS_API_KEY,
      transcribeEngine: v.transcribeEngine,
      downloadReframeModel: v.downloadReframeModel,
      backgroundOnBattery: v.backgroundOnBattery,
      importCopy: v.importCopy,
      visualLogAuto: v.visualLogAuto,
      memoryAuto: v.memoryAuto,
      externalMcp: v.externalMcp,
      downloadFootageModel: v.downloadFootageModel,
      downloadMeaningModel: v.downloadMeaningModel,
      downloadScreenTextModel: v.downloadScreenTextModel,
      footageIndexAuto: v.footageIndexAuto,
      updateCheck: v.updateCheck,
      updateDownload: v.updateDownload,
      updateInstallOnQuit: v.updateInstallOnQuit,
      updateOnBattery: v.updateOnBattery,
      updateNotifyResources: v.updateNotifyResources,
      updateExtras: v.updateExtras,
      settingsFile: settings.file,
      version: APP_VERSION,
      desktop: !!o.desktop,
    };
  }

  /** The language of the pages (web/src/i18n.ts asks before anything else). */
  app.get("/api/locale", (_req, res) => {
    res.json({ locale: getLocale() });
  });

  app.get("/api/settings", (_req, res) => {
    res.json(view());
  });

  app.get(
    "/api/settings/acceleration",
    wrap(async (_req, res) => {
      const st = await accelerationStatus();
      const v: AccelerationView = { ...st, platform: process.platform };
      res.json(v);
    }),
  );

  app.put(
    "/api/settings",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const patch: SettingsPatch = {};
      if (typeof b.model === "string") {
        if (!CHAT_MODELS.some((m) => m.id === b.model)) throw new RouteError(400, `modelo desconhecido: ${b.model}`);
        patch.model = b.model;
      }
      if (typeof b.effort === "string") patch.effort = b.effort as SettingsPatch["effort"];
      if (b.animationPreview === "live" || b.animationPreview === "wait") patch.animationPreview = b.animationPreview;
      if (typeof b.proxySize === "number") patch.proxySize = b.proxySize as SettingsPatch["proxySize"];
      if (b.acceleration !== undefined) {
        if (!isAcceleration(b.acceleration)) throw new RouteError(400, t("settingsSrv.badAccel", { acceleration: String(b.acceleration) }));
        patch.acceleration = b.acceleration;
      }
      if (typeof b.recursosDir === "string") {
        const dir = b.recursosDir.trim();
        if (dir && !path.isAbsolute(dir)) throw new RouteError(400, t("settingsSrv.fullPath"));
        patch.recursosDir = dir;
      }
      if (b.apiKey === null || typeof b.apiKey === "string") patch.apiKey = b.apiKey as string | null;
      if (b.agentAuth === "subscription" || b.agentAuth === "apiKey") patch.agentAuth = b.agentAuth;
      if (typeof b.agent === "string") patch.agent = b.agent as SettingsPatch["agent"];
      if (typeof b.onboarded === "boolean") patch.onboarded = b.onboarded;
      if (typeof b.downloadReframeModel === "boolean") patch.downloadReframeModel = b.downloadReframeModel;
      if (typeof b.backgroundOnBattery === "boolean") patch.backgroundOnBattery = b.backgroundOnBattery;
      if (typeof b.importCopy === "boolean") patch.importCopy = b.importCopy;
      if (typeof b.visualLogAuto === "boolean") patch.visualLogAuto = b.visualLogAuto;
      if (typeof b.memoryAuto === "boolean") patch.memoryAuto = b.memoryAuto;
      if (typeof b.externalMcp === "boolean") patch.externalMcp = b.externalMcp;
      if (typeof b.downloadFootageModel === "boolean") patch.downloadFootageModel = b.downloadFootageModel;
      if (typeof b.downloadMeaningModel === "boolean") patch.downloadMeaningModel = b.downloadMeaningModel;
      if (typeof b.downloadScreenTextModel === "boolean") patch.downloadScreenTextModel = b.downloadScreenTextModel;
      if (typeof b.footageIndexAuto === "boolean") patch.footageIndexAuto = b.footageIndexAuto;
      for (const k of UPDATE_SETTING_KEYS) if (typeof b[k] === "boolean") patch[k] = b[k] as boolean;
      if (b.locale === "auto" || isLocale(b.locale)) patch.locale = b.locale;
      if (b.transcribeEngine === "elevenlabs" || b.transcribeEngine === "local") patch.transcribeEngine = b.transcribeEngine;
      if (typeof b.captionFont === "string" && b.captionFont.trim() && b.captionFont.length <= 200) patch.captionFont = b.captionFont.trim();
      if (b.captionStyle !== undefined) {
        const r = checkPreset(b.captionStyle);
        if (typeof r === "string") return res.status(400).json({ error: r });
        patch.captionStyle = r;
      }
      if (b.captionStyleLast !== undefined) {
        const r = checkPreset(b.captionStyleLast);
        if (typeof r === "string") return res.status(400).json({ error: r });
        patch.captionStyleLast = r;
      }
      if (b.captionStyles !== undefined) {
        const list = b.captionStyles;
        if (!Array.isArray(list) || !list.length || list.length > MAX_CAPTION_STYLES) return res.status(400).json({ error: t("settingsSrv.badCaptionStyle") });
        const out: NonNullable<SettingsPatch["captionStyles"]> = [];
        for (const it of list as { id?: unknown; name?: unknown; style?: unknown }[]) {
          const name = typeof it?.name === "string" ? it.name.trim() : "";
          const ok = typeof it?.id === "string" && /^[\w-]{1,40}$/.test(it.id) && !out.some((x) => x.id === it.id) && name && name.length <= 60;
          if (!ok) return res.status(400).json({ error: t("settingsSrv.badCaptionStyle") });
          const r = checkPreset(it.style);
          if (typeof r === "string") return res.status(400).json({ error: r });
          out.push({ id: it.id as string, name, style: r });
        }
        patch.captionStyles = out;
      }
      if (b.captionStyleDefault !== undefined) {
        if (typeof b.captionStyleDefault !== "string" || !b.captionStyleDefault) return res.status(400).json({ error: t("settingsSrv.badCaptionStyle") });
        patch.captionStyleDefault = b.captionStyleDefault;
      }
      try {
        await settings.update(patch);
      } catch (e) {
        throw new RouteError(400, (e as Error).message);
      }
      await o.onPatch?.(patch);
      // The setup was finished with "download the reframe model" checked: in the background.
      if (patch.onboarded === true && settings.value.downloadReframeModel) {
        void o.reframeModel?.download();
        void o.faceModel?.download();
      }
      if (patch.onboarded === true && settings.value.downloadFootageModel) void o.footageModel?.download();
      if (patch.onboarded === true && settings.value.downloadMeaningModel) void o.meaningModel?.download();
      if (patch.onboarded === true && settings.value.downloadScreenTextModel) void o.screenTextModel?.download();
      res.json(view());
    }),
  );

  app.post(
    "/api/settings/check-key",
    wrap(async (req, res) => {
      const key = typeof req.body?.apiKey === "string" && req.body.apiKey.trim() ? req.body.apiKey.trim() : settings.apiKey;
      if (!key) throw new RouteError(400, t("settingsSrv.noKeyToTest"));
      try {
        await (o.keyCheck ?? checkApiKey)(key, settings.value.model);
      } catch (e) {
        throw new RouteError(400, (e as Error).message);
      }
      res.json({ ok: true });
    }),
  );

  // ---- ElevenLabs keys (transcription)
  app.post(
    "/api/settings/elevenlabs-keys",
    wrap(async (req, res) => {
      try {
        // {fromEnv: true}: keep the key of ELEVENLABS_API_KEY (offered by the setup when it finds one).
        if (req.body?.fromEnv === true) {
          if (!env.ELEVENLABS_API_KEY) throw new Error(t("settingsSrv.noElEnv"));
          await settings.addElevenLabsKey(env.ELEVENLABS_API_KEY.trim(), "ELEVENLABS_API_KEY");
        } else await settings.addElevenLabsKey(String(req.body?.key ?? ""), typeof req.body?.label === "string" ? req.body.label : undefined);
      } catch (e) {
        throw new RouteError(400, (e as Error).message);
      }
      res.json(view());
    }),
  );
  app.put(
    "/api/settings/elevenlabs-keys/order",
    wrap(async (req, res) => {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : null;
      if (!ids) throw new RouteError(400, "missing `ids`");
      try {
        await settings.orderElevenLabsKeys(ids);
      } catch (e) {
        throw new RouteError(400, (e as Error).message);
      }
      res.json(view());
    }),
  );
  app.delete(
    "/api/settings/elevenlabs-keys/:id",
    wrap(async (req, res) => {
      try {
        await settings.removeElevenLabsKey(String(req.params.id));
      } catch (e) {
        throw new RouteError(404, (e as Error).message);
      }
      res.json(view());
    }),
  );
  app.post(
    "/api/settings/elevenlabs-keys/:id/test",
    wrap(async (req, res) => {
      const k = settings.elevenLabsKeys.find((x) => x.id === req.params.id);
      if (!k) throw new RouteError(404, t("settingsSrv.noSuchKey"));
      try {
        const r = await checkElevenLabsKey(o.elevenFetch, k.key);
        await settings.markElevenLabsKey(k.id, { ok: true });
        res.json({ ok: true, detail: r.detail });
      } catch (e) {
        if (e instanceof ElevenLabsError) {
          // Only problems of the key itself are recorded on it (not an outage of the service).
          if (e.nextKey) await settings.markElevenLabsKey(k.id, { error: e.message });
          throw new RouteError(400, e.nextKey ? t("settingsSrv.keyProblem", { message: e.message }) : t("settingsSrv.cantTest", { message: e.message }));
        }
        throw new RouteError(502, t("settingsSrv.elUnreachable", { message: (e as Error).message }));
      }
    }),
  );

  return { view };
}
