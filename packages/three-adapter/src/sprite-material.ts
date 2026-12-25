/**
 * How a sprite is drawn: one quad, turned to the view and put round its pivot in the vertex stage by the sprite's row
 * (`sprite-rows.ts`), and its picture read from the page by whole texels.
 *
 * - **Turned in the vertex stage**, so a camera that goes round a crowd writes nothing for it. The same stage draws a
 *   batch, whose copies carry their matrix and their row's number (`attribute-instancing.ts`), and a sprite drawn by
 *   itself, which has the number on its mesh.
 * - **Sharp when large, calm when small.** No pixel outside a frame's rectangle is ever read, so frames need no empty
 *   pixels between them, and no mip level mixes them. Inside, the colour is the texel's own up to half a screen pixel
 *   from the border to the next one, where the two mix: an edge between texels is as wide as a pixel of the screen,
 *   whatever the size and however few are drawn (`shownPixel`). A picture made small is the mean of the texels each pixel covers, taken through the same mix, up to
 *   {@link TAPS} each way.
 * - **Cut out**, never blended: what is left of a pixel's texels is either enough (the sprite's cut-off) or nothing, so
 *   sprites and walls sort by depth. The colour is the mean of what is there, not of the colour that empty texels hold.
 * - **Lit and shadowed as on a card** turned to each light (`sprite-light.ts`): the same vertex stage draws that card in
 *   a shadow pass, and each pixel looks its shadow up on it.
 * - **It says that it changed.** Beside its motion (where the last frame drew it) a picture says how new it is, so the
 *   temporal upscale keeps nothing of the picture before it (`motion-vectors.ts`).
 *
 * Every page of every sheet whose textures are of one kind draws through one program ({@link GraphBank}).
 */
import * as TSLTyped from 'three/tsl';
import * as THREE from 'three/webgpu';

import { buildHasInstanceColumns, instanceColumn } from './attribute-instancing';
import { OWN_SHADOW_PLACE_KEY, type OwnShadowPlace } from './cluster-lights';
import type { N } from './effects-tsl';
import { carryGraphOnClone, drawThroughBank, GraphBank, textureShape } from './graph-share';
import { clipLast, clipMotion, clipNow, lastCameraRight, lastCameraUp, needsPreviousPlace, OWN_FRESHNESS_KEY, OWN_MOTION_KEY, OWN_PREVIOUS_POSITION_KEY, shownPixel } from './motion-vectors';
import { STEADY_SHAPE_KEY } from './shadow-casters';
import { placeForSun, placeOnCard, SpriteNodeMaterial, towardLight, turnedTo, type CardAxes } from './sprite-light';
import { markedOutput } from './sprite-mark';
import { FACING, SPRITE_ROW_KEY, type SpriteRows } from './sprite-rows';
import { declareVertexReach } from './vertex-reach';
import { maxScaleOf } from './view-cull';
import { SUN_FIELD_VERTEX_NORMAL_KEY } from './voxel-sun-field';

const TSL: N = TSLTyped;
const { Fn, Loop, abs, ceil, clamp, cross, float, floor, fwidth, int, ivec2, length, mat3, max, min, normalize, positionGeometry, property, round, select, varyingProperty, vec2, vec3, vec4 } = TSL;

/** The most taps a picture made small takes each way: past twice as many texels a pixel it is a blot, and they are spread over it. */
const TAPS = 8;
/** Frames after a change until the picture is as old as any other (the temporal upscale's own memory). */
export const FRESH_FRAMES = 40;
/** Half of an 8-bit step: a cut-off and a texel's alpha come from bytes, and the same byte is not below itself. */
const BYTE_SLACK = 0.5 / 255;

/** A page's textures as they are drawn; `palette`: the page's red names a colour of it. */
export interface PageTextures {
  readonly color: THREE.Texture;
  readonly normal?: THREE.Texture;
  readonly packed?: THREE.Texture;
  readonly emissive?: THREE.Texture;
  readonly palette?: THREE.Texture;
}
const SLOTS = ['color', 'normal', 'packed', 'emissive', 'palette'] as const;

