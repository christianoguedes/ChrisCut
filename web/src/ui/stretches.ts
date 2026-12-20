/**
 * The "Stretches" lane of the timeline (docs/AI-JOURNEY.md 8.2): the stretches the Edit with AI
 * journey built, where their clips are now. The list comes from GET /api/journey/stretches and is
 * fetched again after a build (`auto-edit` events); places follow the project on every render.
 */
import { stretchSpan, type Stretch } from "../../../src/core/journey.js";
import type { ResolvedClip } from "../../../src/core/timeline.js";
import { api } from "../api.js";

export interface StretchPlace {
  run: string;
  n: number;
  title: string;
  at: number;
  start: number;
  end: number;
}

export class Stretches {
  private list: Stretch[] = [];
  private timer = 0;

  constructor(private readonly changed: () => void) {}

  /** Fetches the list again (debounced: a build sends many events). */
  refresh(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      void api.journeyStretches().then(
        (r) => {
          this.list = r.stretches;
          this.changed();
        },
        () => {},
      );
    }, 300);
  }

  get all(): readonly Stretch[] {
    return this.list;
  }

  /** The stretches that can be drawn on this timeline, with their places now. */
  places(clips: readonly ResolvedClip[]): StretchPlace[] {
    const flat = clips.map((c) => ({ id: c.clip.id, start: c.start, end: c.end }));
    const out: StretchPlace[] = [];
    for (const s of this.list) {
      const sp = stretchSpan(s, flat);
      if (sp) out.push({ run: s.run, n: s.n, title: s.title, at: s.at, start: sp.start, end: sp.end });
    }
    return out;
  }
}
