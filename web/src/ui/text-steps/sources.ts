/**
 * S1 Sources: which files, in which order (docs/TEXT-JOURNEY.md, section 5). Package P8.
 *
 * Scaffold: shows nothing and is not registered yet. To make it live, build `mount`
 * and add `registerTextScreen(sourcesScreen);` here (main.ts already imports this module).
 */
import type { TextScreenModule } from "../text-mode.js";

export const sourcesScreen: TextScreenModule = {
  id: "sources",
  mount() {
    return () => {};
  },
};
