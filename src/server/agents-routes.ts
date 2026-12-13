/**
 * Routes of the assistants (shared by the editor's server and the first-run
 * setup's server):
 *
 *   GET    /api/agents                       every assistant: install, sign-in, ready
 *   POST   /api/agents/:id/install           download the tested version (progress in GET)
 *   DELETE /api/agents/:id                   remove the app's own copy
 *   POST   /api/agents/:id/login {method?}   sign in through the agent (ACP authenticate)
 *   POST   /api/agents/:id/login/cancel
 *   PUT    /api/agents/keys/:provider {key} | {fromEnv}  save (or with null remove) an API key, or keep one of an env var
 *   GET    /api/agent · POST /api/agent/login | /login/code | /login/cancel | /logout
 *                                            Claude Code's own sign-in (claude auth login)
 */
import os from "node:os";
import type { Express, NextFunction, Request, Response } from "express";
import { AcpConnection } from "./acp.js";
import { AGENT_IDS, type AgentId, type AgentManager } from "./agents.js";
import { authStatus, LoginFlow, logout } from "./claude-code.js";
import type { UserSettings } from "./settings.js";
import type { AgentStatus } from "./types.js";
import { t } from "../i18n/index.js";

class RouteError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Sign-in method tried first for each ACP agent. */
const PREFERRED_LOGIN: Partial<Record<AgentId, string[]>> = { codex: ["chat-gpt", "chatgpt"], gemini: ["oauth-personal"] };

export interface AgentRoutesOptions {
  agents: AgentManager;
  settings: UserSettings;
  /** Base environment of agent processes (PATH with ffmpeg and hyperframes…). */
  env: () => Record<string, string>;
  openExternal?: (url: string) => void;
  /** Claude Code's sign-in status (tests fake it). */
  claudeStatus?: () => Promise<{ loggedIn: boolean; authMethod?: string; email?: string; error?: string }>;
  /** Claude Code's sign-in changed (the editor broadcasts it). */
  onClaudeStatus?: (s: AgentStatus) => void;
  /** Before an assistant is removed: close whatever runs it (on Windows a running .exe cannot be deleted). */
  releaseAgent?: (id: AgentId) => void;
}

