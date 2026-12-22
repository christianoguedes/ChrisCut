/**
 * The assistant's `shift_timeline`: everything from a point of the timeline on
 * moves by some seconds, in every track or in chosen ones, in one project change
 * (one Ctrl+Z). The sums are `shiftFrom` in src/core/edit.ts: clips, captions
 * and the time of each caption's words move together, so nothing has to be
 * rewritten item by item (with patches, the words were left behind).
 */
import { z } from "zod";
import { shiftFrom, type ShiftResult, type Sources } from "../core/edit.js";
import { t } from "../i18n/index.js";
import type { Project } from "../schema/project.js";
import { errorResult, textResult, type ChatExtension } from "./chat-extensions.js";

export interface ShiftHost {
  media(): Sources;
  /** Read-modify-write of the project, the same path as PUT /api/project. */
  update(fn: (current: Project) => Project, reason: string): Promise<void>;
}

const num = (v: number) => (Math.round(v * 100) / 100).toString();

export function shiftExtension(host: ShiftHost): ChatExtension {
  return {
    tools: {
      shift_timeline: {
        description:
          "Moves EVERYTHING that starts at or after a point of the timeline by some seconds, in one step: clips, captions and the time of each caption's words. Use it to open room (an intro before the video, a pause, a new shot in the middle) or to close a gap, on every track or only on some; never rewrite the times of clips or captions one by one for this. `from`: timeline seconds; `by`: seconds, positive later, negative earlier (refused when it would go over what stays, with how far it can go). Without `tracks`: every track and the captions. With `tracks`: only those layers (the captions linked to a clip that moves go with it). `captions: true` with `tracks: []` moves only the captions layer, which unlinks the captions whose clip stays. A clip that began before `from` stays where it is, whole (listed in `spanning`): split it first if its second part must move. One undo step. Returns { by, clips, captions, spanning?, unlinked? }.",
        shape: {
          from: z.number().min(0).describe("Timeline seconds: what starts at or after it moves"),
          by: z.number().describe("Seconds to move: positive later, negative earlier"),
          tracks: z.array(z.string()).optional().describe("Track ids (tracks[].id) to move; omit for every track"),
          captions: z.boolean().optional().describe("Move the captions layer too (default: yes without `tracks`)"),
        },
        run: async (i) => {
          const tracks = Array.isArray(i.tracks) ? i.tracks.map(String) : undefined;
          let done: ShiftResult | null = null;
          try {
            await host.update((p) => {
              const unknown = tracks?.filter((id) => !p.tracks.some((x) => x.id === id)) ?? [];
              if (unknown.length) throw new Error(`Unknown track(s): ${unknown.join(", ")}. The tracks are: ${p.tracks.map((x) => x.id).join(", ")}.`);
              const locked = tracks?.filter((id) => p.tracks.find((x) => x.id === id)?.locked) ?? [];
              if (locked.length) throw new Error(`Locked track(s): ${locked.join(", ")}. The person locked them: ask before unlocking.`);
              const r = shiftFrom(p, host.media(), { from: Number(i.from), by: Number(i.by), tracks, captions: typeof i.captions === "boolean" ? i.captions : undefined });
              if ("blocked" in r) throw new Error(`Cannot move ${num(-Number(i.by))} s earlier: "${r.blocked}" stops it. It can move at most ${r.room} s earlier. Nothing changed.`);
              if (!r.by) throw new Error("`by` is less than one frame. Nothing changed.");
              if (!r.clips.length && !r.captions) throw new Error("Nothing starts at or after `from` there. Nothing changed.");
              done = r;
              return r.project;
            }, "shift");
          } catch (e) {
            return errorResult((e as Error).message);
          }
          const r = done as unknown as ShiftResult;
          return textResult({ by: r.by, clips: r.clips, captions: r.captions, ...(r.spanning.length ? { spanning: r.spanning } : {}), ...(r.unlinked ? { unlinked: r.unlinked } : {}) });
        },
      },
    },
    label: (name, i) => (name === "shift_timeline" ? t(Number(i.by) < 0 ? "shift.toolEarlier" : "shift.toolLater", { from: num(Number(i.from)), by: num(Math.abs(Number(i.by))) }) : undefined),
  };
}
