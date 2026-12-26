/**
 * The feet of a rig, found by its bones' names. Every tool names them its
 * own way (`mixamorig:LeftFoot`, `foot_L`, `Bip001 L Foot`, `DEF-foot.L`), so
 * a name is read as words: a foot or an ankle, with a side. A pair counts
 * when each foot has a shin and a thigh above it and both legs hang from one
 * body; helper bones (toes, controls, targets) do not.
 *
 * A matching motion finds its feet with it, in the game and in the editor.
 */
import type { ModelRigNode } from './model-rig';

/** Words of bones that are near a foot or steer it and are not it. */
const NOT_A_FOOT: ReadonlySet<string> = new Set(['toe', 'toes', 'ball', 'heel', 'end', 'nub', 'tip', 'ik', 'ctrl', 'control', 'pole', 'target', 'roll', 'twist', 'socket', 'helper']);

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

/** The names of the left and the right foot, or null when the names tell of none. */
export function findFeet(nodes: readonly Pick<ModelRigNode, 'name' | 'parent'>[]): [left: string, right: string] | null {
  const above = (i: number): number[] => {
    const out: number[] = [];
    for (let p = nodes[i]!.parent; p >= 0; p = nodes[p]!.parent) out.push(p);
    return out;
  };
  const feet = nodes.flatMap((n, index) => {
    const words = wordsOf(n.name);
    if (!words.some((w) => w === 'foot' || w === 'ankle') || words.some((w) => NOT_A_FOOT.has(w))) return [];
    const side = words.some((w) => w === 'left' || w === 'l') ? 'left' : words.some((w) => w === 'right' || w === 'r') ? 'right' : null;
    if (side === null) return [];
    return [{ index, side, rest: words.filter((w) => !['left', 'right', 'l', 'r'].includes(w)).join(' '), above: above(index) }];
  });
  for (const left of feet) {
    if (left.side !== 'left' || left.above.length < 3) continue;
    const right = feet.find((f) => f.side === 'right' && f.rest === left.rest && f.above.length === left.above.length);
    if (right === undefined) continue;
    // Their legs are two bones or more before the body they share.
    const body = left.above.findIndex((i) => right.above.includes(i));
    if (body >= 2) return [nodes[left.index]!.name, nodes[right.index]!.name];
  }
  return null;
}
