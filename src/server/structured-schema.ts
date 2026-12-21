/**
 * A JSON Schema the model's structured output accepts. The Agent SDK sends the schema to the
 * API's structured outputs, which refuse length, size and range constraints, patterns,
 * defaults and objects open to other properties: a schema written by zod with `.max()` or
 * `.min()` fails every request ("schema error"). The answer is still checked with the zod
 * schema afterwards, and an invalid one is sent back with the problem, so nothing is lost.
 */
const DROPPED = new Set([
  "$schema",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "maxItems",
  "uniqueItems",
  "pattern",
  "format",
  "default",
  "minProperties",
  "maxProperties",
  "propertyNames",
]);

export function structuredSchema(schema: unknown): Record<string, unknown> {
  return clean(schema) as Record<string, unknown>;
}

function clean(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(clean);
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (DROPPED.has(k)) continue;
    // Only 0 and 1 are accepted as an array's least size.
    if (k === "minItems" && typeof x === "number" && x > 1) {
      out[k] = 1;
      continue;
    }
    if (k === "properties" || k === "$defs" || k === "definitions") {
      out[k] = Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([n, s]) => [n, clean(s)]));
      continue;
    }
    out[k] = clean(x);
  }
  if (out.type === "object" || out.properties) out.additionalProperties = false;
  return out;
}