export function registerAgentRoutes(app: Express, o: AgentRoutesOptions): { claudeStatus(): Promise<AgentStatus>; close(): void } {
  const { agents, settings } = o;
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((e: unknown) => {
      if (e instanceof RouteError) res.status(e.status).json({ error: e.message });
      else next(e);
    });
  const agentId = (req: Request): AgentId => {
    const id = String(req.params.id) as AgentId;
    if (!AGENT_IDS.includes(id)) throw new RouteError(404, `assistente desconhecido: ${id}`);
    return id;
  };

  app.get(
    "/api/agents",
    wrap(async (_req, res) => {
      // Claude Code's status runs its CLI: at most every 10 s here (sign-in changes refresh it anyway).
      if ((agents.claudeExecutable() || o.claudeStatus) && Date.now() - lastClaudeCheck > 10_000) await claudeStatus().catch(() => {});
      res.json({ agents: await agents.list(), default: settings.value.agent });
    }),
  );

  app.post(
    "/api/agents/:id/install",
    wrap(async (req, res) => {
      const id = agentId(req);
      void agents
        .install(id)
        .then(() => (id === "claude" ? claudeStatus().then((s) => o.onClaudeStatus?.(s)) : undefined))
        .catch(() => {
          /* the error shows in GET /api/agents */
        });
      res.status(202).json(await agents.summary(id));
    }),
  );

  app.delete(
    "/api/agents/:id",
    wrap(async (req, res) => {
      const id = agentId(req);
      loginConns.get(id)?.close();
      loginConns.delete(id);
      o.releaseAgent?.(id);
      await agents.uninstall(id);
      // The default never stays on the one removed: the first other one that is ready (Claude
      // first), else Claude (the default of a new install).
      if (settings.value.agent === id) {
        const next = (await agents.list()).find((a) => a.id !== id && a.ready)?.id ?? (id === "claude" ? null : "claude");
        if (next) await settings.update({ agent: next });
      }
      res.json(await agents.summary(id));
    }),
  );

  // ---- sign-in through the agent itself (ACP authenticate) ----
  const loginConns = new Map<AgentId, AcpConnection>();
  app.post(
    "/api/agents/:id/login",
    wrap(async (req, res) => {
      const id = agentId(req);
      if (agents.def(id).protocol !== "acp") throw new RouteError(400, t("agentsSrv.claudeLogin"));
      loginConns.get(id)?.close();
      const spec = await agents.launch(id, o.env()).catch((e: Error) => {
        throw new RouteError(409, e.message);
      });
      let opened = false;
      const conn = new AcpConnection(
        { ...spec, cwd: os.homedir() },
        {
          // Sign-in links the agent prints: open them in the browser (once).
          onStderr: (t) => {
            const url = /(https:\/\/[^\s'"<>]+)/.exec(t)?.[1];
            if (!url || !/oauth|auth|login|accounts\./i.test(url)) return;
            agents.logins.set(id, { status: "running", url });
            agents.changed();
            if (!opened) {
              opened = true;
              o.openExternal?.(url);
            }
          },
        },
      );
      loginConns.set(id, conn);
      agents.logins.set(id, { status: "running" });
      agents.changed();
      const run = async () => {
        try {
          const info = await conn.initialize();
          const methods = (info.authMethods ?? []).map((m) => m.id);
          const want = String(req.body?.method ?? "");
          const method = (want && methods.includes(want) ? want : undefined) ?? PREFERRED_LOGIN[id]?.find((m) => methods.includes(m)) ?? methods[0];
          if (!method) throw new Error(t("agentsSrv.noLogin"));
          await conn.authenticate(method, 10 * 60_000);
          agents.logins.delete(id);
        } catch (e) {
          if (loginConns.get(id) === conn) agents.logins.set(id, { status: "error", message: (e as Error).message.split("\n")[0] });
        } finally {
          conn.close();
          if (loginConns.get(id) === conn) loginConns.delete(id);
          agents.changed();
        }
      };
      void run();
      res.status(202).json(await agents.summary(id));
    }),
  );
  app.post(
    "/api/agents/:id/login/cancel",
    wrap(async (req, res) => {
      const id = agentId(req);
      loginConns.get(id)?.close();
      loginConns.delete(id);
      agents.logins.delete(id);
      agents.changed();
      res.json(await agents.summary(id));
    }),
  );

  app.put(
    "/api/agents/keys/:provider",
    wrap(async (req, res) => {
      const provider = String(req.params.provider);
      let key = typeof req.body?.key === "string" ? req.body.key : null;
      // {fromEnv: "ANTHROPIC_API_KEY"}: keep the key of one of the assistants' known variables.
      if (typeof req.body?.fromEnv === "string") {
        const known = AGENT_IDS.some((id) => agents.def(id).envKeys.some((k) => k.name === req.body.fromEnv && k.provider === provider));
        const v = known ? agents.env[req.body.fromEnv] : undefined;
        if (!v) throw new RouteError(400, t("agentsSrv.noEnv", { fromEnv: String(req.body.fromEnv) }));
        key = v.trim();
      }
      try {
        if (provider === "anthropic") await settings.update({ apiKey: key, agentAuth: key ? "apiKey" : settings.value.agentAuth });
        else await settings.setAgentKey(provider, key);
      } catch (e) {
        throw new RouteError(400, (e as Error).message);
      }
      agents.changed();
      res.json({ agents: await agents.list() });
    }),
  );

  // ---- Claude Code's own sign-in ----
  const login = new LoginFlow();
  let lastClaudeCheck = 0;
  async function claudeStatus(): Promise<AgentStatus> {
    lastClaudeCheck = Date.now();
    await agents.locate("claude");
    const exe = agents.claudeExecutable();
    const st = o.claudeStatus
      ? await o.claudeStatus()
      : exe
        ? await authStatus(exe, o.env())
        : { loggedIn: false, error: t("agentsSrv.claudeMissing") };
    const was = agents.authHints.get("claude")?.ok ?? false;
    if (st.loggedIn) agents.authHints.set("claude", { ok: true, method: "account", via: st.email ? t("agentsSrv.viaClaudeEmail", { email: st.email }) : t("agentsSrv.viaClaude") });
    else agents.authHints.delete("claude");
    if (was !== st.loggedIn) agents.changed();
    return { ...st, agentAuth: settings.value.agentAuth, login: login.current };
  }
  login.on("state", () => void claudeStatus().then((s) => o.onClaudeStatus?.(s)));
  app.get(
    "/api/agent",
    wrap(async (_req, res) => {
      res.json(await claudeStatus());
    }),
  );
  app.post(
    "/api/agent/login",
    wrap(async (_req, res) => {
      await agents.locate("claude");
      const exe = agents.claudeExecutable();
      if (!exe && !o.claudeStatus) throw new RouteError(409, t("agentsSrv.installFirst"));
      login.start(exe, o.env(), o.openExternal);
      res.json(await claudeStatus());
    }),
  );
  app.post(
    "/api/agent/login/code",
    wrap(async (req, res) => {
      const code = String(req.body?.code ?? "").trim();
      if (!code) throw new RouteError(400, t("agentsSrv.pasteCode"));
      try {
        login.sendCode(code);
      } catch (e) {
        throw new RouteError(409, (e as Error).message);
      }
      res.json({ ok: true });
    }),
  );
  app.post(
    "/api/agent/login/cancel",
    wrap(async (_req, res) => {
      login.cancel();
      res.json(await claudeStatus());
    }),
  );
  app.post(
    "/api/agent/logout",
    wrap(async (_req, res) => {
      await logout(agents.claudeExecutable(), o.env());
      res.json(await claudeStatus());
    }),
  );

  return {
    claudeStatus,
    close: () => {
      login.cancel();
      for (const c of loginConns.values()) c.close();
      loginConns.clear();
    },
  };
}
