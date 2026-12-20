/**
 * The memory's safety net: after a turn ends, one small extra request to the
 * assistant that only looks for lasting preferences worth saving.
 *
 * The base skill tells the assistant when to save, but a model in the middle
 * of a long edit forgets. So, when a turn ended normally, saved nothing by
 * itself and carried a sign of a preference (the person changed the
 * assistant's work by hand, refined an auto edit, or wrote "always", "never",
 * "I prefer"…), the exchange is read once more, with no tools, and what the
 * answer names goes through the same `remember` the tool uses (dedupe,
 * candidates, the chat cards).
 *
 * It never shows an error, never marks the chat busy, never runs twice at
 * once and is dropped when the person sends another message. Setting
 * `memoryAuto` (Settings › Memories, "Learn by itself") turns it off. Tests
 * give a scripted runtime (the `memoryReflect: { query }` server option); it
 * is off in every other test (`CHRISCUT_MEMORY_REFLECT=off`).
 *
 * The one-shot request is the visual log's (src/server/visual-log-ai.ts),
 * without images.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { hasPreferenceMarker, MEMORY_KINDS } from "../core/learning.js";
import { BUILTIN_SKILLS } from "./agent-skills.js";
import type { AgentId, AgentManager } from "./agents.js";
import type { Memories } from "./memory-tools.js";
import { memoryForPrompt } from "./memory.js";
import { askAcpWithImages, askClaudeWithImages, type VisionQuery } from "./visual-log-ai.js";

/** What the chat tells of a turn that ended. */
export interface TurnInfo {
  /** Ended normally: not stopped, no error. */
  ok: boolean;
  agent: AgentId;
  /** What the person wrote. */
  text: string;
  /** The assistant's last text of the turn. */
  answer: string;
  /** The lines of the message's `<since-last-turn>` block (what the person changed by hand). */
  changes: string[];
  /** The message was a follow-up of an auto edit. */
  refinement: boolean;
}

export interface ReflectHost {
  /** The pass may run at all (false in tests without a scripted runtime). */
  enabled: boolean;
  /** The `memoryAuto` setting. */
  auto(): boolean;
  agents: AgentManager;
  claude: { query?: VisionQuery; executable?: () => string | undefined; env?: () => Record<string, string> };
  /** The cheapest Claude model. */
  claudeModel(): string;
  /** The model last chosen for an ACP agent. */
  agentModel(agent: AgentId): string | undefined;
  cwd(): string;
  memories: Memories;
  readMemory(): Promise<{ global: string; project: string }>;
  /** Memory texts the person forgot (never saved again by this pass; listed to the model). */
  forgotten?(): Promise<string[]>;
}

const AnswerSchema = z.object({
  memories: z
    .array(
      z.object({
        scope: z.enum(["global", "project"]),
        text: z.string().min(3).max(300),
        kind: z.enum(MEMORY_KINDS),
        evidence: z.enum(["stated", "corrected", "repeated"]).optional(),
      }),
    )
    .max(3),
});

const ANSWER_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["memories"],
  properties: {
    memories: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["scope", "text", "kind"],
        properties: {
          scope: { type: "string", enum: ["global", "project"] },
          text: { type: "string" },
          kind: { type: "string", enum: [...MEMORY_KINDS] },
          evidence: { type: "string", enum: ["stated", "corrected", "repeated"] },
        },
      },
    },
  },
};

