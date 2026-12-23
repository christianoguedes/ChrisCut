/**
 * "Sobre o ChrisCut": version, author, repository and the open-source software
 * that ships with the app (list generated at build time by
 * scripts/licenses.mjs, full texts in THIRD-PARTY-NOTICES.txt), and the app's
 * own terms of use and privacy policy.
 */
import type { AboutView, LicenseItem, LicensesView } from "../../../src/server/types.js";
import { api } from "../api.js";
import { iconButton, inlineIcon } from "./icons.js";
import { h } from "./dom.js";
import { t } from "../../../src/i18n/index.js";

/** External link: in the desktop app the window-open handler sends it to the user's browser. */
const link = (href: string, text: string, cls?: string) => h("a", { href, target: "_blank", rel: "noreferrer", class: cls }, text);

function row(it: LicenseItem): HTMLElement {
  return h(
    "li",
    { class: "about-lic", "data-search": `${it.name} ${it.license}`.toLowerCase() },
    h("span", { class: "about-lic-name" }, link(it.url, it.name), it.version ? h("span", { class: "about-lic-ver" }, it.version) : null),
    h("span", { class: "about-lic-type", title: it.license }, it.license),
    it.note ? h("span", { class: "about-lic-note" }, it.note) : null,
  );
}

function group(title: string, items: LicenseItem[]): { el: HTMLElement; filter: (q: string) => number } {
  const count = h("span", { class: "about-count" }, String(items.length));
  const rows = items.map(row);
  const empty = h("li", { class: "about-empty", hidden: true }, t("common.nothingFound"));
  const el = h("section", { class: "about-group" }, h("h4", {}, title, count), h("ul", {}, ...rows, empty));
  return {
    el,
    filter: (q) => {
      let n = 0;
      for (const r of rows) {
        const show = !q || r.dataset.search!.includes(q);
        r.hidden = !show;
        if (show) n++;
      }
      count.textContent = q ? t("common.nOfTotal", { n: n, length: items.length }) : String(items.length);
      empty.hidden = n > 0;
      return n;
    },
  };
}

export async function openAbout(message: (text: string, kind?: "error" | "warn" | "info") => void): Promise<void> {
  document.querySelector<HTMLDialogElement>("dialog.about")?.close();
  let about: AboutView;
  try {
    about = await api.about();
  } catch (e) {
    message((e as Error).message, "error");
    return;
  }

  const list = h("div", { class: "about-list" }, h("p", { class: "hint" }, t("common.loading")));
  const search = h("input", { type: "search", placeholder: t("about.searchPlaceholder"), spellcheck: false, "aria-label": t("about.searchLabel") });
  const dlg = h(
    "dialog",
    { class: "about" },
    h("header", {}, h("h2", {}, t("about.title", { name: about.name })), iconButton("close", t("common.close"), () => dlg.close(), { cls: "flat", key: "Esc" })),
    h(
      "div",
      { class: "body" },
      h(
        "div",
        { class: "about-head" },
        h("img", { src: "icon.svg", alt: "", width: 56, height: 56 }),
        h(
          "div",
          {},
          h("div", { class: "about-name" }, about.name, h("span", { class: "about-version" }, t("about.version", { version: about.version }))),
          h("dl", { class: "about-meta" }, h("dt", {}, t("about.author")), h("dd", { class: "about-author" }, about.author), h("dt", {}, t("about.repository")), h("dd", {}, link(about.repository, about.repository.replace(/^https:\/\//, ""), "about-repo")), h("dt", {}, t("about.license")), h("dd", {}, link(`${about.repository}/blob/main/LICENSE`, about.license, "about-license"))),
        ),
      ),
      about.terms ? h("div", { class: "about-actions about-terms" }, h("a", { class: "btn sm", href: "/api/about/terms", target: "_blank", rel: "noreferrer" }, inlineIcon("transcript"), t("about.terms"))) : null,
      h("h3", {}, t("about.licenses")),
      h(
        "p",
        { class: "hint" },
        t("about.licensesLead", { name: about.name }),
      ),
      about.notices
        ? h(
            "div",
            { class: "about-actions" },
            h("a", { class: "btn sm", href: "/api/about/notices", target: "_blank", rel: "noreferrer" }, inlineIcon("transcript"), t("about.licenseTexts")),
            h("a", { class: "btn sm", href: "/api/about/notices?download=1", download: "THIRD-PARTY-NOTICES.txt" }, inlineIcon("download"), t("common.download")),
          )
        : null,
      search,
      list,
    ),
  );
  dlg.addEventListener("click", (e) => e.target === dlg && dlg.close());
  dlg.addEventListener("close", () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();

  if (!about.licenses) {
    list.replaceChildren(h("p", { class: "hint" }, t("about.noList")));
    search.hidden = true;
    return;
  }
  let lic: LicensesView;
  try {
    lic = await api.licenses();
  } catch (e) {
    list.replaceChildren(h("p", { class: "hint" }, (e as Error).message));
    return;
  }
  const groups = [group(t("about.bundled"), lic.components), group(t("about.npm"), lic.packages)];
  list.replaceChildren(...groups.map((g) => g.el));
  search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    for (const g of groups) g.filter(q);
  });
}
