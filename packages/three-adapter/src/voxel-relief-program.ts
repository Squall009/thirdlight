/**
 * The program that draws carved faces: the surface's own (the same material, light and texture reads), its vertices the
 * points of the lattices the pass listed (voxel-relief-pass.ts), each worked out from its patch and moved by the heights
 * of the material there (voxel-relief-shape.ts).
 *
 * A vertex carries no data of its own but its place in a lattice. What the surface's program reads of a mesh (position,
 * normal, crack, owner) is answered from the patch instead, through the attributes' hook of the material's context, so
 * the surface's program is built as it stands.
 *
 * The points move, the faces' normals do not: the texture's own say how its heights lie. Two things they cannot know are
 * added to them: where a body's outer corner is worn round, and that what is seen faces the eye.
 *
 * One draw holds the faces of a world and of the structure grids in it. All of a face is worked out in the frame of its
 * own grid; its points and normals are then put where that stands.
 *
 * All else takes the surface as flat: what casts its shadow is, and a decal is put on it so. A pixel therefore asks for
 * its shadow and its marks at the place of the flat face that it lies below, and a mark runs over the stones and through
 * the joints between them.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { RELIEF_EDGE, SURFACE_OWNER_STEPS_PER_CELL, VOXEL_SIZE_M } from '@thirdlight/voxel';

import { cameraRelativeModelView } from './camera-relative';
import type { N } from './effects-tsl';
import { needsPreviousPlace, OWN_PREVIOUS_POSITION_KEY } from './motion-vectors';
import { DECAL_FACING, DECAL_PLACE } from './projected-decals';
import type { GroundRows } from './voxel-ground-rows';
import { SUN_FIELD_SOFT_COVER_KEY } from './voxel-sun-field';
import { faceOf, levelStep, TSL_RELIEF_OPS as o, turnedBy, unpackLattice, type FaceNodes, type ReliefViewNodes } from './voxel-relief-nodes';
import { RELIEF_MESH_LEVEL, RELIEF_UNIT_M, reliefEase, reliefShift, reliefSpacing, reliefVertex, reliefWorn } from './voxel-relief-shape';
import { VOXEL_OWNER_ATTRIBUTE, type VoxelSurfaceShader } from './voxel-surface';
import { VOXEL_CRACK_ATTRIBUTE } from './voxel-surface-damage';
import { NODE_OPS, textureHeightAt } from './voxel-surface-sets';
import { heightBlend } from './voxel-surface-wetness';

const TSL: N = TSLTyped;
const { Fn, If, Loop, float, select, uint, vec3 } = TSL;

/** The attribute that holds a vertex's place in its lattice. */
export const LATTICE_ATTRIBUTE = 'voxelLattice';

/** How far inside a crease's face (metres) both its faces read the height they take there. */
const CREASE_INSET_M = 0.03;
/** Toward a surface that is drawn flat the carving goes to nothing over this many metres. */
const FLAT_EASE_M = 0.25;
/** The owner attribute's values are read as shares of 127 (a normalised byte). */
const OWNER_UNIT = 1 / 127;

/**
 * How far into view (its cosine) a carved pixel's normal is turned at least. A stone's side shows where the flat face it
 * stands out of is seen edge-on or from behind: by the face's own normal it would mirror the sky.
 */
const LEAST_FACING = 0.15;
/** The smallest tile a height is read on (metres; a table's empty entry holds 0). */
const LEAST_TILE_M = 0.01;

/**
 * How far below its face the surface lies at `pos` (metres from the chunk's corner) on a face looking `n`, and how deep
 * its material goes there: the blend and the projection its pixels take, at the mip level of the points' distance there.
 */
function recessAt(s: VoxelSurfaceShader, rows: ReturnType<GroundRows['nodesAt']>, view: ReliefViewNodes, pos: N, n: N, away: N): [N, N] {
  const sets = s.sets!;
  const b = s.blend(rows, pos, n);
  const point = { n, gn: b.gn, p: b.p, gu: b.gu, gv: b.gv, bn: b.bn };
  const read = (m: N): { height: N; depth: N } => {
    const id = TSL.mod(m, s.matMask).toVar();
    const depth = s.look(id, 2).y.toVar();
    const tiles = s.look(id, 1).toVar();
    const tile = TSL.max(select(m.greaterThanEqual(s.matMask), tiles.x, tiles.y), LEAST_TILE_M);
    const texels = reliefSpacing(o, view.split, away, depth).mul(sets.edge!).div(tile);
    return { height: textureHeightAt(sets, m, point, TSL.log2(TSL.max(texels, 1)).toVar(), 'axis').toVar(), depth };
  };
  const [mA, mB] = [b.mA.toVar(), b.mB.toVar()];
  const first = read(mA);
  const second = { height: first.height.toVar(), depth: first.depth.toVar() };
  // Mostly one material lies here: the second is read only where there is one.
  const share = b.share.toVar();
  If(share.greaterThan(0), () => {
    const r = read(mB);
    second.height.assign(r.height);
    second.depth.assign(r.depth);
  });
  const both = heightBlend(NODE_OPS, first.height, first.depth, second.height, second.depth, share);
  return [both.recess, TSL.mix(first.depth, second.depth, both.share)];
}