/**
 * How new a picture is, `age` drawn frames after it changed: the share of the newest frame in the mean of those since
 * (1, 1/2, 1/3 …), and nothing once it is as old as the temporal upscale remembers.
 */
export const freshShare = (age: N): N => select(age.greaterThanEqual(0), select(age.lessThan(FRESH_FRAMES), float(1).div(age.add(1)), float(0)), float(0));

/** The taps a pixel takes across `wide` texels, one for every two. */
export const tapsAcross = (wide: N): N => clamp(ceil(wide.div(2)), 1, TAPS);

/** The share of the texel after a border, for a tap `wide` texels wide whose middle lies `past` texels past the border: the texel before it has the rest. */
export const shareAfter = (past: N, wide: N): N => clamp(past.div(wide), -0.5, 0.5).add(0.5);

/*
 * What the vertex stage hands on, packed: a stage takes fifteen values where it also asks which side of a surface it
 * sees, and half of them are the lights'.
 */
/** Where on the page; how far from the pivot, to the picture's right and up (metres). */
const vAt: N = varyingProperty('vec4', 'spriteAt');
const vFrame: N = varyingProperty('vec4', 'spriteFrame');
/** The tint, less what the flash takes; the cut-off. */
const vTint: N = varyingProperty('vec4', 'spriteTint');
/** The flash; its amount. */
const vFlash: N = varyingProperty('vec4', 'spriteFlash');
/** The pivot in view space; the light wrap. */
const vPivot: N = varyingProperty('vec4', 'spritePivot');
/** The way the picture runs for a light, in view space; how it stands and its palette row ({@link twoNumbers}). */
const vRuns: N = varyingProperty('vec4', 'spriteRuns');
/** What its last place on the screen has more than this one (clip x, y and w: nothing at all where it stands); how new the picture is. */
const vLast: N = varyingProperty('vec4', 'spriteLast');

/** How a sprite stands (one of four) and a whole number, as one; and each of them again. */
export const twoNumbers = (facing: N, whole: N): N => facing.add(whole.mul(4));
export const secondOf = (both: N): N => floor(both.add(0.5).div(4));
export const firstOf = (both: N): N => both.sub(secondOf(both).mul(4));

/** What the colour's read of the page leaves for the maps beside it. */
const pageNormal: N = property('vec3', 'spriteNormal');
const pagePacked: N = property('vec3', 'spritePacked');
const pageEmissive: N = property('vec3', 'spriteEmissive');

const ownRow: N = TSL.uniform(0).onObjectUpdate(({ object }: { object: THREE.Object3D }) => (object.userData[SPRITE_ROW_KEY] as number | undefined) ?? 0);

/** A view's right as it lies on the ground; a view rolled on its side has none, and takes the ground it looks over (`groundRight`). */
function onGround(right: N, up: N): N {
  const back = cross(right, up);
  return normalize(select(length(right.xz).greaterThan(1e-3), vec3(right.x, 0, right.z), vec3(back.z, 0, back.x.negate())));
}

/** How a sprite stands, from its row's number: turned with the view altogether, or not at all (else about its height). */
const isWhole = (facing: N): N => facing.greaterThan(FACING.camera - 0.5);
const isFixed = (facing: N): N => facing.greaterThan(FACING.fixed - 0.5);
const WORLD_UP: N = vec3(0, 1, 0);

/** The axes of a picture turned to a view, each of length 1. */
const turnedToView = (facing: N, viewRight: N, viewUp: N): CardAxes => ({
  right: select(isWhole(facing), viewRight, onGround(viewRight, viewUp)),
  up: select(isWhole(facing), viewUp, WORLD_UP),
});

/** The picture's axes in the world, a metre of it long: as it is `turned`, or the object's own X and Y axes. */
function pictureAxes(facing: N, turned: CardAxes, x: N, y: N): CardAxes {
  return {
    right: select(isFixed(facing), x, turned.right.mul(length(x))).toVar(),
    up: select(isFixed(facing), y, turned.up.mul(length(y))).toVar(),
  };
}

