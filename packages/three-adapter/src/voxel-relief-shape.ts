/**
 * How a face of a modular body is carved: what one point of it does, and how finely a stretch of it is split. Written
 * over scalar operations, so the GPU (voxel-relief-pass.ts, voxel-relief-program.ts) and the test that looks for
 * cracks run the same steps.
 *
 * **No crack, by construction.** Two faces that share an edge never see each other, so whatever a point of the edge
 * does is worked out from what both know of it: where it is, the edge's kind and what its ends do (the patch record
 * says the same of an edge and of a corner to every face at it, voxel `relief-patches.ts`), and heights read at one
 * place whichever face asks. An edge's points are its level's, and its level comes from its own middle and the deeper of the
 * materials at it, so a face split finer than its edge closes up to the edge's points.
 *
 * **What a point does.** It sinks below its face by the height read there. By a crease (a building's corner, the foot
 * of a wall) it also moves along the face as the other face sinks, so the corner itself is notched where a joint
 * reaches it, and the height goes over to the one both faces take at the crease. By a corner where surfaces looking
 * three ways meet (a wall's top at a building's corner, a step's end) it goes over to where that corner goes: as deep
 * along all three, or the tip would stand out of the edges carved beside it. Toward an edge or a corner that stays it
 * comes to rest. The reach of a crease ends at the next corner it does not run straight through, which is what keeps it
 * from reaching a neighbour that has no such edge.
 */
import type { ScalarOps } from '@thirdlight/shared';
import { VOXEL_SIZE_M } from '@thirdlight/voxel';

/** The finest a face is split: 2^7 stretches along its edge, a point every 4 mm. */
export const RELIEF_MAX_LEVEL = 7;
/** The finest lattice there is a mesh of; a face split finer is drawn as several of these. */
export const RELIEF_MESH_LEVEL = 5;
/** Lattice units along a face's edge: every level's points lie on them. */
export const RELIEF_UNITS = 2 ** RELIEF_MAX_LEVEL;
/** Metres a unit: a power of two, so a point's place in a chunk is exact. */
export const RELIEF_UNIT_M = VOXEL_SIZE_M / RELIEF_UNITS;

/** Metres from an edge or a corner that stays over which the carving comes in. */
export const RELIEF_REST_M = 0.12;
/** Beside a kit piece's edge the face stays still this far (the piece reaches over it), and is carved whole from there. */
const PIECE_STILL_M = 0.08;
const PIECE_FULL_M = 0.2;
/**
 * How far from a crease its two faces are carved as one: this many times the depth of the material there (more than
 * once, or the points beside it would pass one another), at least and at most.
 */
const CREASE_DEPTHS = 2.5;
const CREASE_MIN_M = 0.05;
const CREASE_MAX_M = VOXEL_SIZE_M / 2;
/** The same for a carved corner and the surfaces round it: farther, as these move two ways along themselves at once. */
const CORNER_DEPTHS = 3;
/** A body's outer corners are worn round over this many times the depth of their material. */
const WORN_DEPTHS = 0.4;
/** Where a material's depth covers fewer pixels than this its points stand farther apart by as much: they would show nothing. */
const SHALLOW_PIXELS = 3;
/** What a length is divided by at least. */
const TINY = 1e-6;

/** Scalar operations that can also hold a value used more than once, and leave work undone where nothing needs it. */
export interface ReliefOps<F, B> extends ScalarOps<F, B> {
  hold(a: F): F;
  /** `make()` where `c`, else `or`. */
  when(c: B, make: () => readonly F[], or: readonly F[]): readonly F[];
}

/** What lies `x` and `z` along the axes of a frame turned about up, along those the frame is turned in (`cos`, `sin`: of its turn, as three.js turns). */
export function reliefTurned<F, B>(o: ScalarOps<F, B>, x: F, z: F, cos: F, sin: F): [F, F] {
  return [o.add(o.mul(x, cos), o.mul(z, sin)), o.sub(o.mul(z, cos), o.mul(x, sin))];
}

/** A point of a face, as it stands before it is carved. */
export interface ReliefPoint<F> {
  /** Metres from the face's low corner along its first and its second axis. */
  readonly s: F;
  readonly t: F;
  /** The kinds (voxel `RELIEF_EDGE`) of its edges at the low and the high end of the first axis, then of the second. */
  readonly edges: readonly [F, F, F, F];
  /** What its corners do (voxel `RELIEF_CORNER`): the low ends of both axes, the first's high end, the second's, both. */
  readonly corners: readonly [F, F, F, F];
  /** How much of the carving shows here at all, 0 … 1: by where the point is alone. */
  readonly weight: F;
}

