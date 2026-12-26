/**
 * Clips laid out for working out poses (model-pose.ts): each track with the node it moves, by the node's place in the
 * model's list, and with the row of key times it shares with other tracks.
 *
 * A clip is laid out once a model, when it first plays, and read by every copy of the model, each at a moment of its
 * own. three's mixer makes an interpolant and a binding for every track of every clip of the file, and that for every
 * character: a crowd is made of a million small objects then, and each frame walks through them.
 *
 * Straight tracks and held ones are read here; one with a curve of its own (a glTF cubic spline) is read by three's
 * interpolant of it. A clip moves nodes and the weights of meshes' morph targets: no loader here makes other tracks.
 */
import * as THREE from 'three';

/** The numbers of a node's pose: its position, rotation (x, y, z, w) and scale; where each of the three starts. */
export const NODE_FLOATS = 10;
export const PART_AT = [0, 3, 7] as const;
/** A node's three parts, as numbered in {@link PART_AT}. */
export const POSITION = 0;
export const ROTATION = 1;
export const PARTS = 3;
const PART_OF: Readonly<Record<string, number>> = { position: POSITION, quaternion: ROTATION, scale: 2 };

/** A row of key times, once a clip however many tracks go by it. `held`: a value stays until the next key. */
export interface KeyRow {
  readonly times: ArrayLike<number>;
  readonly held: boolean;
}

/** Tracks read between two keys; the lists go by track. */
export interface KeyTracks {
  /** The node it moves; where its numbers lie in a pose ({@link NODE_FLOATS} a node), and its weight ({@link PARTS} a node). */
  readonly nodes: Int32Array;
  readonly at: Int32Array;
  readonly slot: Int32Array;
  readonly row: Int32Array;
  readonly values: readonly ArrayLike<number>[];
}

/** A track three's own interpolant reads (at a time; the numbers are the interpolant's, until it is asked again). */
interface ReadTrack {
  readonly nodeIndex: number;
  readonly read: (time: number) => ArrayLike<number>;
}

export interface CurveTrack extends ReadTrack {
  readonly at: number;
  readonly slot: number;
  readonly turns: boolean;
}

/** The weights of a mesh's morph targets, `size` of them. */
export interface MorphTrack extends ReadTrack {
  readonly size: number;
}

export interface PoseClip {
  readonly duration: number;
  readonly rows: readonly KeyRow[];
  /** Positions and scales. */
  readonly lines: KeyTracks;
  readonly turns: KeyTracks;
  readonly curves: readonly CurveTrack[];
  readonly morphs: readonly MorphTrack[];
  /** The slots any of its tracks move. */
  readonly slots: readonly number[];
}

/** The row for `times`, made when no track before went by the same. */
function rowOf(rows: KeyRow[], times: ArrayLike<number>, held: boolean): number {
  const n = times.length;
  const same = (r: ArrayLike<number>): boolean => {
    if (r === times) return true;
    if (r.length !== n) return false;
    for (let i = 0; i < n; i += 1) if (r[i] !== times[i]) return false;
    return true;
  };
  const have = rows.findIndex((r) => r.held === held && same(r.times));
  if (have >= 0) return have;
  rows.push({ times, held });
  return rows.length - 1;
}

/** Tracks as they are found, before their lists are made. */
class TrackList {
  private readonly rows: [node: number, part: number, row: number][] = [];
  private readonly values: ArrayLike<number>[] = [];

  add(node: number, part: number, row: number, values: ArrayLike<number>): void {
    this.rows.push([node, part, row]);
    this.values.push(values);
  }

  done(): KeyTracks {
    const { rows, values } = this;
    return {
      nodes: Int32Array.from(rows, ([node]) => node),
      at: Int32Array.from(rows, ([node, part]) => node * NODE_FLOATS + PART_AT[part]!),
      slot: Int32Array.from(rows, ([node, part]) => node * PARTS + part),
      row: Int32Array.from(rows, ([, , row]) => row),
      values,
    };
  }
}

/** How a track is read when not between two keys here: three's interpolant of it. */
function readerOf(track: THREE.KeyframeTrack): { size: number; read: ReadTrack['read'] } {
  const interpolant = (track as unknown as { createInterpolant(result?: Float64Array): THREE.Interpolant }).createInterpolant(new Float64Array(track.getValueSize()));
  return { size: interpolant.valueSize, read: (time) => interpolant.evaluate(time) as ArrayLike<number> };
}

