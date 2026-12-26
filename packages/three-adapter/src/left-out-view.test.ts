/**
 * What a view is inside of leaves the picture and keeps its shadow: the
 * character's own meshes and those of what rides on it leave their batches,
 * then the view's layer, a mesh that arrives later goes too, and all of it is
 * back as it was once the view has left. Browser-free.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { BATCH_KEY, batchRefusal } from './batching';
import { LeftOutView } from './left-out-view';
import { HIDDEN_BY_ROOM, hideFromView, OFF_VIEW_LAYER } from './view-hidden';

const mesh = (): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
const inView = (o: THREE.Object3D): boolean => o.layers.isEnabled(0) && !o.layers.isEnabled(OFF_VIEW_LAYER);
const shadowOnly = (o: THREE.Object3D): boolean => !o.layers.isEnabled(0) && o.layers.isEnabled(OFF_VIEW_LAYER);

function setup() {
  const nodes = new Map<string, THREE.Object3D[]>();
  const add = (id: string, ...meshes: THREE.Object3D[]): THREE.Group => {
    const node = new THREE.Group();
    node.add(...meshes);
    nodes.set(id, [...(nodes.get(id) ?? []), node]);
    return node;
  };
  const regrouped: THREE.Object3D[] = [];
  const view = new LeftOutView({ nodes: (id) => nodes.get(id) ?? [], regroup: (o) => void regrouped.push(o) });
  /** One frame: before the batches are grouped, and after. */
  const frame = (ids?: readonly string[]): void => {
    view.beforeBatch(ids);
    view.hide();
  };
  return { add, frame, view, regrouped };
}

describe('LeftOutView', () => {
  it('leaves the character and what rides on it out of the view, their shadows still falling', () => {
    const s = setup();
    const body = mesh();
    const hat = mesh();
    const rifle = mesh();
    const other = mesh();
    s.add('hero', body);
    // An object below the character has a node of its own.
    s.add('hero', hat);
    s.add('rifle', rifle);
    s.add('other', other);
    s.frame(['hero', 'rifle']);
    for (const o of [body, hat, rifle]) expect(shadowOnly(o)).toBe(true);
    expect(inView(other)).toBe(true);
    expect(s.view.size).toBe(3);
    // A model's next level of detail comes in: out of the view from its first frame.
    const later = mesh();
    s.add('hero', later);
    s.frame(['hero', 'rifle']);
    expect(shadowOnly(later)).toBe(true);
    // The rifle is let go of; then the view leaves the character.
    s.frame(['hero']);
    expect(inView(rifle)).toBe(true);
    expect(shadowOnly(body)).toBe(true);
    s.frame(undefined);
    for (const o of [body, hat, later]) expect(inView(o)).toBe(true);
    expect(s.view.size).toBe(0);
  });

  it('takes their meshes out of the batches once, before they are grouped, and gives them back', () => {
    const s = setup();
    const body = mesh();
    body.userData[BATCH_KEY] = true;
    s.add('hero', body);
    expect(batchRefusal(body)).toBeNull();
    s.view.beforeBatch(['hero']);
    expect(batchRefusal(body)).toBe('isolated');
    expect(inView(body), 'hidden only once its batch has let it go').toBe(true);
    s.view.hide();
    s.frame(['hero']);
    s.frame(['hero']);
    expect(s.regrouped).toEqual([body]);
    s.frame([]);
    expect(batchRefusal(body)).toBeNull();
    expect(s.regrouped).toEqual([body, body]);
  });

  it('a mesh hidden for another reason stays hidden when the view leaves the character', () => {
    const s = setup();
    const body = mesh();
    s.add('hero', body);
    hideFromView(body, HIDDEN_BY_ROOM, true);
    s.frame(['hero']);
    s.frame(undefined);
    expect(shadowOnly(body)).toBe(true);
    s.view.dispose();
    hideFromView(body, HIDDEN_BY_ROOM, false);
    expect(inView(body)).toBe(true);
  });
});
