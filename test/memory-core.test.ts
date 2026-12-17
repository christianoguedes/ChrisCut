/** The memory files as items with ids (src/core/memory.ts, pure). */
import { describe, expect, it } from "vitest";
import { addItem, MEMORY_MAX_ITEMS, parseMemory, removeItem, replaceItem, sameText, scopeOfId, serializeMemory } from "../src/core/memory.js";

describe("memory items", () => {
  it("every bullet is an item; headings, free text and blank lines stay where they are", () => {
    const text = "# How I work\n\n- [g2] Jump cuts, no dissolves.\nSome free text.\n\n* [g5] Captions in capitals.\n";
    const m = parseMemory(text, "global");
    expect(m.adopted).toBe(false);
    expect(m.items.map((i) => [i.id, i.text])).toEqual([
      ["g2", "Jump cuts, no dissolves."],
      ["g5", "Captions in capitals."],
    ]);
    const again = serializeMemory(m);
    expect(again).toContain("# How I work\n\n- [g2] Jump cuts, no dissolves.\nSome free text.\n\n");
    expect(parseMemory(again, "global").items).toEqual(m.items);
  });

  it("a hand-written bullet gets an id once, and keeps it", () => {
    const m = parseMemory("- prefers jump cuts\n- [p3] Dr. Paulo Reis, cardiologist\n- another one\n", "project");
    expect(m.adopted).toBe(true);
    expect(m.items.map((i) => i.id)).toEqual(["p4", "p3", "p5"]);
    const text = serializeMemory(m);
    expect(text).toContain("- [p4] prefers jump cuts");
    const second = parseMemory(text, "project");
    expect(second.adopted).toBe(false);
    expect(second.items.map((i) => i.id)).toEqual(["p4", "p3", "p5"]);
    expect(scopeOfId("p4")).toBe("project");
    expect(scopeOfId("g1")).toBe("global");
  });

  it("a new id is above every number used; replace keeps the id; remove and replace refuse an unknown one", () => {
    let m: ReturnType<typeof parseMemory> | ReturnType<typeof replaceItem> = parseMemory("- [g1] one\n- [g3] three\n", "global");
    const added = addItem(m, "global", "four");
    expect(added.id).toBe("g4");
    m = replaceItem(added.memory, "g3", "three, changed");
    expect(serializeMemory(m)).toContain("- [g3] three, changed");
    m = removeItem(m, "g1");
    expect(m.items.map((i) => i.id)).toEqual(["g3", "g4"]);
    // The number of a removed item is not given again while a higher one exists.
    expect(addItem(m, "global", "five").id).toBe("g5");
    expect(() => removeItem(m, "g9")).toThrow(/g3, g4/);
    expect(() => replaceItem(m, "g9", "x")).toThrow(/g9/);
    // An empty file starts at 1.
    expect(addItem(parseMemory("", "project"), "project", "first").id).toBe("p1");
  });

  it("the text is one line of at most 300 characters", () => {
    const { memory, id } = addItem(parseMemory("", "global"), "global", `two\nlines ${"x".repeat(400)}`);
    const item = memory.items.find((i) => i.id === id)!;
    expect(item.text.startsWith("two lines x")).toBe(true);
    expect(item.text.length).toBe(300);
    expect(serializeMemory(memory).trimEnd().split("\n")).toHaveLength(1);
  });

  it("the same preference is told by its words, whatever the case, the spaces and the final dot", () => {
    expect(sameText("Always end with my logo.", "  always  END with my logo")).toBe(true);
    expect(sameText("Always end with my logo!", "always end with my logo")).toBe(true);
    expect(sameText("Always end with my logo", "Never end with my logo")).toBe(false);
  });

  it("a memory holds at most 200 items", () => {
    let m = parseMemory("", "global") as ReturnType<typeof replaceItem>;
    for (let i = 0; i < MEMORY_MAX_ITEMS; i++) m = addItem(m, "global", `item ${i}`).memory;
    expect(m.items).toHaveLength(200);
    expect(() => addItem(m, "global", "one more")).toThrow("the memory is full (200 items): forget or merge some first");
  });
});