/** How much of the carving is left at `at` (metres from the chunk's corner) beside the surfaces drawn flat (`flat`: {@link GroundRows.setFlat}). */
function besideFlat(flat: N, at: N, size: number): N {
  const w = float(1).toVar();
  If(flat.notEqual(uint(0)), () => {
    Loop({ start: uint(0), end: uint(27), type: 'uint', condition: '<', name: 'way' }, ({ way }: { way: N }) => {
      If(flat.shiftRight(way).bitAnd(uint(1)).equal(uint(1)), () => {
        const d = vec3(float(way.mod(uint(3))), float(way.div(uint(3)).mod(uint(3))), float(way.div(uint(9)))).sub(1).toVar();
        const gap = select(d.greaterThan(0.5), vec3(size).sub(at), select(d.lessThan(-0.5), at, vec3(0)));
        w.mulAssign(reliefEase(o, TSL.length(gap).div(FLAT_EASE_M)));
      });
    });
  });
  return w;
}

/** What the crease at a face's edge `edge` reads: the lower-numbered of its two faces, a little inside it, whichever of them asks. */
function creasePoint(face: FaceNodes, edge: N, along: N): { pos: N; normal: N } {
  const second = edge.greaterThan(1.5).toVar();
  const high = select(edge.sub(select(second, float(2), float(0))).greaterThan(0.5), float(1), float(0)).toVar();
  const [u, v] = face.across;
  const [e0, e1, e2, e3] = face.edges;
  const b = select(second, v, u).toVar();
  const kind = select(second, select(high.greaterThan(0.5), e3, e2), select(high.greaterThan(0.5), e1, e0));
  const up = kind.lessThan(RELIEF_EDGE.creaseUp + 0.5).toVar();
  const other = select(second, face.axes[1], face.axes[0]).mul(uint(2)).add(select(up, uint(1), uint(0)));
  const at = face.corner.add(b.mul(high.mul(VOXEL_SIZE_M))).add(select(second, u, v).mul(along)).toVar();
  const side = high.mul(2).sub(1).toVar();
  const way = select(up, float(1), float(-1)).toVar();
  const own = face.look.lessThan(other).toVar();
  // Round a corner the other face goes down from the edge, in one it stands up from it.
  const down = select(way.mul(side).greaterThan(0), float(-1), float(1));
  return {
    pos: at.add(select(own, b.mul(side.negate()), face.normal.mul(down)).mul(CREASE_INSET_M)).toVar(),
    normal: select(own, face.normal, b.mul(way)).toVar(),
  };
}

/** The turn of a grid in one word, for a varying, and its cosine and sine out of it. */
const packedTurn = ({ cos, sin }: { readonly cos: N; readonly sin: N }): N => TSL.packSnorm2x16(TSL.vec2(cos, sin));
function turnOf(word: N): [N, N] {
  const turn = TSL.unpackSnorm2x16(word).toVar();
  return [turn.x, turn.y];
}