const isShadow = (builder: unknown): boolean => (builder as { material?: { isShadowPassMaterial?: boolean } }).material?.isShadowPassMaterial === true;

function vertexStage(rows: SpriteRows): N {
  return Fn((builder: Parameters<typeof buildHasInstanceColumns>[0]) => {
    const batch = buildHasInstanceColumns(builder);
    const column = (i: number): N => (batch ? (instanceColumn(i) as N) : TSL.modelWorldMatrix.element(i));
    const [x, y, place] = [0, 1, 3].map((i) => column(i).xyz.toVar()) as [N, N, N];
    const row = rows.nodes(batch ? column(1).w : ownRow);
    const corner = positionGeometry.xy;
    const at = row.at.xy.add(corner.mul(row.at.zw)).toVar();
    const shadow = isShadow(builder);
    const camera = TSL.cameraWorldMatrix;
    const turned = shadow ? turnedTo(towardLight(TSL.cameraProjectionMatrix, camera, TSL.cameraPosition, place), WORLD_UP, row.runs, isWhole(row.facing)) : turnedToView(row.facing, camera.element(0).xyz, camera.element(1).xyz);
    const { right, up } = pictureAxes(row.facing, turned, x, y);
    const world = place.add(right.mul(at.x)).add(up.mul(at.y)).toVar();

    vAt.assign(vec4(row.on.xy.add(vec2(corner.x, float(1).sub(corner.y)).mul(row.on.zw)), at.x.mul(length(x)), at.y.mul(length(y))));
    vFrame.assign(vec4(min(row.on.x, row.on.x.add(row.on.z)), row.on.y, abs(row.on.z), row.on.w));
    vRuns.assign(vec4(TSL.cameraViewMatrix.mul(vec4(row.runs, 0)).xyz, twoNumbers(row.facing, row.paletteRow)));
    const kept = float(1).sub(row.shares.x);
    vTint.assign(vec4(row.tint.mul(kept), row.shares.y));
    if (!shadow) {
      vFlash.assign(vec4(row.flash.mul(row.shares.x), row.shares.x));
      vPivot.assign(vec4(TSL.cameraViewMatrix.mul(vec4(place, 1)).xyz, row.shares.z));
      const out = normalize(cross(right, up));
      // Three turns a mesh's normal by its matrix, which a sprite stands apart from: turned back here.
      TSL.normalLocal.assign(batch ? out : TSL.transpose(mat3(TSL.modelWorldMatrix)).mul(out));
    }
    if (needsPreviousPlace(builder)) {
      const last = pictureAxes(row.facing, turnedToView(row.facing, lastCameraRight, lastCameraUp), select(row.moved, row.lastX, x), select(row.moved, row.lastY, y));
      const was = clipLast(select(row.moved, row.lastPlace, place).add(last.right.mul(at.x)).add(last.up.mul(at.y)));
      vLast.assign(vec4(was.sub(clipNow(world)).xyw, freshShare(row.pictureAge)));
    }
    return batch ? world : TSL.modelWorldMatrixInverse.mul(vec4(world, 1)).xyz;
  })();
}

/** The page's nodes in a bank, by slot. */
type PageNodes = Partial<Record<(typeof SLOTS)[number], N>> & { readonly color: N };

/** The colour at a texel of the page (rgb, alpha). */
function texelColour(page: PageNodes, texel: N): N {
  const c = page.color.load(texel).toVar();
  if (page.palette === undefined) return c;
  const own = page.palette.load(ivec2(round(c.r.mul(255)), secondOf(vRuns.w))).toVar();
  return vec4(own.rgb, own.a.mul(c.a));
}

/** Nothing under the cut-off, and nothing where nothing is drawn at all. */
const isKept = (alpha: N): N => alpha.add(BYTE_SLACK).greaterThanEqual(max(vTint.a, 1 / 255));