function layOut(clip: THREE.AnimationClip, layout: PoseLayout): PoseClip {
  const rows: KeyRow[] = [];
  const lines = new TrackList();
  const turns = new TrackList();
  const curves: CurveTrack[] = [];
  const morphs: MorphTrack[] = [];
  const slots = new Set<number>();
  for (const track of clip.tracks) {
    let path: THREE.ParseTrackNameResults;
    try {
      path = THREE.PropertyBinding.parseTrackName(track.name);
    } catch {
      // A name three cannot read moves nothing.
      continue;
    }
    if (path.objectName !== undefined || path.propertyIndex !== undefined) continue;
    const name = path.nodeName ?? '';
    if (path.propertyName === 'morphTargetInfluences') {
      // (The surfaces of one mesh have a track each, all of them alike.)
      const face = layout.faceOf(name);
      if (face >= 0 && !morphs.some((m) => m.nodeIndex === face)) morphs.push({ nodeIndex: face, ...readerOf(track) });
      continue;
    }
    // A bone the model does not have (a clip made for a fuller skeleton): the rest of the clip plays.
    const node = layout.nodeOf(name);
    const part = PART_OF[path.propertyName];
    if (node < 0 || part === undefined) continue;
    const slot = node * PARTS + part;
    slots.add(slot);
    // (Undefined for a glTF cubic spline: the loader's own.)
    const how = track.getInterpolation() as THREE.InterpolationModes | undefined;
    if (how === THREE.InterpolateLinear || how === THREE.InterpolateDiscrete) (part === ROTATION ? turns : lines).add(node, part, rowOf(rows, track.times, how === THREE.InterpolateDiscrete), track.values);
    else curves.push({ nodeIndex: node, at: node * NODE_FLOATS + PART_AT[part]!, slot, turns: part === ROTATION, read: readerOf(track).read });
  }
  return { duration: clip.duration, rows, lines: lines.done(), turns: turns.done(), curves, morphs, slots: [...slots] };
}

/**
 * What else a mesh called `name` may be called: `Head` is `Head_LOD0` in a file with levels of detail, and so the other
 * way round; the loader puts a number behind the name where a bone has it too, and behind those of a mesh's surfaces.
 */
function otherNamesOf(name: string): string[] {
  const [, stem = name, level, number = ''] = /^(.*?)(_LOD0)?(_\d+)?$/i.exec(name) ?? [];
  return level !== undefined ? [`${stem}${number}`, `${stem}_1`] : [`${name}_LOD0`, `${stem}_LOD0${number}`, `${stem}_LOD0`];
}

/** For each node with morph weights the first that goes by the same list of them (levels of detail and the surfaces of a mesh share one); -1 for the others. */
function facesOf(nodes: readonly THREE.Object3D[]): number[] {
  const first = new Map<readonly number[], number>();
  return nodes.map((o, i) => {
    const weights = (o as THREE.Mesh).morphTargetInfluences;
    if (weights === undefined) return -1;
    if (!first.has(weights)) first.set(weights, i);
    return first.get(weights)!;
  });
}

/** The names of a model's nodes, each after its parent, and the clips laid out for them. */
export class PoseLayout {
  private readonly index = new Map<string, number>();
  private readonly face = new Map<string, number>();
  private readonly clips = new WeakMap<THREE.AnimationClip, PoseClip>();

  /** `faces`: the node each goes by for its morph weights ({@link facesOf}). */
  constructor(
    readonly names: readonly string[],
    readonly faces: readonly number[],
  ) {
    // The first of a name, as three finds a track's node.
    names.forEach((name, i) => {
      if (name === '') return;
      if (!this.index.has(name)) this.index.set(name, i);
      if (faces[i]! >= 0 && !this.face.has(name)) this.face.set(name, faces[i]!);
    });
  }

  /** The node of a name (-1: none; no name at all is the model itself). */
  nodeOf(name: string): number {
    return name === '' || name === '.' ? 0 : (this.index.get(name) ?? -1);
  }

  /** The node whose morph weights a clip means by `name` (-1: none), also a clip of a file that calls it otherwise. */
  faceOf(name: string): number {
    const known = [name, ...otherNamesOf(name)].find((n) => this.face.has(n));
    return known === undefined ? -1 : this.face.get(known)!;
  }

  clip(clip: THREE.AnimationClip): PoseClip {
    let made = this.clips.get(clip);
    if (made === undefined) this.clips.set(clip, (made = layOut(clip, this)));
    return made;
  }
}

/** The layouts of a file's copies, by its list of clips (one for all, but for copies with nodes of their own). */
const layouts = new WeakMap<readonly THREE.AnimationClip[], PoseLayout[]>();

/** The layout for a model with these `nodes` that plays `file`'s clips: the one its other copies go by. */
export function poseLayoutOf(file: readonly THREE.AnimationClip[], nodes: readonly THREE.Object3D[]): PoseLayout {
  let made = layouts.get(file);
  if (made === undefined) layouts.set(file, (made = []));
  const faces = facesOf(nodes);
  let layout = made.find((l) => l.names.length === nodes.length && nodes.every((o, i) => o.name === l.names[i] && faces[i] === l.faces[i]));
  if (layout === undefined) made.push((layout = new PoseLayout(nodes.map((o) => o.name), faces)));
  return layout;
}
