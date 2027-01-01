/**
 * User settings (not part of any project): the Claude API key, the default
 * model and effort of the chat, the chat's assistant (and model per
 * assistant), the recursos folder, the preview quality and whether the
 * first-run setup was done (onboarded).
 *
 * Stored in a JSON file per user (Windows: %APPDATA%\ChrisCut\settings.json;
 * elsewhere ~/.config/ChrisCut/settings.json; or CHRISCUT_SETTINGS).
 * The API key goes through a SecretStore: the desktop app encrypts it with the
 * operating system (Electron safeStorage / Windows DPAPI); without one it is
 * kept in a separate file readable only by the user.
 *
 * The ElevenLabs keys (transcription) are a list, tried in order: the whole
 * list (key, label, last error, last use) is one JSON value in a second
 * SecretStore ("elevenlabs-keys"), never in settings.json.
 *
 * Google Drive: the OAuth client ID and the Cloud project number may sit in
 * settings.json; the client secret, the Picker API key and the refresh token
 * (with the account's email) are one JSON value
 * in a third SecretStore ("google-drive").
 *
 * API keys of the other assistants' providers (openai, google, openrouter…)
 * are one JSON map in a fourth SecretStore ("agent-keys").
 */
import { existsSync } from "node:fs";
import { appConfigDir } from "./app-dirs.js";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { ChatEffort, ElevenLabsKeySummary } from "./types.js";
import { LOCALES, t, tIn, type MessageKey } from "../i18n/index.js";
import { builtinCaptionStyles, MAX_CAPTION_STYLES, type CaptionPreset, type SavedCaptionStyle } from "../core/captions.js";

/** "free": the user declared Remotion's free license (individual, company of up to 3 people, non-profit); "company": their Company License key. */
export interface RemotionLicense {
  kind: "free" | "company";
  key?: string;
}