function pictureStage(page: PageNodes): N {
  return Fn((builder: unknown) => {
    const size = vec2(TSL.textureSize(page.color, int(0))).toVar();
    // The frame in whole texels of the image as it is, whatever size it was cut at.
    const first = min(round(vFrame.xy.mul(size)), size.sub(1)).toVar();
    const last = max(round(vFrame.xy.add(vFrame.zw).mul(size)).sub(first), vec2(1)).sub(1).toVar();
    const at = vAt.xy.mul(size).sub(first).toVar();
    if (isShadow(builder)) return vec4(0, 0, 0, select(isKept(texelColour(page, ivec2(first.add(clamp(floor(at), vec2(0), last)))).a), 1, 0));

    const wide = max(fwidth(at).mul(shownPixel), vec2(1e-4)).toVar();
    const taps = tapsAcross(wide).toVar();
    const step = wide.div(taps).toVar();
    const start = at.sub(wide.mul(0.5)).toVar();
    const sum = vec4(0).toVar();
    const maps = ([[page.normal, pageNormal], [page.packed, pagePacked], [page.emissive, pageEmissive]] as const).filter(([map]) => map !== undefined);
    for (const [, into] of maps) into.assign(vec3(0));
    Loop({ start: int(0), end: int(taps.y), type: 'int', condition: '<', name: 'tapY' }, ({ tapY }: { tapY: N }) => {
      Loop({ start: int(0), end: int(taps.x), type: 'int', condition: '<', name: 'tapX' }, ({ tapX }: { tapX: N }) => {
        const tap = start.add(vec2(tapX, tapY).add(0.5).mul(step)).toVar();
        const border = floor(tap.add(0.5)).toVar();
        const after = shareAfter(tap.sub(border), step).toVar();
        for (const dy of [0, 1]) {
          for (const dx of [0, 1]) {
            const share = (dx === 1 ? after.x : float(1).sub(after.x)).mul(dy === 1 ? after.y : float(1).sub(after.y));
            const texel = ivec2(first.add(clamp(border.add(vec2(dx - 1, dy - 1)), vec2(0), last))).toVar();
            const c = texelColour(page, texel).toVar();
            const w = c.a.mul(share).toVar();
            sum.addAssign(vec4(c.rgb.mul(w), w));
            for (const [map, into] of maps) into.addAssign(map.load(texel).rgb.mul(w));
          }
        }
      });
    });
    const inverse = float(1).div(max(sum.a, 1e-5)).toVar();
    for (const [, into] of maps) into.mulAssign(inverse);
    return vec4(sum.rgb.mul(inverse).mul(vTint.rgb), select(isKept(sum.a.div(taps.x.mul(taps.y))), 1, 0));
  })();
}

/**
 * A page's normal in the view. Its right and down are the ways the page runs over the surface, so a mirrored picture
 * bends the light the other way by itself.
 */
function normalStage(): N {
  return Fn(() => {
    const out = TSL.normalView.toVar();
    const [px, py] = [TSL.positionView.dFdx().toVar(), TSL.positionView.dFdy().toVar()];
    const [ax, ay] = [vAt.xy.dFdx().toVar(), vAt.xy.dFdy().toVar()];
    const [across, along] = [cross(py, out).toVar(), cross(out, px).toVar()];
    const right = across.mul(ax.x).add(along.mul(ay.x));
    const down = across.mul(ax.y).add(along.mul(ay.y));
    const n = pageNormal.mul(2).sub(1).toVar();
    return normalize(normalize(right).mul(n.x).sub(normalize(down).mul(n.y)).add(out.mul(n.z)));
  })();
}

/** Where this pixel is looked up in a light's shadow, in view space (`placeOnCard`). */
function onCard(toLight: (from: N) => N, texel: N): N {
  const facing = firstOf(vRuns.w).toVar();
  const point = { pivot: vPivot.xyz, runs: vRuns.xyz, across: vAt.z, along: vAt.w, whole: isWhole(facing), fixed: isFixed(facing), place: TSL.positionView, face: TSL.normalViewGeometry };
  return placeOnCard(point, TSL.cameraViewMatrix.element(1).xyz, toLight, texel);
}
const underLamp: OwnShadowPlace = (lamp, texel) => onCard((from) => lamp.sub(from), texel);
/** The way a picture is taken off the ground it stands on (the vertex stage): straight up, whichever way it is turned. */
const offTheGround: N = select(isFixed(firstOf(vRuns.w)), TSL.normalWorldGeometry, WORLD_UP);