/** What a point's place depends on besides itself (metres). */
export interface ReliefReads<F> {
  /** How far the surface lies below the face where the point is once it has moved along the face's axes by `ds`, `dt`, and how deep its material goes there. */
  face(ds: F, dt: F): readonly [F, F];
  /** The same for the crease along edge `edge` (0 … 3), `along` metres from its low end; whichever of its faces asks. */
  crease(edge: F, along: F): readonly [F, F];
  /** The same for the carved corner at (s, t), where the surface looks along the face's axes too: 1 or −1 along each. */
  corner(s: F, t: F, looks: readonly [F, F]): readonly [F, F];
}

/** The corners at the low and the high end of each edge. */
const EDGE_CORNERS = [[0, 2], [1, 3], [0, 1], [2, 3]] as const;

/** 0 at 0 and below, 1 at 1 and above, eased. */
export function reliefEase<F, B>(o: ScalarOps<F, B>, x: F): F {
  const t = o.min(o.max(x, o.n(0)), o.n(1));
  return o.mul(o.mul(t, t), o.sub(o.n(3), o.add(t, t)));
}

/** A point among its face's edges: how far it lies from each, how far along that its low and its high end are, and which corners a crease does not run straight through. */
function amongEdges<F, B>(o: ReliefOps<F, B>, { s, t, corners }: ReliefPoint<F>): { near: F[]; low: F[]; high: F[]; ends: B[] } {
  const size = o.n(VOXEL_SIZE_M);
  const s1 = o.hold(o.sub(size, s));
  const t1 = o.hold(o.sub(size, t));
  return { near: [s, s1, t, t1], low: [t, t, s, s], high: [t1, t1, s1, s1], ends: corners.map((c) => o.lt(o.n(0.5), c)) };
}

/**
 * Where a point goes: metres along the face's first and second axis, and below it. The fourth: how deep the material
 * lies there as far as it is carved, the same for every face at an edge.
 */
