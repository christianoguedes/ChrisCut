/**
 * S2b Finding cuts (loading) (docs/TEXT-JOURNEY.md, section 5). Package P9.
 *
 * Scaffold: shows nothing and is not registered yet. To make it live, build `mount`
 * and add `registerTextScreen(findingScreen);` here (main.ts already imports this module).
 */
import type { TextScreenModule } from "../text-mode.js";

export const findingScreen: TextScreenModule = {
  id: "finding",
  mount() {
    return () => {};
  },
};
