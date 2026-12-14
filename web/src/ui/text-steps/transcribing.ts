/**
 * S1c Transcribing (loading) (docs/TEXT-JOURNEY.md, section 5). Package P8.
 *
 * Scaffold: shows nothing and is not registered yet. To make it live, build `mount`
 * and add `registerTextScreen(transcribingScreen);` here (main.ts already imports this module).
 */
import type { TextScreenModule } from "../text-mode.js";

export const transcribingScreen: TextScreenModule = {
  id: "transcribing",
  mount() {
    return () => {};
  },
};