export interface SecretStore {
  get(): Promise<string | null>;
  set(value: string | null): Promise<void>;
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const satisfies readonly ChatEffort[];

/** A `CaptionPreset` (src/core/captions.ts) as stored in the settings. */
const CaptionPresetSchema = z.object({
  ref: z.number().positive(),
  style: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  /** A custom caption animation (animation "custom"), with its code: written into a project when applied. */
  custom: z
    .object({
      name: z.string().min(1).max(40),
      code: z.string().max(64 * 1024),
      colors: z.record(z.string(), z.object({ label: z.string(), value: z.string() })).optional(),
      letters: z.boolean().optional(),
    })
    .optional(),
  /** Position and width in the frame the look was saved in. */
  place: z
    .object({
      w: z.number().positive(),
      h: z.number().positive(),
      x: z.number().finite().optional(),
      y: z.number().finite().optional(),
      maxWidth: z.number().positive().optional(),
      align: z.enum(["left", "center", "right"]).optional(),
    })
    .optional(),
});

export const SettingsSchema = z.object({
  model: z.string().min(1).default("claude-sonnet-5-5"),
  effort: z.enum(EFFORTS).default("medium"),
  /** Folder of reusable media; unset = Documents/ChrisCut/Recursos. */
  recursosDir: z.string().optional(),
  /** Short side of new preview proxies. */
  proxySize: z.union([z.literal(480), z.literal(720), z.literal(1080)]).default(720),
  /** Video encoding: the graphics card when there is a usable one ("gpu"), or always the processor ("cpu"). */
  acceleration: z.enum(["gpu", "cpu"]).default("gpu"),
  /** How Claude Code signs in: the user's Claude subscription (claude auth login) or the saved API key. */
  agentAuth: z.enum(["subscription", "apiKey"]).default("subscription"),
  /** Google Drive: OAuth client ID typed in Settings (the secret goes to the SecretStore). */
  googleClientId: z.string().optional(),
  /** Google Picker: number of the Google Cloud project (app id). */
  googleAppId: z.string().optional(),
  /** The first-run setup (onboarding) was finished or skipped. */
  onboarded: z.boolean().default(false),
  /** Assistant used by the chat: Claude Code (Agent SDK) or an ACP agent. */
  agent: z.enum(["claude", "codex", "gemini", "opencode"]).default("claude"),
  /** Claude models the account can use, as Claude Code last reported them (the chat's menu shows only these). */
  claudeModels: z.array(z.string()).optional(),
  /** Last model chosen for each ACP agent (ids as the agent reports them). */
  agentModels: z.record(z.string(), z.string()).default({}),
  /** Transcription engine used when the person does not choose one: ElevenLabs (online) or Whisper on this computer. */
  transcribeEngine: z.enum(["elevenlabs", "local"]).default("elevenlabs"),
  /** First-run setup choice: download the auto reframe model (YOLOX) when the setup is finished. */
  downloadReframeModel: z.boolean().default(true),
  /** First-run setup choice: download the footage search model (SigLIP 2, about 750 MB) when the setup is finished. Offered, not pre-ticked. */
  downloadFootageModel: z.boolean().default(false),
  /** First-run setup choice: download the speech meaning model (gte-multilingual-base, about 345 MB) when the setup is finished. Offered, not pre-ticked. */
  downloadMeaningModel: z.boolean().default(false),
  /** First-run setup choice: download the model that reads the text on screen (PP-OCRv6 small, about 31 MB) when the setup is finished. Pre-ticked: small, and it gives the assistant what is written in the footage. */
  downloadScreenTextModel: z.boolean().default(true),
  /** Footage search: index the project's media on its own, in the background, once the model is downloaded. */
  footageIndexAuto: z.boolean().default(true),
  /** Language of the app: "auto" follows the system's. */
  locale: z.enum(["auto", "en-US", "pt-BR", "es", "zh-CN"]).default("auto"),
  /** Animations in the preview: live while their video is prepared, or wait for the video (slow computers). */
  animationPreview: z.enum(["live", "wait"]).default("live"),
  /** Background work the app does on its own (the footage index, the automatic visual log) also runs on battery. */
  backgroundOnBattery: z.boolean().default(false),
  /** Desktop app: a file dragged in is copied into the project's media folder (default: referenced where it is, like "＋"). */
  importCopy: z.boolean().default(false),
  /** The app makes the visual log (what is seen) of the media on the timeline by itself, with the assistant in use. */
  visualLogAuto: z.boolean().default(true),
  /** After a conversation the app looks once more for preferences worth saving in the memories, with the assistant in use ("Learn by itself"). */
  memoryAuto: z.boolean().default(true),
  /** Other programs on this computer may use the editor's tools over MCP (src/server/external-mcp.ts). Off unless the person turns it on. */
  externalMcp: z.boolean().default(false),
  /** The local port those programs connect to: fixed, so the address a person gave their agent keeps working. */
  externalMcpPort: z.number().int().min(1024).max(65535).default(4810),
  /** Caption font for new projects and the "default style" button (a family installed on this computer). */
  captionFont: z.string().min(1).max(200).optional(),
  /** "Save as my default" caption look (`CaptionPreset` of src/core/captions.ts): kept as the look of the default saved style, so an older app still finds it. */
  captionStyle: CaptionPresetSchema.optional(),
  /** Saved caption styles (S3 "My styles"), at most 24; built from `captionStyle` and the built-in ones when missing (`captionStylesOf`). */
  captionStyles: z
    .array(z.object({ id: z.string().min(1).max(40), name: z.string().min(1).max(60), style: CaptionPresetSchema }))
    .max(MAX_CAPTION_STYLES)
    .optional(),
  /** Id of the default saved style: used by Automatic and by new projects. */
  captionStyleDefault: z.string().min(1).max(40).optional(),
  /** The last caption look the person used, saved as a style or not (D2): new projects and the Text workspace start from it. */
  captionStyleLast: CaptionPresetSchema.optional(),
  /** Updates (docs/PLAN-AUTO-UPDATE.md): look for a new version by itself. */
  updateCheck: z.boolean().default(true),
  /** Download a new version in the background (only what changed). */
  updateDownload: z.boolean().default(true),
  /** Install a downloaded version when the app quits. */
  updateInstallOnQuit: z.boolean().default(true),
  /** The update's download (and the extra resources) also run on battery. */
  updateOnBattery: z.boolean().default(false),
  /** "What's new" offers the models a version brings. */
  updateNotifyResources: z.boolean().default(true),
  /** "Always download extra resources": every optional model, new or updated, by itself (off by default). */
  updateExtras: z.boolean().default(false),
  /** The last version "What's new" was shown (or recorded) for. */
  updateSeenVersion: z.string().max(40).optional(),
});
export type Settings = z.output<typeof SettingsSchema>;
export type SettingsPatch = Partial<Settings> & { apiKey?: string | null };

/** One saved ElevenLabs key (only inside the server and its SecretStore). */
export interface ElevenLabsKey {
  id: string;
  key: string;
  label?: string;
  lastError?: string;
  lastUsedAt?: number;
}

const ElevenLabsKeysSchema = z.array(
  z.object({ id: z.string().min(1), key: z.string().min(1), label: z.string().optional(), lastError: z.string().optional(), lastUsedAt: z.number().optional() }),
);

/** Google Drive secrets (only inside the server and its SecretStore). */
export interface GoogleSecrets {
  clientSecret?: string;
  refreshToken?: string;
  email?: string;
  /** API key of the Google Picker. */
  pickerApiKey?: string;
}

/** What the UI may see of a key: never the key itself. */
export function keySummary(k: ElevenLabsKey): ElevenLabsKeySummary {
  return { id: k.id, hint: `…${k.key.slice(-4)}`, label: k.label, lastError: k.lastError, lastUsedAt: k.lastUsedAt };
}

/** Settings file chosen by the environment (CHRISCUT_SETTINGS; CHRIS_EDITOR_SETTINGS from before the rename). */
const envSettings = (): string | undefined => process.env.CHRISCUT_SETTINGS || process.env.CHRIS_EDITOR_SETTINGS || undefined;

export function defaultSettingsDir(): string {
  const env = envSettings();
  return env ? path.dirname(path.resolve(env)) : appConfigDir();
}

export function defaultSettingsFile(): string {
  const env = envSettings();
  return env ? path.resolve(env) : path.join(defaultSettingsDir(), "settings.json");
}

/** Plain file next to the settings, readable only by the user (no OS keychain). */
export function fileSecretStore(file: string): SecretStore {
  return {
    async get() {
      try {
        return (await readFile(file, "utf8")).trim() || null;
      } catch {
        return null;
      }
    },
    async set(value) {
      if (!value) return void (await rm(file, { force: true }));
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, value, { encoding: "utf8", mode: 0o600 });
      await chmod(file, 0o600).catch(() => {});
    },
  };
}