export function reliefShift<F, B>(o: ReliefOps<F, B>, p: ReliefPoint<F>, reads: ReliefReads<F>): readonly [F, F, F, F] {
  const { edges, corners } = p;
  const size = o.n(VOXEL_SIZE_M);
  const zero = o.n(0);
  const one = o.n(1);
  const half = o.n(0.5);
  const carved = o.n(1.5);
  const { near, low, high, ends } = amongEdges(o, p);
  // Along each edge, how far the next corner is that it does not run straight through.
  const run = EDGE_CORNERS.map(([a, b], k) => o.hold(o.min(o.select(ends[a]!, low[k]!, size), o.select(ends[b]!, high[k]!, size))));

  let w = p.weight;
  // The carved corner the point lies by: one at most, as none reaches past the middle of the face.
  let tip = zero;
  let tipAway = zero;
  let tipS = zero;
  let tipT = zero;
  for (let i = 0; i < 4; i++) {
    const [ds, dt] = [near[i & 1]!, near[2 + (i >> 1)]!];
    const away = o.hold(o.sqrt(o.add(o.mul(ds, ds), o.mul(dt, dt))));
    const moves = o.lt(carved, corners[i]!);
    w = o.mul(w, o.select(ends[i]!, o.select(moves, one, reliefEase(o, o.div(away, o.n(RELIEF_REST_M)))), one));
    const by = o.lt(away, o.select(moves, o.n(CREASE_MAX_M), zero));
    tip = o.select(by, corners[i]!, tip);
    tipAway = o.select(by, away, tipAway);
    tipS = o.select(by, (i & 1) === 1 ? size : zero, tipS);
    tipT = o.select(by, (i & 2) === 2 ? size : zero, tipT);
  }
  for (let k = 0; k < 4; k++) {
    const bare = reliefEase(o, o.div(near[k]!, o.max(o.min(o.n(RELIEF_REST_M), run[k]!), o.n(TINY))));
    const shrunk = o.max(o.min(o.div(run[k]!, o.n(PIECE_FULL_M)), one), o.n(TINY));
    const piece = reliefEase(o, o.div(o.sub(o.div(near[k]!, shrunk), o.n(PIECE_STILL_M)), o.n(PIECE_FULL_M - PIECE_STILL_M)));
    w = o.mul(w, o.select(o.lt(edges[k]!, o.n(2.5)), one, o.select(o.lt(edges[k]!, o.n(3.5)), bare, piece)));
  }
  const weight = o.hold(w);

  return o.when(o.lt(zero, weight), () => {
    tip = o.hold(tip);
    const tipped = o.lt(carved, tip);
    // Which way the surface looks along the face's axes there (the code is 2, + 1 toward + along the first, + 2 along the second).
    const second = o.lt(o.n(3.5), tip);
    const looks = [o.select(o.lt(o.n(2.5), o.select(second, o.sub(tip, o.n(2)), tip)), one, o.n(-1)), o.select(second, one, o.n(-1))] as const;
    const [tipDown, tipDepth] = o.when(tipped, () => reads.corner(tipS, tipT, looks), [zero, zero]) as [F, F];
    const tipReach = o.min(o.max(o.mul(tipDepth, o.n(CORNER_DEPTHS)), o.n(CREASE_MIN_M)), o.n(CREASE_MAX_M));
    // How much of what the face and its creases do is left there: none at the corner itself.
    const rest = o.hold(o.select(tipped, reliefEase(o, o.div(tipAway, tipReach)), one));
    const pull = o.hold(o.mul(tipDown, o.sub(one, rest)));

    // The crease the point lies by: one at most. Each reaches no farther than the next corner it does not run straight
    // through is, so two that meet in one part at the line between them.
    let edge = o.n(-1);
    let away = zero;
    let along = zero;
    let reach = zero;
    let up = one;
    for (let k = 0; k < 4; k++) {
      const at = o.select(o.lt(half, edges[k]!), o.select(o.lt(edges[k]!, o.n(2.5)), o.min(o.n(CREASE_MAX_M), run[k]!), zero), zero);
      const by = o.lt(near[k]!, at);
      edge = o.select(by, o.n(k), edge);
      away = o.select(by, near[k]!, away);
      along = o.select(by, low[k]!, along);
      reach = o.select(by, run[k]!, reach);
      up = o.select(by, o.select(o.lt(edges[k]!, o.n(1.5)), one, o.n(-1)), up);
    }
    edge = o.hold(edge);
    const creased = o.lt(o.n(-0.5), edge);
    const [h, depth] = o.when(creased, () => reads.crease(edge, along), [zero, zero]) as [F, F];
    const wide = o.min(o.max(o.mul(depth, o.n(CREASE_DEPTHS)), o.n(CREASE_MIN_M)), o.n(CREASE_MAX_M));
    // 0 on the crease, 1 where it reaches no farther.
    const x = o.hold(o.select(creased, o.min(o.div(away, o.max(o.min(wide, reach), o.n(TINY))), one), one));
    // How deep the point goes along an axis, whichever of the faces there it is the depth of: the same steps each time,
    // or two faces would place the edge between them a rounding apart.
    const deep = (d: F): F => o.hold(o.mul(o.add(o.mul(d, rest), pull), weight));
    // Along the face as the other faces sink, against the way they look.
    const shift = o.hold(o.mul(h, o.sub(one, x)));
    const across = o.lt(edge, o.n(1.5));
    const ds = o.hold(o.mul(o.sub(zero, o.select(tipped, looks[0], up)), deep(o.select(across, shift, zero))));
    const dt = o.hold(o.mul(o.sub(zero, o.select(tipped, looks[1], up)), deep(o.select(across, zero, shift))));
    const [own, ownDepth] = reads.face(ds, dt);
    return [ds, dt, deep(o.add(h, o.mul(o.sub(own, h), reliefEase(o, x)))), o.mul(o.select(creased, depth, o.select(tipped, tipDepth, ownDepth)), weight)];
  }, [zero, zero, zero, zero]) as unknown as readonly [F, F, F, F];
}

/**
 * How a body's outer corner is worn round: what the surface's normal gains there along the face's first and second
 * axis, from as much as the face's own on the corner itself (both faces at it shade alike) to nothing `depth` (as
 * {@link reliefShift} gives it) times {@link WORN_DEPTHS} away. `spacing`: how far apart points stand there. Where they
 * stand too far apart for it the corner is left sharp by as much.
 */
