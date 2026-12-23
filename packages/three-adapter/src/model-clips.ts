/**
 * A model file's packed clips (project-model `readModelFile`) as three's
 * animation clips: the same names, interpolations and durations the model
 * loader makes, over slices of the file's one key array.
 *
 * A clip's tracks are made when something first reads them. A character
 * carries dozens of clips and plays two or three: making every track of a
 * file held the page for longer than a frame, for tracks nobody asked for.
 */
import { AnimationClip, InterpolateDiscrete, InterpolateLinear, QuaternionKeyframeTrack, VectorKeyframeTrack, type InterpolationModes, type KeyframeTrack, type Object3D } from 'three';
import { MODEL_CHANNEL_WORDS, type ModelFile, type ModelFileClip } from '@thirdlight/project-model/model-file';

/** The property a channel's path animates, by the path's number. */
const PROPERTIES = ['position', 'quaternion', 'scale'] as const;
const ROTATION = 1;
const STEP = 1;

/** How a clip's tracks are counted without making them (a reader of `tracks` makes them). */
export interface ClipFacts {
  readonly tracks: number;
  /** Key times over all its tracks, and of its longest one. */
  readonly keyTimes: number;
  readonly longest: number;
}

/** The file's clips; `nodes` are its nodes as the loader made them, by index. */
export function animationClipsOf(file: ModelFile, nodes: ReadonlyMap<number, Object3D>): { clips: AnimationClip[]; facts: ClipFacts[] } {
  const clips: AnimationClip[] = [];
  const facts: ClipFacts[] = [];
  for (const def of file.clips ?? []) {
    const clip = new AnimationClip(def.name, def.duration, []);
    if (def.extras !== undefined) Object.assign(clip.userData, def.extras);
    let made: KeyframeTrack[] | null = null;
    Object.defineProperty(clip, 'tracks', {
      configurable: true,
      enumerable: true,
      get: () => (made ??= tracksOf(def, file.keys, nodes)),
      set: (v: KeyframeTrack[]) => {
        made = v;
      },
    });
    clips.push(clip);
    let keyTimes = 0;
    let longest = 0;
    for (let i = 4; i < def.channels.length; i += MODEL_CHANNEL_WORDS) {
      keyTimes += def.channels[i]!;
      longest = Math.max(longest, def.channels[i]!);
    }
    facts.push({ tracks: def.channels.length / MODEL_CHANNEL_WORDS, keyTimes, longest });
  }
  return { clips, facts };
}

/** The nodes any clip moves. */
export function animatedNodes(file: ModelFile): Set<number> {
  const out = new Set<number>();
  for (const c of file.clips ?? []) for (let i = 0; i < c.channels.length; i += MODEL_CHANNEL_WORDS) out.add(c.channels[i]!);
  return out;
}

function tracksOf(def: ModelFileClip, keys: Float32Array<ArrayBuffer>, nodes: ReadonlyMap<number, Object3D>): KeyframeTrack[] {
  const out: KeyframeTrack[] = [];
  const c = def.channels;
  for (let i = 0; i < c.length; i += MODEL_CHANNEL_WORDS) {
    const node = nodes.get(c[i]!);
    if (node === undefined) continue;
    const path = c[i + 1]!;
    const Track = path === ROTATION ? QuaternionKeyframeTrack : VectorKeyframeTrack;
    const mode: InterpolationModes = c[i + 2] === STEP ? InterpolateDiscrete : InterpolateLinear;
    const times = keys.subarray(c[i + 3]!, c[i + 3]! + c[i + 4]!);
    const values = keys.subarray(c[i + 5]!, c[i + 5]! + c[i + 6]!);
    out.push(new Track(`${node.name !== '' ? node.name : node.uuid}.${PROPERTIES[path]}`, times as unknown as number[], values as unknown as number[], mode));
  }
  return out;
}