export class UserSettings {
  private data: Settings = SettingsSchema.parse({});
  private key: string | null = null;
  private listeners = new Set<(s: Settings, keyChanged: boolean) => void>();

  constructor(
    readonly file: string = defaultSettingsFile(),
    private readonly secrets: SecretStore = fileSecretStore(path.join(path.dirname(file), "anthropic-key")),
    private readonly elevenSecrets: SecretStore = fileSecretStore(path.join(path.dirname(file), "elevenlabs-keys")),
    private readonly googleStore: SecretStore = fileSecretStore(path.join(path.dirname(file), "google-drive")),
    private readonly agentKeysStore: SecretStore = fileSecretStore(path.join(path.dirname(file), "agent-keys")),
    private readonly remotionStore: SecretStore = fileSecretStore(path.join(path.dirname(file), "remotion-license")),
    private readonly externalStore: SecretStore = fileSecretStore(path.join(path.dirname(file), "external-mcp")),
  ) {}

  private externalToken: string | null = null;

  /** The key other programs present to use the editor's tools (a secret: never in settings.json). Null until one was made. */
  get externalMcpToken(): string | null {
    return this.externalToken;
  }

  /** Makes a new key; the old one stops working at once. */
  async newExternalMcpToken(): Promise<string> {
    this.externalToken = randomBytes(24).toString("hex");
    await this.externalStore.set(this.externalToken);
    return this.externalToken;
  }

  private remotion: RemotionLicense | null = null;

  /** The Remotion license the user declared when installing it (the key is a secret: never in settings.json). */
  get remotionLicense(): RemotionLicense | null {
    return this.remotion ? { ...this.remotion } : null;
  }

  async setRemotionLicense(l: RemotionLicense | null): Promise<void> {
    if (l?.kind === "company" && (!l.key?.trim() || /\s/.test(l.key.trim()))) throw new Error(t("settingsSrv.noSpaces"));
    this.remotion = l ? (l.kind === "company" ? { kind: "company", key: l.key!.trim() } : { kind: "free" }) : null;
    await this.remotionStore.set(this.remotion ? JSON.stringify(this.remotion) : null);
  }

