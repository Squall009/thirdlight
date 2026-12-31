/**
 * Which entities hang below which, by their ids (the world table keeps only
 * parents), and what they show: a node each, or nothing. Children of one that
 * left keep its id: they hang under it again when it comes back.
 */
import { emptied } from '@thirdlight/shared';

export interface EntityTreeHost<Node> {
  /** Whether the entity is there now. */
  has(id: string): boolean;
  node(id: string): Node | undefined;
}

export class EntityTree<Node> {
  private readonly kids = new Map<string, Set<string>>();
  /** What {@link nodesFrom} found at this revision. */
  private found = new Map<string, readonly Node[]>();
  private foundAt = 0;

  constructor(private readonly host: EntityTreeHost<Node>) {}

  /** `id` hangs under `parent` now, no longer under `before` (null: none). */
  move(id: string, before: string | null, parent: string | null): void {
    if (before !== null) {
      const set = this.kids.get(before);
      if (set?.delete(id) === true && set.size === 0) this.kids.delete(before);
    }
    if (parent === null) return;
    const set = this.kids.get(parent);
    if (set === undefined) this.kids.set(parent, new Set([id]));
    else set.add(id);
  }

  /** The entities `from` and all below them, any depth; a parent cycle (reported by the world table) ends where it closes. */
  below(from: Iterable<string>): Set<string> {
    const out = new Set<string>();
    const open = [...from];
    for (let id = open.pop(); id !== undefined; id = open.pop()) {
      if (out.has(id)) continue;
      out.add(id);
      for (const kid of this.kids.get(id) ?? []) open.push(kid);
    }
    return out;
  }

  /**
   * The nodes of `id` and of every entity below it, its own first. `revision`: another number once anything came or
   * went; until then they are looked up once (several ask for the same few in every frame).
   */
  nodesFrom(id: string, revision: number): readonly Node[] {
    if (this.foundAt !== revision) {
      this.found = emptied(this.found);
      this.foundAt = revision;
    }
    let nodes = this.found.get(id);
    if (nodes !== undefined) return nodes;
    nodes = this.host.has(id) ? [...this.below([id])].flatMap((at) => this.host.node(at) ?? []) : [];
    this.found.set(id, nodes);
    return nodes;
  }
}
