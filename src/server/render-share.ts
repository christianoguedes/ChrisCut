/**
 * A render's state and its way out of the computer, for the assistant (and for
 * a program outside the editor, src/server/external-mcp.ts):
 *
 *   render_status          where a render is and, once done, the finished file
 *                          (path, size, length); it can wait a little for the end
 *   send_render_to_drive   uploads the finished file to the person's own Google
 *                          Drive (the "ChrisCut" folder) and gives a link that
 *                          opens anywhere they are signed in, a phone included
 *
 * `render_video` only starts a render: before these two nothing told the
 * assistant that it ended or where the file was, and nothing took the file to
 * a person who is not at the computer.
 *
 * A tool call must answer in well under a minute (MCP clients give up after
 * that), and a render or an upload takes longer: so both tools wait at most
 * `MAX_WAIT` seconds and answer where the work is; the assistant calls again.
 * The upload is a job of the queue (type "drive": the interface shows it),
 * started once per render; asking again answers its state or its link.
 *
 * The file goes to Google Drive only when one of these tools is called, with
 * the account the person connected in Settings; nothing is shared: the link
 * opens for that account alone. Without a connected account the tool says
 * where to connect it and sends nothing.
 */
import { stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { t } from "../i18n/index.js";
import { errorResult, textResult, type ChatExtension } from "./chat-extensions.js";
import { DriveAuthError } from "./google-oauth.js";
import { APP_FOLDER, assertDriveReady, type DriveService } from "./google-drive.js";
import type { Job, JobQueue } from "./jobs.js";

/** Longest one call waits for a render or an upload to end (s). */
export const MAX_WAIT = 50;
/** How often a waiting call looks at the job (ms). */
const LOOK_MS = 200;

export interface RenderShareHost {
  jobs: JobQueue;
  drive: DriveService;
  /** What a render job was asked for (draft or final, its range); undefined for a job this server did not start. */
  asked(jobId: string): { draft: boolean; range?: { start: number; end: number } } | undefined;
}

/** What a render's upload is, by the render's job id. */
interface Upload {
  job: string;
  name: string;
}

const ended = (j: Job | undefined) => !j || j.status === "done" || j.status === "error" || j.status === "canceled";
const percent = (j: Job) => Math.round(Math.max(0, Math.min(1, j.progress)) * 100);
/** The address of a Drive file: it opens for the account that owns it (nothing is shared). */
export const driveLink = (id: string) => `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`;

export class RenderShare {
  private readonly uploads = new Map<string, Upload>();

  constructor(private readonly h: RenderShareHost) {}

  /** The render asked for, or the newest one (of any origin: the assistant's or the Render window's). */
  private render(id?: string): Job | undefined {
    if (id) {
      const j = this.h.jobs.get(id);
      return j?.type === "render" ? j : undefined;
    }
    const all = this.h.jobs.list().filter((j) => j.type === "render");
    return all.sort((a, b) => b.createdAt - a.createdAt)[0];
  }

  private async wait(ids: () => (string | undefined)[], seconds: number, signal?: AbortSignal): Promise<void> {
    const end = Date.now() + Math.max(0, Math.min(MAX_WAIT, seconds)) * 1000;
    while (Date.now() < end && !signal?.aborted) {
      if (ids().every((id) => !id || ended(this.h.jobs.get(id)))) return;
      await new Promise((r) => setTimeout(r, LOOK_MS));
    }
  }

  /** The finished file of a render, as it is on disk now. */
  private async file(j: Job): Promise<Record<string, unknown> | undefined> {
    const r = j.result as { output?: string; duration?: number; width?: number; height?: number } | undefined;
    if (j.status !== "done" || !r?.output) return undefined;
    const base = { path: r.output, name: path.basename(r.output), seconds: r.duration, width: r.width, height: r.height };
    try {
      const size = (await stat(r.output)).size;
      return { ...base, bytes: size, megabytes: Math.round((size / 1_048_576) * 100) / 100 };
    } catch {
      return { ...base, missing: true };
    }
  }

  private drive(renderId: string): Record<string, unknown> | undefined {
    const up = this.uploads.get(renderId);
    const j = up && this.h.jobs.get(up.job);
    if (!up || !j) return undefined;
    const done = j.result as { id?: string } | undefined;
    if (j.status === "done" && done?.id) return { status: "done", name: up.name, folder: APP_FOLDER, link: driveLink(done.id) };
    if (j.status === "error" || j.status === "canceled") return { status: j.status, ...(j.error ? { error: j.error } : {}) };
    return { status: j.status, progress: percent(j), job: j.id };
  }

  /** Where a render is: what `render_status` answers. */
  async status(o: { job?: string; wait?: number }, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
    let j = this.render(o.job);
    if (!j) return null;
    const id = j.id;
    if (o.wait) await this.wait(() => [id, this.uploads.get(id)?.job], o.wait, signal);
    j = this.h.jobs.get(id) ?? j;
    const asked = this.h.asked(id);
    const file = await this.file(j);
    const drive = this.drive(id);
    return {
      job: id,
      status: j.status,
      ...(j.status === "running" || j.status === "queued" ? { progress: percent(j), ...(j.stage ? { stage: j.stage } : {}), ...(j.left !== undefined ? { secondsLeft: j.left } : {}) } : {}),
      ...(asked ? { quality: asked.draft ? "draft" : "final", ...(asked.range ? { range: asked.range } : {}) } : {}),
      ...(j.error ? { error: j.error } : {}),
      ...(file ? { file } : {}),
      ...(drive ? { drive } : {}),
    };
  }

  /** Starts (once) the upload of a finished render; the upload's job. */
  async send(renderId: string): Promise<Upload> {
    const had = this.uploads.get(renderId);
    const hadJob = had && this.h.jobs.get(had.job);
    // Sent, or on its way: not sent twice. A failed or canceled one is tried again.
    if (had && hadJob && hadJob.status !== "error" && hadJob.status !== "canceled") return had;
    const j = this.h.jobs.get(renderId);
    const out = (j?.result as { output?: string } | undefined)?.output;
    if (!j || j.status !== "done" || !out) throw new Error("The render is not finished.");
    const size = (await stat(out)).size;
    const name = path.basename(out);
    assertDriveReady(this.h.drive, "app");
    const client = this.h.drive.drive;
    const job = this.h.jobs.add("drive", t("renderShare.uploadJob", { name }), async ({ progress, signal }) => {
      const folder = await client.appRoot(signal);
      let sent = 0;
      const item = await client.upload(out, folder, name, (bytes) => progress(size ? Math.min(1, (sent += bytes) / size) : 1), signal);
      return { id: item.id, name: item.name };
    });
    const up = { job: job.id, name };
    this.uploads.set(renderId, up);
    return up;
  }

  extension(): ChatExtension {
    const noRender = () => errorResult("There is no render yet in this session of the editor. Start one with render_video, then call this again.");
    return {
      tools: {
        render_status: {
          description:
            `Where a render is and, once it is done, its finished file: the path on the person's computer, its size, length and frame size. job: the id render_video answered (omit it for the newest render, the person's own included). wait: seconds to wait for it to end before answering, 0 to ${MAX_WAIT} (a render takes longer than one call may: while status is "queued" or "running", call again). It also tells how an upload started with send_render_to_drive is going and, once sent, its link.`,
          shape: { job: z.string().min(1).optional(), wait: z.number().min(0).max(MAX_WAIT).default(0) },
          run: async (i) => {
            const st = await this.status(i as { job?: string; wait?: number });
            return st ? textResult(st) : i.job ? errorResult(`No render has the id "${String(i.job)}".`) : noRender();
          },
        },
        send_render_to_drive: {
          description:
            `Uploads a FINISHED render to the person's own Google Drive (the "${APP_FOLDER}" folder of the account connected in Settings) and answers its link, which opens on any device where that account is signed in: the way to hand a video to a person who is not at the computer. Nothing is shared with anyone else. Only when the person asked for the video to be sent, or for a link. job: the render's id (omit it for the newest render); it must be done (see render_status). wait: seconds to wait for the upload, 0 to ${MAX_WAIT}; when the answer says it is still running, call render_status with the same job until drive.status is "done". Sending the same render again answers the same link. Without a connected Google account it sends nothing and says where the person connects one.`,
          shape: { job: z.string().min(1).optional(), wait: z.number().min(0).max(MAX_WAIT).default(30) },
          run: async (i) => {
            const j = this.render(i.job as string | undefined);
            if (!j) return i.job ? errorResult(`No render has the id "${String(i.job)}".`) : noRender();
            if (j.status !== "done")
              return errorResult(
                j.status === "queued" || j.status === "running"
                  ? `The render is not finished (${j.status}, ${percent(j)} %). Call render_status({ job: "${j.id}", wait: ${MAX_WAIT} }) until it is done, then send it.`
                  : `The render did not finish (${j.status}${j.error ? `: ${j.error}` : ""}). Render again, then send it.`,
              );
            try {
              await this.send(j.id);
            } catch (e) {
              if (e instanceof DriveAuthError) return errorResult(`${e.message} (Nothing was sent. Tell the person; the finished file is on their computer at ${(j.result as { output?: string }).output}.)`);
              return errorResult((e as Error).message);
            }
            await this.wait(() => [this.uploads.get(j.id)?.job], Number(i.wait ?? 30));
            const st = await this.status({ job: j.id });
            return textResult(st ?? {});
          },
        },
      },
      label: (name, i) => {
        const j = this.render(typeof i.job === "string" ? i.job : undefined);
        const out = (j?.result as { output?: string } | undefined)?.output;
        if (name === "send_render_to_drive") return t("renderShare.toolSend", { name: out ? path.basename(out) : t("renderShare.theRender") });
        return t("renderShare.toolStatus");
      },
    };
  }
}