  /** API keys of the other assistants (OpenAI, Google…), by provider. */
  private agentKeyMap: Record<string, string> = {};
  private agentKeysWrite: Promise<unknown> = Promise.resolve();

  /** Saved API key of a provider ("openai", "google", "openrouter"…), or undefined. */
  agentKey(provider: string): string | undefined {
    return this.agentKeyMap[provider];
  }

  /** Providers with a saved key. */
  agentKeyProviders(): string[] {
    return Object.keys(this.agentKeyMap);
  }

  /** Saves (or with null/"" removes) the API key of a provider. */
  async setAgentKey(provider: string, key: string | null): Promise<void> {
    if (!/^[a-z0-9-]{2,30}$/.test(provider)) throw new Error(`fornecedor desconhecido: ${provider}`);
    const k = key?.trim() || null;
    if (k && /\s/.test(k)) throw new Error(t("settingsSrv.noSpaces"));
    const next = { ...this.agentKeyMap };
    if (k) next[provider] = k;
    else delete next[provider];
    this.agentKeyMap = next;
    const value = Object.keys(next).length ? JSON.stringify(next) : null;
    const run = this.agentKeysWrite.then(() => this.agentKeysStore.set(value));
    this.agentKeysWrite = run.catch(() => {});
    await run;
  }

  private google: GoogleSecrets = {};
  private googleWrite: Promise<unknown> = Promise.resolve();

  /** Google Drive secrets (a copy). */
  get googleSecrets(): GoogleSecrets {
    return { ...this.google };
  }

  /** Changes Google Drive secrets: `null` or "" removes a value. */
  async setGoogleSecrets(patch: { [K in keyof GoogleSecrets]?: string | null }): Promise<void> {
    const next: GoogleSecrets = { ...this.google };
    for (const [k, v] of Object.entries(patch) as [keyof GoogleSecrets, string | null | undefined][]) {
      if (v === undefined) continue;
      if (v) next[k] = v;
      else delete next[k];
    }
    this.google = next;
    const value = Object.keys(next).length ? JSON.stringify(next) : null;
    const run = this.googleWrite.then(() => this.googleStore.set(value));
    this.googleWrite = run.catch(() => {});
    await run;
  }

  private eleven: ElevenLabsKey[] = [];
  /** Writes of the key list, one after the other. */
  private elevenWrite: Promise<unknown> = Promise.resolve();

