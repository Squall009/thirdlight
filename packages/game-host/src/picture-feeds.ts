/**
 * What the pictures of a split screen read of the game.
 *
 * A scene adapter draws each picture, and an adapter reads its game as if it were the only one that did. How things
 * stand (where objects are, what is lit, what is paused) each of them reads for itself, and its camera and what is
 * hidden from it through its own view. But some things are taken from the game once: the effects, decals and material
 * values asked for since the last frame, and which objects moved since then. Those are handed to every picture here,
 * whichever takes them first.
 *
 * A picture that joins later (a player comes in the middle of a game) begins with all that shows by then: every object
 * where it is, and what was asked before as the first picture still has it. One that was not drawn for a while (its
 * programs being built, one shot of a cutscene shown to everybody) goes on with what is asked from then on: of the
 * effects started meanwhile it plays those that still go on.
 */
import type { ScreenAim } from '@thirdlight/project-model';
import type { InterpolatedVisitor, Runtime } from '@thirdlight/runtime';
import type { EffectRequestLike, SceneAdapter } from '@thirdlight/three-adapter';

/** What still shows of what was asked before in the first picture, by what it is taken with (null: ask again in the next frame). */
type AskedBefore = () => { readonly [K in Queue]: readonly unknown[] } | null;

/** The requests a game hands out once. */
const QUEUES = ['takeEffectRequests', 'takeDecalRequests', 'takeMaterialChanges'] as const;
type Queue = (typeof QUEUES)[number];

/** One picture's reading of the game. */
interface Reader {
  /** What others took and this picture did not have yet. */
  readonly waiting: Record<Queue, unknown[]>;
  /** The objects that moved since its last frame (null: it has read none yet, all are new to it). */
  moved: Set<string> | null;
  /** Frames others took effects in since it last did. */
  behind: number;
}

/** Frames after which a picture is behind: an effect started longer ago is not started late. */
const BEHIND_FRAMES = 15;

type Effect = EffectRequestLike;
/** What plays an effect request starts or stops: a script's play by its number, an object's own by the object. */
const playOf = (r: Effect): string => (r.source === 'component' ? `of ${r.entityId}` : `${r.handle}`);

export class PictureFeeds {
  private readonly readers = new Set<Reader>();
  private readonly at: [number[], number[], number[]] = [[0, 0, 0], [0, 0, 0, 1], [1, 1, 1]];

  constructor(private readonly rt: Runtime) {}

  /**
   * The game as one picture reads it. `view`: the view it is drawn from (absent: the main one); `aim`: where the middle
   * of that lies in the picture (null: in its middle). `before`: what was asked before this picture joined (absent: it is
   * there from the start).
   */
  open(of: { readonly view?: string; readonly aim?: () => ScreenAim | null } = {}, before?: AskedBefore): { readonly runtime: Runtime; close(): void } {
    const { view, aim } = of;
    const { rt } = this;
    const reader: Reader = { waiting: { takeEffectRequests: [], takeDecalRequests: [], takeMaterialChanges: [] }, moved: null, behind: 0 };
    let joins = before;
    const own: Record<string, unknown> = {};
    for (const q of QUEUES) {
      if (rt[q] === undefined) continue;
      own[q] = () => {
        if (joins !== undefined) {
          const asked = joins();
          if (asked === null) return [];
          joins = undefined;
          this.begin(reader, asked);
        }
        this.take(q, reader);
        const mine = reader.waiting[q].splice(0);
        return q === 'takeEffectRequests' && before !== undefined ? this.caughtUp(reader, mine as Effect[], before) : mine;
      };
    }
    if (rt.forEachMoved !== undefined) own['forEachMoved'] = (visit: InterpolatedVisitor) => this.moved(reader, visit);
    own['readCameraView'] = (p: number[], r: number[]) => {
      const lens = rt.readCameraView?.(p, r, view) ?? null;
      const at = aim?.() ?? null;
      return lens === null || at === null ? lens : { ...lens, aim: at };
    };
    if (view !== undefined) {
      Object.assign(own, {
        cameraView: () => rt.cameraView?.(view) ?? null,
        hiddenEntities: () => rt.hiddenEntities!(view),
        setCameraViewport: (w: number, h: number) => rt.setCameraViewport?.(w, h, view) ?? false,
      });
    }
    // One that joins is handed nothing before its first frame: what still shows by then it is told with that.
    if (joins === undefined) this.readers.add(reader);
    return { runtime: answering(rt, own), close: () => void this.readers.delete(reader) };
  }

