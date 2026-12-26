/**
 * The feet and the hands of a rig, found by its bones' names. Every tool names
 * them its own way (`mixamorig:LeftFoot`, `foot_L`, `Bip001 L Foot`,
 * `DEF-foot.L`), so a name is read as words: a foot or an ankle, a hand or a
 * wrist, with a side. A pair counts when each has two bones above it before
 * the body they share (a shin and a thigh, a forearm and an upper arm); helper
 * bones (toes, fingers, controls, targets) do not.
 *
 * A matching motion finds them with it, in the game and in the editor.
 */
import type { ModelRigNode } from './model-rig';

/** Words of bones that steer another one, or hang on it. */
const HELPERS = ['end', 'nub', 'tip', 'ik', 'ctrl', 'control', 'pole', 'target', 'roll', 'twist', 'socket', 'helper'];

/** What a pair of limbs ends in: the words that name it, and those of the bones near it that are not it. */
interface LimbEnd {
  readonly is: ReadonlySet<string>;
  readonly not: ReadonlySet<string>;
}
const FOOT: LimbEnd = { is: new Set(['foot', 'ankle']), not: new Set(['toe', 'toes', 'ball', 'heel', ...HELPERS]) };
const HAND: LimbEnd = { is: new Set(['hand', 'wrist']), not: new Set(['thumb', 'index', 'middle', 'ring', 'pinky', 'little', 'finger', 'fingers', 'palm', 'metacarpal', 'item', 'prop', 'weapon', 'grip', ...HELPERS]) };

/** `mixamorigLeftFoot` → mixamorig, left, foot; `footL` → foot, l. */
function wordsOf(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .replace(/(left|right)(?=[a-z])/g, '$1 ')
    .split(/[^a-z]+/)
    .filter((w) => w !== '');
}

type Bones = readonly Pick<ModelRigNode, 'name' | 'parent'>[];

/** The names of the left and the right one, or null when the names tell of none. */
function findPair(nodes: Bones, end: LimbEnd): [left: string, right: string] | null {
  const above = (i: number): number[] => {
    const out: number[] = [];
    for (let p = nodes[i]!.parent; p >= 0; p = nodes[p]!.parent) out.push(p);
    return out;
  };
  const ends = nodes.flatMap((n, index) => {
    const words = wordsOf(n.name);
    if (!words.some((w) => end.is.has(w)) || words.some((w) => end.not.has(w))) return [];
    const side = words.some((w) => w === 'left' || w === 'l') ? 'left' : words.some((w) => w === 'right' || w === 'r') ? 'right' : null;
    if (side === null) return [];
    return [{ index, side, rest: words.filter((w) => !['left', 'right', 'l', 'r'].includes(w)).join(' '), above: above(index) }];
  });
  for (const left of ends) {
    if (left.side !== 'left' || left.above.length < 3) continue;
    const right = ends.find((f) => f.side === 'right' && f.rest === left.rest && f.above.length === left.above.length);
    if (right === undefined) continue;
    // A limb is two bones or more before the body they share.
    const body = left.above.findIndex((i) => right.above.includes(i));
    if (body >= 2) return [nodes[left.index]!.name, nodes[right.index]!.name];
  }
  return null;
}

/** The names of the left and the right foot, or null when the names tell of none. */
export const findFeet = (nodes: Bones): [left: string, right: string] | null => findPair(nodes, FOOT);

/** The names of the left and the right hand, or null when the names tell of none. */
export const findHands = (nodes: Bones): [left: string, right: string] | null => findPair(nodes, HAND);
