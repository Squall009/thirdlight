/**
 * The scene's fog as an ability of the programs: which node the scene has while looks come and go, and when what a
 * look asks for is drawn. What the node draws is looked at in pictures.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { createSceneFog, type FogLook, type SceneFogOptions } from './height-fog';

const LINEAR: FogLook = { fog: { mode: 'linear', color: '#ffffff', near: 10, far: 80 } };
const EXP2: FogLook = { fog: { mode: 'exp2', color: '#808080', density: 0.02 } };
const LOW: FogLook = { heightFog: { density: 0.03, color: '#8090a0' } };
const GLOWING: FogLook = { heightFog: { density: 0.03, color: '#8090a0', inscatterColor: '#ffcc88' } };

/** A scene whose programs turn as `lighting-turns.ts` turns them: one that begins is over when the test says so. */
function stage(options: Omit<SceneFogOptions, 'turns'> = {}) {
  const scene = new THREE.Scene();
  const at = { shown: false, turning: false, frames: 0, overAt: -1, now: 0 };
  const turns = {
    get stamp() {
      return at.frames;
    },
    over: (stamp: number) => at.overAt > stamp || !at.shown,
    retire: (dispose: () => void) => dispose(),
  };
  const fog = createSceneFog(scene, { ...options, turns });
  return {
    scene,
    fog,
    at,
    /** One frame after `ms`; `turned`: its draws all have the programs of the scene as it is. */
    frame(ms = 100, turned = false): boolean {
      at.now += ms;
      const was = scene.fogNode;
      const coming = fog.frame(at.now);
      if (scene.fogNode !== was) at.turning = at.shown;
      at.shown = true;
      at.frames += 1;
      if (turned) at.turning = false;
      if (!at.turning) at.overAt = at.frames;
      return coming;
    },
    dome: () => scene.children.find((o) => o.name === 'tl-height-fog-dome') as THREE.Mesh | undefined,
  };
}

describe('the scene fog', () => {
  it('has no node without a fog, and draws the first look whole with the first picture', () => {
    const none = stage();
    none.fog.apply({});
    expect(none.frame()).toBe(false);
    expect([none.scene.fogNode ?? null, none.scene.fog, none.dome()]).toEqual([null, null, undefined]);
    const s = stage();
    s.fog.apply({ ...LINEAR, ...GLOWING });
    expect(s.frame()).toBe(false);
    expect(s.scene.fogNode).toBeTruthy();
    expect(s.fog.drawn).toEqual({ classic: 1, height: 1, glow: 1 });
    expect(s.dome()!.count).toBe(1);
  });

  it('keeps its node while a look leaves its fog, takes another kind of it, or has it again', () => {
    const s = stage();
    s.fog.apply({ ...LINEAR, ...LOW });
    s.frame();
    const node = s.scene.fogNode;
    for (const look of [{}, EXP2, LOW, { fog: { mode: 'none' as const, color: '#000000' } }, LINEAR, null, { ...EXP2, ...LOW }]) {
      s.fog.apply(look);
      expect(s.frame()).toBe(false);
      expect(s.scene.fogNode).toBe(node);
      expect(s.fog.drawn).toEqual({ classic: 'fog' in (look ?? {}) && (look as FogLook).fog!.mode !== 'none' ? 1 : 0, height: 'heightFog' in (look ?? {}) ? 1 : 0, glow: 0 });
      // Its program stays with it: a dome with nothing to draw costs no draw.
      expect(s.dome()!.count).toBe('heightFog' in (look ?? {}) ? 1 : 0);
    }
  });

  it('draws nothing of a fog its programs had not until all of them have it, and then lets it rise', () => {
    const s = stage();
    s.fog.apply(LINEAR);
    s.frame();
    const before = s.scene.fogNode;
    s.fog.apply({ ...LINEAR, ...GLOWING });
    expect(s.frame()).toBe(true);
    expect(s.scene.fogNode).not.toBe(before);
    expect(s.fog.drawn).toEqual({ classic: 1, height: 0, glow: 0 });
    // Its dome is there for its program to be built, and draws nothing.
    expect(s.dome()!.count).toBe(0);
    for (let i = 0; i < 20; i += 1) expect(s.frame()).toBe(true);
    s.frame(16, true);
    const rising: number[] = [];
    while (s.frame(62.5)) rising.push(s.fog.drawn.height);
    expect(rising).toHaveLength(7);
    expect(rising.every((v, i) => v > (rising[i - 1] ?? 0) && v < 1)).toBe(true);
    expect(s.fog.drawn).toEqual({ classic: 1, height: 1, glow: 1 });
    expect(s.dome()!.count).toBe(1);
    // It left and comes again: at once, as the look says.
    s.fog.apply(LINEAR);
    s.frame();
    s.fog.apply({ ...LINEAR, ...GLOWING });
    expect(s.frame()).toBe(false);
    expect(s.fog.drawn.height).toBe(1);
  });

  it('has the fog of the presets the game may blend to in its programs from the first picture', () => {
    const s = stage({ toCome: () => [GLOWING, EXP2] });
    s.fog.apply({});
    expect(s.frame()).toBe(false);
    const node = s.scene.fogNode;
    expect(node).toBeTruthy();
    expect(s.fog.drawn).toEqual({ classic: 0, height: 0, glow: 0 });
    expect(s.dome()!.count).toBe(0);
    s.fog.apply({ ...GLOWING, ...EXP2 });
    expect(s.frame()).toBe(false);
    expect(s.scene.fogNode).toBe(node);
    expect(s.fog.drawn).toEqual({ classic: 1, height: 1, glow: 1 });
  });

  it('has only what is needed once nothing is on the screen, and the same node for the same parts', () => {
    const s = stage();
    s.fog.apply(LINEAR);
    s.frame();
    const linear = s.scene.fogNode;
    s.fog.apply(LOW);
    s.frame(16, true);
    const both = s.scene.fogNode;
    expect(both).not.toBe(linear);
    s.at.shown = false;
    s.fog.apply(EXP2);
    s.frame();
    expect(s.scene.fogNode).toBe(linear);
    expect(s.dome()).toBeUndefined();
    s.at.shown = false;
    s.fog.apply({});
    s.frame();
    expect(s.scene.fogNode).toBeNull();
    s.at.shown = false;
    s.fog.apply({ ...EXP2, ...LOW });
    s.frame();
    expect(s.scene.fogNode).toBe(both);
  });

  it('leaves the scene as it was', () => {
    const s = stage();
    s.fog.apply({ ...LINEAR, ...GLOWING });
    s.frame();
    s.fog.dispose();
    expect([s.scene.fogNode, s.scene.fog, s.scene.children.length]).toEqual([null, null, 0]);
  });
});
