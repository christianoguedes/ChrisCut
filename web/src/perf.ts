/**
 * Counters of expensive work (full rebuilds, draws, uploads, saves…), read by
 * the performance tests (test/perf-ui.test.ts) and scripts/perf-bench.ts
 * through window.chrisCut.perf. Counting costs nothing; the budgets in
 * docs/PERFORMANCE.md are written in these counters, not in milliseconds.
 *
 * Names in use (keep the list in docs/PERFORMANCE.md current):
 *   timeline.render   full rebuild of the timeline's DOM
 *   timeline.patch    incremental update (drag, selection, scroll window)
 *   engine.draw       a frame drawn by the compositor
 *   engine.upload     a video frame uploaded to a texture
 *   subs.rebuild      caption DOM regenerated
 *   subs.reload       caption composition (iframe) reloaded
 *   subs.patch        captions updated in place (look, timing, one phrase)
 *   inspector.render  full rebuild of the inspector
 *   inspector.patch   the inspector's fields updated in place (no element replaced)
 *   library.render    full rebuild of the media library's list
 *   text.render       full rebuild of the Text screen's document
 *   text.patch        partial update of the Text screen (the pieces whose words changed, or its headers); text.words: word elements made
 *   store.stringify   whole-project serialization
 *   save.full         PUT of the whole project
 *   save.view         save of the editor state only
 *   chat.render       a chat message drawn or extended (one per frame while an answer streams)
 */
const counts: Record<string, number> = {};

export function perfCount(name: string, n = 1): void {
  counts[name] = (counts[name] ?? 0) + n;
}

export const perf = {
  counters: (): Record<string, number> => ({ ...counts }),
  reset: (): void => {
    for (const k of Object.keys(counts)) delete counts[k];
  },
};