/** A `### <title>` section of the base skill, up to the next heading. */
function section(md: string, title: string): string {
  const at = md.indexOf(`### ${title}`);
  if (at < 0) return "";
  const rest = md.slice(at);
  const end = rest.slice(4).search(/\n#{2,3} /);
  return (end < 0 ? rest : rest.slice(0, end + 4)).trim();
}

let rulesCache: string | null = null;
/** The "Which memory" and "What a good item looks like" sections of the base skill. */
export function memoryRules(): string {
  if (rulesCache === null) {
    try {
      const md = readFileSync(path.join(BUILTIN_SKILLS, "chriscut", "SKILL.md"), "utf8");
      rulesCache = [section(md, "Which memory"), section(md, "What a good item looks like")].filter(Boolean).join("\n\n");
    } catch {
      rulesCache = "";
    }
  }
  return rulesCache;
}

/** Should the pass run after this turn? (`touched`: the turn called remember or forget.) */
export function shouldReflect(turn: TurnInfo, touched: boolean): boolean {
  if (!turn.ok || touched) return false;
  return turn.changes.length > 0 || turn.refinement || hasPreferenceMarker(turn.text);
}

export const REFLECT_SYSTEM =
  'You look for lasting preferences in one exchange between a person and a video-editing assistant. Answer ONLY with JSON: {"memories":[{"scope":"global"|"project","text":"…","kind":"style"|"workflow"|"people"|"brand"|"voice"|"avoid"|"decision","evidence":"stated"|"corrected"|"repeated"}]}. At most 3. An empty list is the usual answer.';

export function reflectPrompt(turn: TurnInfo, memory: { global: string; project: string }, forgotten: string[] = []): string {
  return [
    ...(forgotten.length ? [`Forgotten by the person (never save these again):\n<forgotten>\n${forgotten.slice(0, 30).join("\n")}\n</forgotten>`] : []),
    `Rules:\n${memoryRules()}`,
    `Already saved (do not repeat):\n<global-memory>\n${memoryForPrompt(memory.global)}\n</global-memory>\n<project-memory>\n${memoryForPrompt(memory.project)}\n</project-memory>`,
    `The person changed by hand: ${turn.changes.length ? `\n${turn.changes.map((c) => (c.startsWith("- ") ? c : `- ${c}`)).join("\n")}` : "nothing"}`,
    `The person wrote: ${turn.text.slice(0, 4000)}`,
    `The assistant answered: ${turn.answer.slice(0, 2000) || "(no text)"}`,
  ].join("\n\n");
}

export class MemoryReflection {
  private running: AbortController | null = null;
  /** Ends when the pass in course does (tests wait for it). */
  private last: Promise<void> = Promise.resolve();

  constructor(private readonly h: ReflectHost) {}

  /** A new message was sent (or the server closes): the pass in course is dropped. */
  cancel(): void {
    this.running?.abort();
    this.running = null;
  }

  /** The pass in course, if any. */
  idle(): Promise<void> {
    return this.last;
  }

  /** A turn ended: runs the pass when it should (never throws; never two at once). */
  turnEnded(turn: TurnInfo, touched: boolean): void {
    if (!this.h.enabled || !this.h.auto() || this.running || !shouldReflect(turn, touched)) return;
    const abort = (this.running = new AbortController());
    this.last = this.run(turn, abort.signal)
      .catch(() => {
        /* never an error for this pass */
      })
      .finally(() => {
        if (this.running === abort) this.running = null;
      });
  }

  private async run(turn: TurnInfo, signal: AbortSignal): Promise<void> {
    const memory = await this.h.readMemory();
    const forgotten = (await this.h.forgotten?.().catch(() => [])) ?? [];
    const req = { system: REFLECT_SYSTEM, prompt: reflectPrompt(turn, memory, forgotten), images: [], schema: ANSWER_JSON_SCHEMA, signal };
    const raw =
      turn.agent === "claude"
        ? await askClaudeWithImages({ ...this.h.claude, model: this.h.claudeModel(), effort: "low", cwd: this.h.cwd() }, req)
        : await askAcpWithImages({ agents: this.h.agents, agent: turn.agent, env: this.h.claude.env?.() ?? {}, cwd: this.h.cwd(), model: this.h.agentModel(turn.agent) }, req);
    if (signal.aborted) return;
    const parsed = AnswerSchema.safeParse(raw);
    if (!parsed.success) return;
    for (const m of parsed.data.memories) {
      if (signal.aborted) return;
      // `learned`: a text the person forgot is not saved again.
      await this.h.memories.remember({ scope: m.scope, text: m.text, kind: m.kind, evidence: m.evidence ?? "stated" }, { learned: true }).catch(() => {});
    }
  }
}
