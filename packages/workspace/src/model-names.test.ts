/** The names of a model's file a project goes by, against a file that lacks some of them: what the update would cost, before it is made. */
import { glbBytes } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { lostNameLine, lostNames, modelNamesOf } from './model-names';

const glb = (json: object): Uint8Array => glbBytes(JSON.stringify(json), null);
/** A model of top-level nodes, clips and materials by name. */
const model = (pieces: string[], clips: string[] = [], materials: string[] = [], bones: string[] = []): Uint8Array =>
  glb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: pieces.map((_, i) => i) }],
    nodes: [...pieces.map((name) => ({ name, mesh: 0 })), ...bones.map((name) => ({ name }))],
    animations: clips.map((name) => ({ name, channels: [], samplers: [] })),
    materials: materials.map((name) => ({ name })),
  });
const names = (...args: Parameters<typeof model>) => modelNamesOf(model(...args))!;

const shows = (id: string, name: string, piece: string, more: object = {}) => ({ id, name, components: { model: { asset: { assetId: 'rocks', version: 1 }, piece }, ...more } });

describe('the names a new version of a model no longer has', () => {
  it('count only where the project goes by them, with what does', () => {
    const scenes = [
      {
        sceneId: 'main',
        entities: [shows('m-1', 'Boulder', 'rock_01'), shows('m-2', 'Boulder', 'rock_02'), shows('m-3', 'Boulder', 'rock_02'), { id: 'm-4', name: 'Field', components: { instances: { asset: { assetId: 'rocks', version: 1, piece: 'rock_02' } } } }],
      },
    ];
    const content = { assets: [], dressings: [{ dressingId: 'grass', name: 'Grass', species: [{ model: 'rocks', piece: 'rock_03', class: 'small' }] }], prefabs: [{ prefabId: 'camp', displayName: 'Camp', entities: [{ localId: 'a', components: { model: { asset: { assetId: 'rocks', version: 1 }, piece: 'rock_04' } } }] }] };
    const had = names(['rock_01', 'rock_02', 'rock_03', 'rock_04', 'rock_05']);
    const lost = lostNames(content, scenes, 'rocks', had, names(['rock_01']));
    expect(lost.map(lostNameLine)).toEqual([
      'the piece "rock_02", which "Boulder" in scene "main", "Field" in scene "main" and 1 more use',
      'the piece "rock_03", which dressing "Grass" uses',
      'the piece "rock_04", which "a" in prefab "Camp" uses',
    ]);
    // The same names in another model are not this one's, and a name both files lack was lost before.
    expect(lostNames(content, scenes, 'trees', had, names([]))).toEqual([]);
    expect(lostNames(content, scenes, 'rocks', names(['rock_01']), names(['rock_01']))).toEqual([]);
  });

  it('are clips, materials and nodes too', () => {
    const scenes = [
      {
        sceneId: 'main',
        entities: [
          { id: 'hero', name: 'Hero', components: { model: { asset: { assetId: 'hero', version: 1 } }, materials: { skin: 'pale', '*': 'any' }, animator: { controller: 'moves', lookAt: { head: { bone: 'Head', yaw: 60, pitch: 30 }, weight: 1 } } } },
          { id: 'sword', name: 'Sword', components: { socketAttach: { target: 'hero', node: 'Hand.R' } } },
        ],
      },
    ];
    const content = {
      assets: [{ assetId: 'hero', kind: 'model', materials: { cloth: 'red-cloth', eyes: 'hero-eyes', leaves: 'foliage-wind-40' } }],
      animators: [{ controllerId: 'moves', name: 'Moves', layers: [{ states: [{ motion: { kind: 'clip', clip: { assetId: 'hero', clip: 'Run', duration: 1 } } }, { motion: { kind: 'clip', clip: { assetId: 'other', clip: 'Idle', duration: 1 } } }] }] }],
    };
    const had = names(['Body'], ['Run', 'Idle'], ['skin', 'cloth', 'eyes', 'leaves'], ['Head', 'Hand.R']);
    expect(lostNames(content, scenes, 'hero', had, names(['Body'])).map(lostNameLine)).toEqual([
      'the clip "Run", which animator "Moves" uses',
      'the material "skin", which "Hero" in scene "main" uses',
      // The eyes' and the leaves' materials came with the file; the cloth's was chosen here.
      'the material "cloth", which material "red-cloth" uses',
      'the node "Head", which "Hero" in scene "main" uses',
      'the node "Hand.R", which "Sword" in scene "main" uses',
    ]);
  });

  it('are none of a file that is no GLB', () => {
    expect(modelNamesOf(new Uint8Array(20))).toBeNull();
  });
});