/** The program of a surface's carved faces: `lattices` as the pass lists them, `patches` the store's. */
export function reliefProgram(surface: VoxelSurfaceShader, rows: GroundRows, view: ReliefViewNodes, lattices: { readonly nodes: N; readonly patches: N }): THREE.MeshStandardNodeMaterial {
  const cells = surface.layout.side - 2 * surface.layout.border;
  const lattice = unpackLattice(lattices.nodes.element(TSL.instanceIndex).toVar());
  const values = rows.nodesAt(lattice.row);
  const patch = lattices.patches.element(lattice.patch);
  /**
   * The vertex: where it goes and where it went when it was last drawn (metres), with the cosine and the sine of its
   * grid's turn; where on its face its texture is read and how far its normal turns there, along the face's two axes
   * each; how far out along the way the face looks its flat plane lies in the world.
   */
  const vertex = Fn(() => {
    const face = faceOf(patch.toVar());
    const [u, v] = face.across;
    const { place, flat, frame: number } = rows.carvedAt(lattice.row);
    const frame = view.frame(number);
    const mesh = TSL.min(lattice.level, uint(RELIEF_MESH_LEVEL));
    const corner = TSL.attribute(LATTICE_ATTRIBUTE, 'uvec2');
    const [x, y] = reliefVertex(o, float(corner.x.add(lattice.subI.shiftLeft(mesh))), float(corner.y.add(lattice.subJ.shiftLeft(mesh))), levelStep(lattice.level), [levelStep(lattice.edges[0]), levelStep(lattice.edges[1]), levelStep(lattice.edges[2]), levelStep(lattice.edges[3])]);
    const s = x.mul(RELIEF_UNIT_M).toVar();
    const t = y.mul(RELIEF_UNIT_M).toVar();
    const at = face.corner.add(u.mul(s)).add(v.mul(t)).toVar();
    const flatPlace = place.add(at).toVar();
    // Every read of the vertex is at the detail of its own place: the faces it lies between then read alike.
    const away = TSL.length(flatPlace.sub(frame.eye)).toVar();
    const weight = select(face.still, float(0), reliefEase(o, view.fade(away)).mul(besideFlat(flat, at, cells * surface.layout.cellMetres))).toVar();
    const from = (point: N, s2: N, t2: N): N => point.add(u.mul(s2)).add(v.mul(t2)).toVar();
    const point = { s, t, edges: face.edges, corners: face.corners, weight };
    const [ds, dt, down, depth] = reliefShift(o, point, {
      face: (s2, t2) => recessAt(surface, values, view, from(at, s2, t2), face.normal, away),
      crease: (edge, along) => {
        const { pos, normal } = creasePoint(face, edge, along);
        return recessAt(surface, values, view, pos, normal, away);
      },
      // Of the faces at a corner the ones that look along x are read, whichever asks.
      corner: (s2, t2, looks) => recessAt(surface, values, view, from(face.corner, s2, t2), vec3(face.normal.x.add(u.x.mul(looks[0])).add(v.x.mul(looks[1])), 0, 0).toVar(), away),
    });
    const [turnU, turnV] = reliefWorn(o, point, depth, reliefSpacing(o, view.split, away, depth));
    const carvedPlace = flatPlace.add(u.mul(ds).add(v.mul(dt)).sub(face.normal.mul(down))).toVar();
    const plane = TSL.modelWorldMatrix.mul(TSL.vec4(frame.placed(flatPlace), 1)).xyz.dot(turnedBy(face.normal, ...turnOf(packedTurn(frame))));
    return TSL.mat4(TSL.vec4(frame.placed(carvedPlace), frame.cos), TSL.vec4(frame.placedBefore(carvedPlace), frame.sin), TSL.vec4(s.add(ds), t.add(dt), turnU, turnV), TSL.vec4(plane, 0, 0, 0));
  })().toVar('reliefVertex');

  // The patch itself, how its grid is turned and where its plane lies, the same at every vertex of a lattice, and what
  // differs between them. (The pixels take all they need from these: what they name of the vertex itself, the whole of
  // its work would be done again for.)
  const same = TSL.varying(TSL.uvec4(patch, packedTurn({ cos: vertex.element(0).w, sin: vertex.element(1).w }), TSL.floatBitsToUint(vertex.element(3).x)), 'vReliefFace').setInterpolation('flat');
  const face = faceOf(same.xy);
  const [cos, sin] = turnOf(same.z);
  const [viewX, viewY, viewZ] = [0, 1, 2].map((k) => TSL.cameraViewMatrix.element(k));
  const on = TSL.varying(vertex.element(2), 'vReliefPlace');
  const [u, v] = face.across;
  const answers: Record<string, N> = {
    position: face.corner.add(u.mul(on.x)).add(v.mul(on.y)),
    normal: face.normal,
    [VOXEL_CRACK_ATTRIBUTE]: float(face.crack).div(255),
    // From a point of the face into its own cell.
    [VOXEL_OWNER_ATTRIBUTE]: TSL.vec4(face.normal.mul(-SURFACE_OWNER_STEPS_PER_CELL / 4), 1).mul(float(face.owned)).mul(OWNER_UNIT),
  };
  const looks = turnedBy(face.normal, cos, sin);
  const onFlat = TSL.positionWorld.add(looks.mul(TSL.uintBitsToFloat(same.w).sub(TSL.positionWorld.dot(looks))));

  const m = new THREE.MeshStandardNodeMaterial();
  m.contextNode = TSL.context({
    modelViewMatrix: cameraRelativeModelView,
    // (What the faces hang below is not turned itself.)
    modelNormalViewMatrix: TSL.mat4(viewX.mul(cos).sub(viewZ.mul(sin)), viewY, viewX.mul(sin).add(viewZ.mul(cos)), TSL.vec4(0, 0, 0, 1)),
    getAttribute: (name: string) => answers[name] ?? null,
    [DECAL_PLACE]: onFlat,
    [DECAL_FACING]: looks,
  });
  m.metalness = 0;
  m.name = 'voxel surface carved';
  m.userData = { ...surface.userData, [SUN_FIELD_SOFT_COVER_KEY]: true, [OWN_PREVIOUS_POSITION_KEY]: true };
  // The walls and floors of buildings lie on the construction grid: one read a map gives the pixels three would.
  surface.program(m, { materials: 2, projection: 'axis' }, values, u.mul(on.z).add(v.mul(on.w)));
  const shaded = m.normalNode as N;
  if (shaded !== null) {
    m.normalNode = Fn(() => {
      const n = shaded.toVar();
      return n.add(TSL.positionViewDirection.mul(TSL.max(float(LEAST_FACING).sub(n.dot(TSL.positionViewDirection)), 0))).normalize();
    })();
  }
  m.positionNode = Fn((builder: unknown) => {
    // A grid that moves takes its faces along, which its draw's own place does not tell.
    if (needsPreviousPlace(builder)) TSL.positionPrevious.assign(vertex.element(1).xyz);
    return vertex.element(0).xyz;
  })();
  m.receivedShadowPositionNode = onFlat;
  return m;
}
