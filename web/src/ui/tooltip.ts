/**
 * Tooltip of the icon buttons: elements with `data-tip` (the action) and,
 * optionally, `data-key` (its shortcut) show a small label after a short hover,
 * below the element (above it in the lower half of the window), kept inside
 * the window. One element for the whole page.
 */
let tip: HTMLDivElement | null = null;
let timer = 0;
let current: HTMLElement | null = null;
/** The element the pointer pressed: its tooltip stays away until the pointer leaves it (it would cover the menu the click opened). */
let pressed: HTMLElement | null = null;
let pressedAt = { x: 0, y: 0 };

function show(el: HTMLElement): void {
  tip ??= Object.assign(document.createElement("div"), { className: "tip", role: "tooltip" });
  // Inside a modal dialog (the top layer) the tooltip has to live in the dialog, else it shows under it.
  const host = el.closest("dialog[open]") ?? document.body;
  if (tip.parentElement !== host) host.append(tip);
  tip.replaceChildren(el.dataset.tip ?? "");
  if (el.dataset.key) {
    const k = document.createElement("kbd");
    k.textContent = el.dataset.key;
    tip.append(k);
  }
  // Kept inside the window, or inside the dialog (which clips it).
  const b = host === document.body ? { left: 0, right: window.innerWidth } : host.getBoundingClientRect();
  tip.style.maxWidth = `${Math.min(440, b.right - b.left - 12)}px`;
  tip.classList.add("on");
  const r = el.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  const below = r.top + r.height / 2 < window.innerHeight / 2;
  const x = Math.min(b.right - t.width - 6, Math.max(b.left + 6, r.left + r.width / 2 - t.width / 2));
  const y = below ? r.bottom + 7 : r.top - t.height - 7;
  tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

function hide(): void {
  clearTimeout(timer);
  current = null;
  tip?.classList.remove("on");
}

export function installTooltips(): void {
  document.addEventListener("pointerover", (e) => {
    const el = (e.target as Element | null)?.closest<HTMLElement>("[data-tip]");
    // Still over the element that was clicked (a move inside it, or its content drawn again): no tooltip again.
    // The click may have drawn the button again: another element under a pointer that did not move is the same button.
    if (el && pressed && !pressed.isConnected && Math.abs(e.clientX - pressedAt.x) < 3 && Math.abs(e.clientY - pressedAt.y) < 3) pressed = el;
    if (el && el === pressed) return;
    pressed = null;
    if (el === current) return;
    hide();
    if (!el) return;
    current = el;
    timer = window.setTimeout(() => current === el && el.isConnected && show(el), 350);
  });
  document.addEventListener(
    "pointerdown",
    (e) => {
      pressed = (e.target as Element | null)?.closest<HTMLElement>("[data-tip]") ?? null;
      pressedAt = { x: e.clientX, y: e.clientY };
      hide();
    },
    true,
  );
  document.addEventListener("keydown", hide, true);
  window.addEventListener("blur", hide);
}
