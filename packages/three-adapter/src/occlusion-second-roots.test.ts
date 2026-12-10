/**
 * The two-pass frame's second render handles only what it draws: on a real
 * frame and a renderer that counts its draws, the second render's walk skips
 * every top-level subtree with no second-pass draw and no light, draws
 * exactly the second pass's draws, and leaves everything visible again.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { occludeeCandidates, OccludeeRegistry } from './occludees';
import { AFTER_PYRAMID_KEY, TwoPassFrame } from './occlusion-passes';
import { wgslRenderer } from './test-wgsl';

const box = (transparent = false): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ transparent }));

/** What one render saw: the objects its walk reached, the draws handed to the render-object function, the draws drawn. */
interface Seen {
  walked: Set<THREE.Object3D>;
  handed: THREE.Object3D[];
  drawn: THREE.Object3D[];
}

function setup() {
  const renderer = wgslRenderer();
  const r = renderer as unknown as { renderObject: (o: THREE.Object3D) => void; getRenderObjectFunction(): ((...a: unknown[]) => void) | null };
  const renders: Seen[] = [];
  const onDraw: Array<(o: THREE.Object3D) => void> = [];
  r.renderObject = (o) => {
    renders[renders.length - 1]!.drawn.push(o);
    for (const f of onDraw) f(o);
  };
  // three's render as far as the frame sees it: a walk of what is visible, then the opaque list and the transparent one, each handed to the render-object function.
  let throwInSecond = false;
  const render = (scene: THREE.Object3D, camera: THREE.Camera): void => {
    const seen: Seen = { walked: new Set(), handed: [], drawn: [] };
    renders.push(seen);
    if (throwInSecond && renders.length % 2 === 0) throw new Error('a build failed');
    const opaque: THREE.Mesh[] = [];
    const transparent: THREE.Mesh[] = [];
    const walk = (o: THREE.Object3D): void => {
      if (!o.visible) return;
      seen.walked.add(o);
      const m = o as THREE.Mesh;
      if (m.isMesh === true) ((m.material as THREE.Material).transparent ? transparent : opaque).push(m);
      for (const c of o.children) walk(c);
    };
    walk(scene);
    const fn = r.getRenderObjectFunction()!;
    for (const m of [...opaque, ...transparent]) {
      seen.handed.push(m);
      fn(m, scene, camera, m.geometry, m.material, null, null, null, null);
    }
  };
  const registry = new OccludeeRegistry();
  const frame = new TwoPassFrame(renderer, registry);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const target = new THREE.RenderTarget(4, 4);
  // First-pass draws only: three lone occluders, a model whose parts have parts.
  const lone = [box(), box(), box()];
  const model = new THREE.Group();
  const body = box();
  const wheel = box();
  body.add(wheel);
  model.add(body, box());
  // Subtrees the second render must walk: one with glass among its parts, one holding a lamp, one with a draw both passes draw.
  const glassy = new THREE.Group();
  const glass = box(true);
  glassy.add(box(), glass);
  const lit = new THREE.Group();
  lit.add(box(), new THREE.PointLight());
  const both = new THREE.Group();
  const copies = box();
  both.add(copies);
  // Second-pass draws: a transparent one at the top, one drawn after the pyramid below its holder (as the far field's, no occludee).
  const veil = box(true);
  const after = box();
  after.userData[AFTER_PYRAMID_KEY] = true;
  const far = new THREE.Group();
  far.add(after);
  scene.add(...lone, model, glassy, lit, both, veil, far);
  (frame.instances as unknown as { bothPasses: (o: THREE.Object3D) => boolean }).bothPasses = (o) => o === copies;
  const draw = (): void => {
    registry.sync(occludeeCandidates(scene.children, []));
    frame.draw(render, scene, camera, target);
  };
  const objects = (): THREE.Object3D[] => {
    const all: THREE.Object3D[] = [];
    scene.traverse((o) => void all.push(o));
    return all;
  };
  return { frame, scene, draw, renders, onDraw, lone, model, glassy, glass, lit, both, copies, veil, after, objects, throwInSecond: () => void (throwInSecond = true) };
}

describe('the two-pass frame\'s second render', () => {
  it('walks only the subtrees that draw in it and draws exactly the second pass\'s draws (and both-pass copies)', () => {
    const s = setup();
    const firstOnly = 8; // three lone, the model's three, the glassy and lit groups' opaque parts
    const second = [s.glass, s.veil, s.after];
    s.draw();
    const [first, again] = s.renders;
    expect(first!.handed.length).toBe(firstOnly + second.length + 1);
    expect(first!.drawn.length).toBe(firstOnly + 1);
    expect(new Set(again!.drawn)).toEqual(new Set([...second, s.copies]));
    expect(again!.drawn.length).toBe(second.length + 1);
    // Not walked: the lone occluders and the whole model (its parts with parts too).
    for (const o of [...s.lone, s.model, ...s.model.children, s.model.children[0]!.children[0]!]) expect(again!.walked.has(o)).toBe(false);
    // Walked: a subtree with one second-pass child, one with a light, one with a draw both passes draw.
    for (const o of [s.glassy, s.lit, s.both, s.veil, s.after]) expect(again!.walked.has(o)).toBe(true);
    // Handed to the render-object function: only the walked subtrees' draws (6 of 12).
    expect(again!.handed.length).toBe(6);
    expect(s.objects().every((o) => o.visible)).toBe(true);
  });

  it('shows everything again at the second render\'s first draw and after a throw', () => {
    const s = setup();
    const atFirstDraw: boolean[] = [];
    s.onDraw.push(() => {
      if (s.renders.length === 2 && atFirstDraw.length === 0) atFirstDraw.push(s.objects().every((o) => o.visible));
    });
    s.draw();
    expect(atFirstDraw).toEqual([true]);
    s.throwInSecond();
    expect(() => s.draw()).toThrow('a build failed');
    expect(s.objects().every((o) => o.visible)).toBe(true);
  });

  it('builds its list again only when the registry or the scene\'s objects change; a draw changing pass is seen the same frame', () => {
    const s = setup();
    for (let i = 0; i < 5; i++) s.draw();
    expect(s.frame.roots.builds).toBe(1);
    // A part made transparent in place: the model's subtree is walked from that frame, with no new list.
    const part = s.model.children[1] as THREE.Mesh;
    (part.material as THREE.Material).transparent = true;
    s.draw();
    expect(s.renders.at(-1)!.walked.has(s.model)).toBe(true);
    expect(s.frame.roots.builds).toBe(1);
    (part.material as THREE.Material).transparent = false;
    // A lamp added deep in the model: built again, and the model walked (its light lights the second pass's draws).
    s.model.children[0]!.children[0]!.add(new THREE.PointLight());
    s.draw();
    expect(s.frame.roots.builds).toBe(2);
    expect(s.renders.at(-1)!.walked.has(s.model)).toBe(true);
    // A new lone occluder: built again (the registry changed and the scene did), then skipped.
    const more = box();
    s.scene.add(more);
    s.draw();
    expect(s.frame.roots.builds).toBe(3);
    expect(s.renders.at(-1)!.walked.has(more)).toBe(false);
    s.draw();
    expect(s.frame.roots.builds).toBe(3);
    s.frame.dispose();
  });
});
