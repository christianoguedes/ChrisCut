import { api } from "./api.js";
import { early } from "./boot-early.js";
import { initI18n } from "./i18n.js";

// The project is asked for right away: it travels while the language is read and the
// editor's code loads (which must wait for the language: module constants use t()).
early.project = api.project();
// main.ts reports a failure; until it listens, this is not an unhandled rejection.
early.project.catch(() => {});
await initI18n();
await import("./main.js");
