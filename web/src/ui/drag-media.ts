/**
 * A library file being dragged to the timeline.
 *
 * While a drag is on, the page can only read the dataTransfer's types, not its
 * data, so the timeline would not know which file (and so how long a clip) is
 * coming until the drop. The library notes it here on dragstart; the timeline
 * reads it on dragover to draw the clip-to-be at its real length.
 */
let current: string | null = null;

/** Starts dragging library file `assetId` (its id also goes in the dataTransfer, for the drop). */
export function startMediaDrag(e: DragEvent, assetId: string): void {
  current = assetId;
  const dt = e.dataTransfer!;
  dt.setData("application/x-chris-asset", assetId);
  dt.effectAllowed = "copy";
  // No picture under the pointer: the timeline draws the clip itself, and the name is on it.
  const blank = document.createElement("div");
  blank.className = "drag-blank";
  document.body.appendChild(blank);
  dt.setDragImage(blank, 0, 0);
  setTimeout(() => blank.remove());
}

/** The library file being dragged, if any. */
export function draggedMedia(): string | null {
  return current;
}

window.addEventListener("dragend", () => (current = null), true);
window.addEventListener("drop", () => setTimeout(() => (current = null)), true);
