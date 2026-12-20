/**
 * Moving nodes of the Timeline layout into a full-screen workspace and back (Text mode, Edit
 * with AI): each move remembers the node's parent and the node after it; `restore` puts every
 * moved node back, the last moved first.
 */
interface Home {
  node: HTMLElement;
  parent: Node;
  next: Node | null;
}

export class NodeMover {
  private homes: Home[] = [];

  /** Moves `node` into `into` (before `before`), remembering where it was. */
  move(node: HTMLElement, into: HTMLElement, before: Node | null = null): void {
    this.homes.push({ node, parent: node.parentNode!, next: node.nextSibling });
    into.insertBefore(node, before);
  }

  /** Puts every moved node back where it was. */
  restore(): void {
    for (const m of this.homes.reverse()) m.parent.insertBefore(m.node, m.next);
    this.homes = [];
  }

  get moved(): boolean {
    return this.homes.length > 0;
  }
}