export function reliefWorn<F, B>(o: ReliefOps<F, B>, p: ReliefPoint<F>, depth: F, spacing: F): readonly [F, F] {
  const { edges } = p;
  const [zero, one, far] = [o.n(0), o.n(1), o.n(1e6)];
  const width = o.hold(o.max(o.mul(depth, o.n(WORN_DEPTHS)), o.n(TINY)));
  const most = o.hold(o.min(o.div(width, spacing), one));
  const { near, low, high, ends } = amongEdges(o, p);
  /** `yes` where edge `k` is an outer corner's: the other face looks away from this one's inside. */
  const outer = (k: number, yes: F, no: F): F => {
    const kind = o.n(1.5 - (k & 1));
    return o.select(o.lt(kind, edges[k]!), o.select(o.lt(edges[k]!, o.add(kind, one)), yes, no), no);
  };
  const turns = EDGE_CORNERS.map(([a, b], k) => {
    // It ends thinning out, but where another outer corner of the face begins the two go round together.
    const [besideLow, besideHigh] = k < 2 ? [2, 3] : [0, 1];
    const run = o.min(o.select(ends[a]!, outer(besideLow!, far, low[k]!), far), o.select(ends[b]!, outer(besideHigh!, far, high[k]!), far));
    const turned = o.mul(o.max(o.sub(one, o.div(near[k]!, width)), zero), o.min(o.div(run, width), one));
    return outer(k, o.mul(turned, most), zero);
  });
  return [o.sub(turns[1]!, turns[0]!), o.sub(turns[3]!, turns[2]!)];
}

/** What the split of faces follows of the view (metres). */
export interface ReliefEye<F> {
  /** What a pixel covers a metre away, and wherever it is (a view without perspective). */
  readonly pixelPerMetre: F;
  readonly pixelM: F;
  /** Pixels between two points. */
  readonly points: F;
  /** Where the carving has faded out: nothing is split from there on. */
  readonly end: F;
}

/** How far apart (metres) points stand on a material `depth` metres deep, `away` metres from the eye. */
export function reliefSpacing<F, B>(o: ScalarOps<F, B>, eye: ReliefEye<F>, away: F, depth: F): F {
  const pixel = o.add(o.mul(eye.pixelPerMetre, away), eye.pixelM);
  return o.mul(o.mul(pixel, eye.points), o.max(o.n(1), o.div(o.mul(pixel, o.n(SHALLOW_PIXELS)), o.max(depth, o.n(TINY)))));
}

/**
 * The level (0 … {@link RELIEF_MAX_LEVEL}) of an edge of kind `kind`, or (`kind` 0) of a face's inside: by where its
 * middle is and the deepest material at it, which every face at an edge says alike. An edge that stays is one line.
 */
export function reliefLevel<F, B>(o: ReliefOps<F, B>, eye: ReliefEye<F>, kind: F, away: F, depth: F): F {
  const spacing = o.hold(reliefSpacing(o, eye, away, depth));
  let level = o.n(0);
  for (let k = 0; k < RELIEF_MAX_LEVEL; k++) level = o.add(level, o.select(o.lt(spacing, o.n(VOXEL_SIZE_M / 2 ** k)), o.n(1), o.n(0)));
  const carved = o.select(o.lt(o.n(0), depth), o.select(o.lt(away, eye.end), level, o.n(0)), o.n(0));
  return o.select(o.lt(kind, o.n(2.5)), carved, o.n(0));
}

/** A level's stretches along an edge: how many units one is, and 1 / that (powers of two: exact). */
export interface ReliefStep<F> {
  readonly units: F;
  readonly per: F;
}

/**
 * Where a lattice vertex stands on its face, in units: `i`, `j` its place in the whole face's lattice of `step`; on the
 * face's border it goes to the nearest point of that edge's own level.
 */
export function reliefVertex<F, B>(o: ReliefOps<F, B>, i: F, j: F, step: ReliefStep<F>, edges: readonly [ReliefStep<F>, ReliefStep<F>, ReliefStep<F>, ReliefStep<F>]): readonly [F, F] {
  const x = o.hold(o.mul(i, step.units));
  const y = o.hold(o.mul(j, step.units));
  const half = o.n(0.5);
  const last = o.n(RELIEF_UNITS - 0.5);
  const snap = (v: F, to: ReliefStep<F>): F => o.mul(o.floor(o.add(o.mul(v, to.per), half)), to.units);
  return [
    o.select(o.lt(y, half), snap(x, edges[2]), o.select(o.lt(last, y), snap(x, edges[3]), x)),
    o.select(o.lt(x, half), snap(y, edges[0]), o.select(o.lt(last, x), snap(y, edges[1]), y)),
  ];
}