  async load(): Promise<this> {
    if (existsSync(this.file)) {
      try {
        this.data = SettingsSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
      } catch {
        /* broken file: defaults; it is rewritten on the next change */
      }
    }
    this.key = await this.secrets.get();
    try {
      const raw = await this.elevenSecrets.get();
      this.eleven = raw ? ElevenLabsKeysSchema.parse(JSON.parse(raw)) : [];
    } catch {
      this.eleven = [];
    }
    try {
      const raw = await this.googleStore.get();
      const g = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      this.google = {};
      for (const k of ["clientSecret", "refreshToken", "email", "pickerApiKey"] as const) if (typeof g[k] === "string" && g[k]) this.google[k] = g[k] as string;
    } catch {
      this.google = {};
    }
    try {
      const raw = await this.remotionStore.get();
      const r = raw ? (JSON.parse(raw) as Partial<RemotionLicense>) : null;
      this.remotion = r?.kind === "free" ? { kind: "free" } : r?.kind === "company" && typeof r.key === "string" && r.key ? { kind: "company", key: r.key } : null;
    } catch {
      this.remotion = null;
    }
    try {
      const raw = (await this.externalStore.get())?.trim();
      this.externalToken = raw && /^[0-9a-f]{32,}$/.test(raw) ? raw : null;
    } catch {
      this.externalToken = null;
    }
    try {
      const raw = await this.agentKeysStore.get();
      const m = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      this.agentKeyMap = Object.fromEntries(Object.entries(m).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1]));
    } catch {
      this.agentKeyMap = {};
    }
    return this;
  }

  /** ElevenLabs keys in the order they are tried (copies, with the keys). */
  get elevenLabsKeys(): ElevenLabsKey[] {
    return this.eleven.map((k) => ({ ...k }));
  }

  /** The list as the UI sees it. */
  elevenLabsSummary(): ElevenLabsKeySummary[] {
    return this.eleven.map(keySummary);
  }

  private saveEleven(): Promise<void> {
    const value = this.eleven.length ? JSON.stringify(this.eleven) : null;
    const run = this.elevenWrite.then(() => this.elevenSecrets.set(value));
    this.elevenWrite = run.catch(() => {});
    return run;
  }

  /** Adds a key at the end of the list (the same key again only updates its label). Returns its id. */
  async addElevenLabsKey(key: string, label?: string): Promise<string> {
    const k = key.trim();
    if (!k) throw new Error(t("settingsSrv.pasteEl"));
    if (/\s/.test(k)) throw new Error(t("settingsSrv.noSpaces"));
    const lbl = label?.trim() || undefined;
    const existing = this.eleven.find((x) => x.key === k);
    if (existing) {
      if (lbl) existing.label = lbl;
      await this.saveEleven();
      return existing.id;
    }
    const id = randomUUID().slice(0, 8);
    this.eleven.push({ id, key: k, label: lbl });
    await this.saveEleven();
    return id;
  }

  async removeElevenLabsKey(id: string): Promise<void> {
    const before = this.eleven.length;
    this.eleven = this.eleven.filter((k) => k.id !== id);
    if (this.eleven.length === before) throw new Error(t("settingsSrv.noSuchKey"));
    await this.saveEleven();
  }

  /** New order: `ids` first, in that order; keys not listed keep their relative order after them. */
  async orderElevenLabsKeys(ids: string[]): Promise<void> {
    const byId = new Map(this.eleven.map((k) => [k.id, k]));
    for (const id of ids) if (!byId.has(id)) throw new Error(`chave desconhecida: ${id}`);
    const first = [...new Set(ids)].map((id) => byId.get(id)!);
    this.eleven = [...first, ...this.eleven.filter((k) => !first.includes(k))];
    await this.saveEleven();
  }

  /** Records the outcome of a call with a key: success clears its error and sets lastUsedAt. */
  async markElevenLabsKey(id: string, outcome: { ok: true } | { error: string }): Promise<void> {
    const k = this.eleven.find((x) => x.id === id);
    if (!k) return;
    if ("ok" in outcome) {
      delete k.lastError;
      k.lastUsedAt = Date.now();
    } else k.lastError = outcome.error;
    await this.saveEleven();
  }

  get value(): Settings {
    return this.data;
  }

  /** Key saved in the settings (null: use ANTHROPIC_API_KEY or `ant auth login`). */
  get apiKey(): string | null {
    return this.key;
  }

  on(fn: (s: Settings, keyChanged: boolean) => void): void {
    this.listeners.add(fn);
  }

  private writing: Promise<unknown> = Promise.resolve();

  /**
   * Changes and saves the settings. Updates run one at a time, each from the
   * last one's result: two at once (a switch in Settings while the updater
   * records a version) would share the temporary file and lose a change.
   */
  update(patch: SettingsPatch): Promise<Settings> {
    const run = this.writing.then(() => this.apply(patch));
    this.writing = run.catch(() => {});
    return run;
  }

  private async apply(patch: SettingsPatch): Promise<Settings> {
    const { apiKey, ...rest } = patch;
    const next = SettingsSchema.parse({ ...this.data, ...rest });
    // Another sign-in (subscription or key) may reach other models: the list is learned again.
    if ((rest.agentAuth && rest.agentAuth !== this.data.agentAuth) || (apiKey !== undefined && (apiKey?.trim() || null) !== this.key)) delete next.claudeModels;
    if (next.recursosDir === "") delete next.recursosDir;
    if (next.googleClientId !== undefined) next.googleClientId = next.googleClientId.trim();
    if (next.googleClientId === "") delete next.googleClientId;
    if (next.googleAppId !== undefined) next.googleAppId = next.googleAppId.trim();
    if (next.googleAppId === "") delete next.googleAppId;
    syncCaptionStyles(this.data, rest, next);
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
    await rename(tmp, this.file);
    this.data = next;
    let keyChanged = false;
    if (apiKey !== undefined) {
      const k = apiKey?.trim() || null;
      await this.secrets.set(k);
      keyChanged = k !== this.key;
      this.key = k;
    }
    for (const fn of this.listeners) fn(next, keyChanged);
    return next;
  }
}

