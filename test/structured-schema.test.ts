/**
 * The schemas sent to the model's structured output (src/server/structured-schema.ts): the API
 * refuses length, size and range constraints, patterns and open objects, so a schema written
 * by zod is cleaned before it goes. The Edit with AI planner failed every request without it.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ProposalSchema } from "../src/core/journey.js";
import { structuredSchema } from "../src/server/structured-schema.js";

const REFUSED = ["$schema", "minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "maxItems", "pattern", "format", "default"];

/** Every problem the API would refuse, with its path. */
function problems(v: unknown, path = "$"): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => problems(x, `${path}[${i}]`));
  if (!v || typeof v !== "object") return [];
  const o = v as Record<string, unknown>;
  const out: string[] = [];
  for (const k of Object.keys(o)) if (REFUSED.includes(k)) out.push(`${path}.${k}`);
  if (typeof o.minItems === "number" && o.minItems > 1) out.push(`${path}.minItems`);
  if ((o.type === "object" || o.properties) && o.additionalProperties !== false) out.push(`${path}: open object`);
  for (const [k, x] of Object.entries(o)) {
    if (k === "properties") for (const [n, s] of Object.entries(x as Record<string, unknown>)) out.push(...problems(s, `${path}.${n}`));
    else out.push(...problems(x, `${path}.${k}`));
  }
  return out;
}

describe("structuredSchema", () => {
  it("the planner's schema goes without a constraint the API refuses; its shape stays", () => {
    const raw = z.toJSONSchema(ProposalSchema, { io: "input", unrepresentable: "any" });
    expect(problems(raw).length).toBeGreaterThan(5);
    const s = structuredSchema(raw);
    expect(problems(s)).toEqual([]);
    const props = s.properties as Record<string, { type?: string; enum?: string[]; items?: { required?: string[] } }>;
    expect(props.kind.enum).toEqual(["talk", "footage", "animated"]);
    expect(props.asked.items?.required).toEqual(["field", "value", "quote"]);
    expect(s.required).toEqual(["kind", "asked", "memory", "suggested", "script", "ask"]);
  });

  it("a property named like a keyword is kept; minItems above 1 becomes 1", () => {
    const s = structuredSchema({ type: "object", properties: { format: { type: "string" }, list: { type: "array", minItems: 2, items: { type: "string" } } } });
    expect(s).toEqual({ type: "object", properties: { format: { type: "string" }, list: { type: "array", minItems: 1, items: { type: "string" } } }, additionalProperties: false });
  });
});
