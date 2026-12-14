/**
 * S2 Cuts: how much to cut (docs/TEXT-JOURNEY.md, section 5). Package P9.
 *
 * Scaffold: shows nothing and is not registered yet. To make it live, build `mount`
 * and add `registerTextScreen(cutsScreen);` here (main.ts already imports this module).
 */
import type { TextScreenModule } from "../text-mode.js";

export const cutsScreen: TextScreenModule = {
  id: "cuts",
  mount() {
    return () => {};
  },
};