/** How far the pixel moved over the screen: by nothing, to the last bit, where the vertex stage found no difference. */
function motionStage(): N {
  return Fn(() => {
    const now = clipNow(TSL.positionWorld).toVar();
    return clipMotion(now, now.add(vec4(vLast.xy, 0, vLast.z)).toVar());
  })();
}

interface Shared {
  readonly bank: GraphBank;
  readonly apply: (m: SpriteNodeMaterial) => void;
}

/** The programs of sprites: one for each set of maps a page can have. */
export class SpriteMaterials {
  private readonly shared = new Map<string, Shared>();
  /** Every material made here. */
  readonly made = new WeakSet<THREE.Material>();
  private readonly position: N;
  private readonly motion: N = motionStage();
  private readonly underSun: N = placeForSun(onCard);
  private readonly wrap: N = vPivot.w;
  private readonly fresh: N = vLast.w;

  constructor(rows: SpriteRows) {
    this.position = vertexStage(rows);
  }

  /** Programs' worth of nodes made (diagnostics, tests). */
  get size(): number {
    return this.shared.size;
  }

  /** A material that draws `page`; `reach`: how far a picture of its sheet comes from the pivot, metres. */
  make(page: PageTextures, reach: number): THREE.MeshStandardNodeMaterial {
    const textures = SLOTS.flatMap((s) => (page[s] === undefined ? [] : [page[s]]));
    const key = SLOTS.map((s) => (page[s] === undefined ? '' : `${s}:${textureShape(page[s])}`)).join('|');
    let shared = this.shared.get(key);
    if (shared === undefined) this.shared.set(key, (shared = this.nodes(page, textures)));
    const m = new SpriteNodeMaterial();
    m.name = 'sprite';
    m.roughness = 1;
    m.metalness = 0;
    m.side = THREE.DoubleSide;
    // The colour's alpha is 1 or 0 by the sprite's own cut-off.
    m.alphaTest = 0.5;
    shared.apply(m);
    drawThroughBank(m, shared.bank, textures);
    carryGraphOnClone(m);
    this.made.add(m);
    declareVertexReach(m, (mesh, copyScale = 1) => reach * copyScale * (mesh === undefined ? 1 : maxScaleOf(mesh.matrixWorld.elements)));
    return m;
  }

  private nodes(page: PageTextures, textures: readonly THREE.Texture[]): Shared {
    const bank = new GraphBank();
    for (const t of textures) bank.node(t);
    const slots = Object.fromEntries(SLOTS.flatMap((s) => (page[s] === undefined ? [] : [[s, bank.node(page[s])]]))) as PageNodes;
    const colour = pictureStage(slots);
    const normal = page.normal === undefined ? null : normalStage();
    const glow = page.emissive === undefined ? vFlash.rgb : pageEmissive.mul(float(1).sub(vFlash.a)).add(vFlash.rgb);
    return {
      bank,
      apply: (m) => {
        m.positionNode = this.position;
        m.receivedShadowPositionNode = this.underSun;
        m.colorNode = colour;
        m.emissiveNode = glow;
        m.outputNode = markedOutput;
        m.wrapNode = this.wrap;
        if (normal !== null) m.normalNode = normal;
        if (page.packed !== undefined) {
          m.aoNode = pagePacked.r;
          m.roughnessNode = pagePacked.g;
          m.metalnessNode = pagePacked.b;
        }
        m.userData[OWN_SHADOW_PLACE_KEY] = underLamp;
        m.userData[SUN_FIELD_VERTEX_NORMAL_KEY] = offTheGround;
        // What moves its corners is its row, whose owner says when that changes its shadow.
        m.userData[STEADY_SHAPE_KEY] = true;
        m.userData[OWN_PREVIOUS_POSITION_KEY] = true;
        m.userData[OWN_MOTION_KEY] = this.motion;
        m.userData[OWN_FRESHNESS_KEY] = this.fresh;
      },
    };
  }
}
