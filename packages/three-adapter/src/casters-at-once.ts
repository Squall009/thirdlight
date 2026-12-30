/**
 * A shadow map's casters drawn one after the other, past three (`caster-draws.ts`): for a map that takes others in
 * every drawing. A lamp's view holds a few of a town's batches and the view drawn after it a few others, each of them
 * with other copies: a recording of them all would have the card go through every one for each view, to find that most
 * have no copies in it.
 *
 * So each is set and drawn in the render at hand as three would, but for what is set already: one buffer holds all
 * their copies, and what they share is looked at once for all.
 */
import { INSTANCE_MATRIX_FLOATS } from './attribute-instancing';
import { alike, CASTER_PACKS_URL_PARAM, CasterDraws, type AlikeCasters, type KnownCaster } from './caster-draws';
import { keptDrawsOf, type Kept, type RenderContext, type RendererParts } from './kept-draws';
import { passCastersOf } from './pass-casters';
import { inRender, nothingSet, setDraw } from './recorded-draw';
import { pageSearch } from './renderer-factory';

/** How often three draws a caster as it was before it is known: one that moves, and one of a map that is kept, which draws it seldom. */
const SETTLED_DRAWS = 2;
const KEPT_MAP_DRAWS = 1;
/** The drawings after which one no map took anything of is known no more, and how often that is looked at. */
const FORGET_DRAWINGS = 2400;
const SWEEP_DRAWINGS = 240;

interface Alike extends AlikeCasters {
  readonly members: Set<KnownCaster>;
}

const COPY_BYTES = INSTANCE_MATRIX_FLOATS * 4;

export class CastersAtOnce extends CasterDraws<Alike> {
  protected override readonly beginsAtNone = true;
  private settledAfter = SETTLED_DRAWS;

  /** For the parts of a map that is kept ({@link for}). */
  static forKept(renderer: object): CastersAtOnce | null {
    const c = CastersAtOnce.for(renderer);
    if (c !== null) c.settledAfter = KEPT_MAP_DRAWS;
    return c;
  }

  /** For the maps `renderer` draws in one kind of target (null: it keeps no draws, or this is not wanted). */
  static for(renderer: object): CastersAtOnce | null {
    const r = renderer as RendererParts;
    const kept = keptDrawsOf(r);
    if (r.backend?.isWebGPUBackend !== true || kept === null || new URLSearchParams(pageSearch()).get(CASTER_PACKS_URL_PARAM) === 'off') return null;
    return new CastersAtOnce(r, kept);
  }

  protected renew(): void {
    // (Nothing names what is the card's from one drawing to the next.)
  }

  protected isSettled(k: Kept): boolean {
    return k.redrawn >= this.settledAfter;
  }

  protected join(m: KnownCaster): boolean {
    let among: Alike | null = null;
    for (const p of this.packs) if (alike(p, m.k, m.part)) among = p;
    if (among === null) this.packs.add((among = { part: m.part, k: m.k, wanted: -1, want: [], dissolved: false, members: new Set() }));
    among.members.add(m);
    m.among = among;
    return true;
  }

  protected override ready(...asked: Parameters<CasterDraws<Alike>['ready']>): boolean {
    return this.kept.hasAll(asked[0].k) && super.ready(...asked);
  }

  protected stands(pack: Alike): boolean {
    return !pack.dissolved;
  }

  protected play(packs: readonly Alike[], context: RenderContext): void {
    const { copiesBuffer } = this;
    inRender(this.backend, context, (pass) => {
      const sets = nothingSet();
      for (const pack of packs) {
        for (const m of pack.want) {
          if (m.among !== pack) continue;
          // (Another number to begin at costs nothing, another place in the buffer has it bound anew.)
          const from = m.counts ? 0 : m.from;
          setDraw(pass, sets, m.set, m.bound, m.column, copiesBuffer, (m.from - from) * COPY_BYTES);
          if (m.set.index !== null) pass.drawIndexed(m.length, m.n, m.first, 0, from);
          else pass.draw(m.length, m.n, m.first, from);
        }
      }
    });
  }

  protected settle(): void {
    if (this.frame % SWEEP_DRAWINGS !== 0) return;
    for (const m of [...this.members.values()]) if (this.frame - m.wanted > FORGET_DRAWINGS || passCastersOf(m.object) !== m.cast) this.leave(m);
  }

  protected grew(): void {
    // (They are read from where they lie as each is drawn.)
  }

  protected gone(m: KnownCaster, pack: Alike): void {
    pack.members.delete(m);
    if (pack.members.size === 0) this.dissolve(pack);
  }

  protected all(pack: Alike): readonly KnownCaster[] {
    return [...pack.members];
  }
}
