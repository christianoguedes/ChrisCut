/**
 * S3 Captions: what and how (docs/TEXT-JOURNEY.md, section 5). Package P10.
 *
 * Scaffold: shows nothing and is not registered yet. To make it live, build `mount`
 * and add `registerTextScreen(captionsScreen);` here (main.ts already imports this module).
 */
import type { TextScreenModule } from "../text-mode.js";

export const captionsScreen: TextScreenModule = {
  id: "captions",
  mount() {
    return () => {};
  },
};
