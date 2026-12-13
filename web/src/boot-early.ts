/**
 * What the page asks the server for before its code has loaded: boot-main.ts
 * starts the request, main.ts uses the answer. Nothing here may need the
 * language (it runs before the locale is known).
 */
import type { ProjectSnapshot } from "../../src/server/types.js";

export const early: { project: Promise<ProjectSnapshot & { fonts: string[] }> | null } = { project: null };
