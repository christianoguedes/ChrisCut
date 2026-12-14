/**
 * S2c Review of the cuts (docs/TEXT-JOURNEY.md, section 5). Package P9.
 *
 * Scaffold: shows nothing and is not registered yet. To make it live, build `mount`
 * and add `registerTextScreen(reviewScreen);` here (main.ts already imports this module).
 */
import type { TextScreenModule } from "../text-mode.js";

export const reviewScreen: TextScreenModule = {
  id: "review",
  mount() {
    return () => {};
  },
};