/** Checks an API key with a cheap call (models.retrieve). */
export async function checkApiKey(key: string, model: string): Promise<void> {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  try {
    await new Anthropic({ apiKey: key }).models.retrieve(model);
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === 401 || status === 403) throw new Error(t("settingsSrv.badKey"));
    if (status === 404) return; // valid key, model not visible to it
    throw new Error(t("settingsSrv.cantTestKey", { message: (e as Error).message }));
  }
}

/** The message of each built-in style's name (`builtinCaptionStyles` ids). */
const BUILTIN_NAMES = {
  mine: "captionStyle.builtin_mine",
  reels: "captionStyle.builtin_reels",
  minimal: "captionStyle.builtin_minimal",
  box: "captionStyle.builtin_box",
} as const satisfies Record<string, MessageKey>;

/**
 * The name a saved style shows (W6, spec 9.2): a built-in style whose name is still
 * its shipped name, in any of the app's languages, follows the app's language; once
 * the person renames it, their name stays.
 */
export function captionStyleName(id: string, name: string): string {
  const key = (BUILTIN_NAMES as Record<string, MessageKey>)[id];
  if (!key) return name;
  const n = name.trim();
  return LOCALES.some((l) => tIn(l.id, key) === n) ? t(key) : name;
}

/**
 * The saved caption styles and the default one. When the settings have none
 * yet (older settings), they are built: the old single "my default"
 * (`captionStyle`, with `captionFont`) becomes "My style" and the default,
 * then the other built-in styles. Names in the app's language: a built-in
 * style the person never renamed follows it (`captionStyleName`). Nothing is
 * written: the list is stored the first time the person changes it.
 */
export function captionStylesOf(s: Pick<Settings, "captionStyles" | "captionStyleDefault" | "captionStyle" | "captionFont">): { styles: SavedCaptionStyle[]; defaultId: string } {
  const styles: SavedCaptionStyle[] = s.captionStyles?.length
    ? (s.captionStyles as SavedCaptionStyle[]).map((x) => ({ ...x, name: captionStyleName(x.id, x.name) }))
    : builtinCaptionStyles({ myStyle: s.captionStyle as CaptionPreset | undefined, captionFont: s.captionFont }).map((x) => ({ id: x.id, name: x.name, style: x.style }));
  const defaultId = styles.some((x) => x.id === s.captionStyleDefault) ? s.captionStyleDefault! : styles[0].id;
  return { styles, defaultId };
}

/** The look a new project starts with: the last one used (D2), else the default style. */
export function newProjectCaptionStyle(s: Pick<Settings, "captionStyles" | "captionStyleDefault" | "captionStyle" | "captionFont" | "captionStyleLast">): CaptionPreset | undefined {
  if (s.captionStyleLast) return s.captionStyleLast as CaptionPreset;
  if (!s.captionStyles?.length) return s.captionStyle as CaptionPreset | undefined;
  const { styles, defaultId } = captionStylesOf(s);
  return styles.find((x) => x.id === defaultId)?.style;
}

/**
 * Keeps the old single "my default" (`captionStyle` and `captionFont`) the
 * look of the default saved style, both ways: a new list or default writes
 * it; an old-style save ("save as my default", or an older app) changes the
 * default style's look.
 */
function syncCaptionStyles(before: Settings, patch: Partial<Settings>, next: Settings): void {
  if (patch.captionStyles !== undefined || patch.captionStyleDefault !== undefined) {
    const { styles, defaultId } = captionStylesOf(next);
    next.captionStyles = styles.map((x) => ({ id: x.id, name: x.name, style: x.style as NonNullable<Settings["captionStyle"]> }));
    next.captionStyleDefault = defaultId;
    const def = styles.find((x) => x.id === defaultId)!.style;
    next.captionStyle = def as NonNullable<Settings["captionStyle"]>;
    if (typeof def.style.fontFamily === "string" && def.style.fontFamily) next.captionFont = def.style.fontFamily;
  } else if (patch.captionStyle !== undefined && before.captionStyles?.length) {
    const { defaultId } = captionStylesOf(before);
    next.captionStyles = before.captionStyles.map((x) => (x.id === defaultId ? { ...x, style: patch.captionStyle! } : x));
    next.captionStyleDefault = defaultId;
  }
}