  /** A picture's first frame: what was asked before it and still shows, then what the first picture has not taken yet. */
  private begin(reader: Reader, asked: NonNullable<ReturnType<AskedBefore>>): void {
    for (const q of QUEUES) {
      const first = this.readers.values().next().value;
      reader.waiting[q].push(...asked[q], ...(first?.waiting[q] ?? []));
    }
    this.readers.add(reader);
  }

  private take(q: Queue, by: Reader): void {
    const taken = this.rt[q]!();
    if (taken.length > 0) for (const r of this.readers) r.waiting[q].push(...taken);
    if (q === 'takeEffectRequests') for (const r of this.readers) if (r !== by) r.behind += 1;
  }

  /** A further picture's effects: of the plays it is late for, those the first picture still has. */
  private caughtUp(reader: Reader, mine: Effect[], first: AskedBefore): Effect[] {
    const late = mine.length > 0 && reader.behind > BEHIND_FRAMES * (this.readers.size - 1);
    const asked = late ? first() : null;
    if (late && asked === null) {
      reader.waiting.takeEffectRequests.unshift(...mine);
      return [];
    }
    reader.behind = 0;
    if (asked === null) return mine;
    const still = new Set((asked.takeEffectRequests as readonly Effect[]).filter((r) => r.op === 'play').map(playOf));
    return mine.filter((r) => r.op !== 'play' || still.has(playOf(r)));
  }

  private moved(reader: Reader, visit: InterpolatedVisitor): boolean {
    const { rt } = this;
    const mine = reader.moved;
    if (mine === null) {
      reader.moved = new Set();
      return rt.forEachInterpolated!(visit);
    }
    const others: Set<string>[] = [];
    for (const r of this.readers) if (r !== reader && r.moved !== null) others.push(r.moved);
    const there = rt.forEachMoved!((id, position, rotation, scale) => {
      mine.delete(id);
      for (const o of others) o.add(id);
      visit(id, position, rotation, scale);
    });
    const [p, r, s] = this.at;
    for (const id of mine) if (rt.readInterpolated!(id, p, r, s)) visit(id, p, r, s);
    mine.clear();
    return there;
  }
}

/** What still shows in a picture, as another one that joins begins with it. */
export const askedOf = (first: () => SceneAdapter | null): AskedBefore => () => {
  const asked = first()?.asked?.();
  if (asked === undefined) return { takeEffectRequests: [], takeDecalRequests: [], takeMaterialChanges: [] };
  return asked === null ? null : { takeEffectRequests: asked.effects, takeDecalRequests: asked.decals, takeMaterialChanges: asked.materials };
};

/** An object that answers as `of` does, but for what `own` answers. */
function answering<T extends object>(of: T, own: Readonly<Record<string, unknown>>): T {
  const bound = new Map<PropertyKey, { readonly of: unknown; readonly call: unknown }>();
  return new Proxy(of, {
    get(target, key) {
      if (typeof key === 'string' && Object.hasOwn(own, key)) return own[key];
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      // A method runs on the object it is of; one made for each is kept, as an adapter asks for it every frame.
      let b = bound.get(key);
      if (b?.of !== value) bound.set(key, (b = { of: value, call: (value as (...args: unknown[]) => unknown).bind(target) }));
      return b.call;
    },
  });
}
