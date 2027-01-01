/**
 * The editor's tools for programs outside it (an assistant the person runs in
 * a terminal, an IDE, another app), over MCP (Streamable HTTP).
 *
 * Off unless the person turns it on (setting `externalMcp`, Settings › AI
 * assistants). While on, a small listener of its own answers on
 * 127.0.0.1:<externalMcpPort>/mcp: its own fixed port, because the editor's
 * server takes a free one each time a project opens and the address a person
 * gave their program must keep working. It serves the project that is open;
 * with no project open nothing listens.
 *
 * Who may call: only this computer (the listener is bound to 127.0.0.1), only
 * with the key (`Authorization: Bearer <key>`, a secret kept like the other
 * keys, made on first use and replaced on request), and never a web page: a
 * request that carries an `Origin` header, or a `Host` that is not this
 * address, is refused, so a site open in a browser cannot reach the tools
 * even if it learned the key's port (DNS rebinding).
 *
 * The tools are the chat's own (`ChatSession.handleExternalMcp`), so a change
 * goes through the same path as the interface's and is one undo step.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { ExternalMcpStatus } from "./types.js";
import type { UserSettings } from "./settings.js";
import { t } from "../i18n/index.js";

export const EXTERNAL_MCP_PATH = "/mcp";
/** Largest request body taken (a whole project in `update_project` fits many times). */
const MAX_BODY = 32 * 1024 * 1024;

export interface ExternalMcpHost {
  settings: UserSettings;
  /** Answers one MCP request (the key was checked). */
  handle(req: IncomingMessage & { body?: unknown }, res: ServerResponse): Promise<void>;
  /** How many tools an outside program gets. */
  tools(): number;
  /** The state changed (the listener started, stopped or failed). */
  changed?(status: ExternalMcpStatus): void;
}

function sameKey(given: string | undefined, key: string): boolean {
  const a = Buffer.from(given ?? "");
  const b = Buffer.from(`Bearer ${key}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class ExternalMcp {
  private server: Server | null = null;
  private port = 0;
  private error: string | undefined;
  private closed = false;
  /** Starts and stops, one after the other. */
  private work: Promise<unknown> = Promise.resolve();

  constructor(private readonly host: ExternalMcpHost) {
    host.settings.on(() => void this.sync());
  }

  status(): ExternalMcpStatus {
    const s = this.host.settings.value;
    const port = s.externalMcpPort;
    return {
      enabled: s.externalMcp,
      port,
      listening: !!this.server && this.port === port,
      url: `http://127.0.0.1:${port}${EXTERNAL_MCP_PATH}`,
      token: s.externalMcp ? this.host.settings.externalMcpToken : null,
      tools: this.host.tools(),
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /** Follows the settings: listens when on, stops when off, moves when the port changed. */
  sync(): Promise<void> {
    const run = this.work.catch(() => {}).then(() => this.apply());
    this.work = run;
    return run;
  }

  /** A new key: programs that hold the old one are refused from now on. */
  async newToken(): Promise<ExternalMcpStatus> {
    await this.host.settings.newExternalMcpToken();
    const st = this.status();
    this.host.changed?.(st);
    return st;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.sync();
  }

  private async apply(): Promise<void> {
    const s = this.host.settings.value;
    const want = !this.closed && s.externalMcp;
    const before = JSON.stringify(this.status());
    if (this.server && (!want || this.port !== s.externalMcpPort)) await this.stop();
    if (want && !this.server) {
      if (!this.host.settings.externalMcpToken) await this.host.settings.newExternalMcpToken();
      await this.start(s.externalMcpPort);
    }
    if (!want) this.error = undefined;
    const st = this.status();
    if (JSON.stringify(st) !== before) this.host.changed?.(st);
  }

  private start(port: number): Promise<void> {
    return new Promise((resolve) => {
      const server = createServer((req, res) => void this.answer(req, res, port));
      server.once("error", (e: NodeJS.ErrnoException) => {
        // Most often another ChrisCut (or another program) already has the port.
        this.error = e.code === "EADDRINUSE" ? t("externalMcp.portBusy", { port }) : e.message;
        resolve();
      });
      server.listen(port, "127.0.0.1", () => {
        this.server = server;
        this.port = port;
        this.error = undefined;
        resolve();
      });
    });
  }

  private stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.port = 0;
    if (!server) return Promise.resolve();
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  private async answer(req: IncomingMessage, res: ServerResponse, port: number): Promise<void> {
    const end = (status: number, message?: string) => {
      res.statusCode = status;
      if (message) res.setHeader("content-type", "application/json");
      res.end(message ? JSON.stringify({ error: message }) : undefined);
    };
    try {
      // A web page is never a caller: browsers send Origin on every cross-site request, and a rebound
      // name would show in Host.
      const hostName = (req.headers.host ?? "").toLowerCase();
      if (req.headers.origin !== undefined || (hostName !== `127.0.0.1:${port}` && hostName !== `localhost:${port}`)) return end(403, "Only programs on this computer.");
      if ((req.url ?? "").split("?")[0] !== EXTERNAL_MCP_PATH) return end(404);
      const key = this.host.settings.externalMcpToken;
      if (!this.host.settings.value.externalMcp || !key || !sameKey(req.headers.authorization, key)) {
        res.setHeader("www-authenticate", "Bearer");
        return end(401, "The key is missing or is not this editor's key (ChrisCut › Settings › AI assistants).");
      }
      // Stateless: each POST is one whole exchange (no stream to keep open, nothing to delete).
      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        return end(405);
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > MAX_BODY) return end(413);
        chunks.push(c as Buffer);
      }
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return end(400, "The request is not JSON.");
      }
      await this.host.handle(Object.assign(req, { body }), res);
    } catch (e) {
      if (!res.headersSent) end(500, (e as Error).message);
      else res.end();
    }
  }
}
