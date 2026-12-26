/**
 * The pieces a project's objects show that their model's file does not hold:
 * one line a piece, whatever shows it (an object, its copies, its ground
 * cover, a spline, a prefab's object), and a model's file read once a version.
 */
import { glbBytes } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { missingPieceLines, type ModelPieceNames } from './missing-pieces';

const glb = (...names: string[]): Uint8Array => glbBytes(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: names.map((_, i) => i) }], nodes: names.map((name) => ({ name })) }));
const model = (assetId: string, currentVersion = 1) => ({ assetId, kind: 'model', currentVersion });
const shows = (id: string, piece: string | undefined, assetId = 'rocks') => ({ id, name: `Rock ${id}`, components: { model: { asset: { assetId }, ...(piece !== undefined ? { piece } : {}) } } });
const scene = (...entities: unknown[]) => ({ sceneId: 'main', entities });

describe('pieces a model no longer holds', () => {
  it('are named once a piece with what shows them, wherever it is shown', () => {
    const asset = { assetId: 'rocks', piece: 'gone' };
    const scenes = [
      scene(
        shows('1', 'a'), shows('2', undefined), shows('3', 'old'), shows('4', 'old'), shows('5', 'old'), shows('6', 'old'), shows('7', 'old'),
        { id: 'copies', components: { instances: { asset, buffer: 'x', count: 2 } } },
        { id: 'fence', components: { spline: { points: [], pieces: [{ asset, spacing: 1 }] } } },
        { id: 'ground', components: { model: { asset: { assetId: 'hill' }, scatter: [{ id: 'r', asset, density: 1 }] } } },
      ),
    ];
    const content = { assets: [model('rocks'), model('hill')], prefabs: [{ prefabId: 'p', displayName: 'Camp', entities: [{ localId: 'e-1', components: { model: { asset: { assetId: 'rocks' }, piece: 'gone' } } }] }] };
    const { lines } = missingPieceLines(content, scenes, () => glb('a_LOD0', 'a_LOD1', 'b', 'c', 'd'));
    expect(lines).toEqual([
      'model "rocks" has no piece "old", which 5 objects show ("Rock 3" in scene "main", "Rock 4" in scene "main", "Rock 5" in scene "main" and 2 more): nothing is drawn there; pick another piece (its file holds "a", "b", "c" and 1 more) or import a file that has it',
      'model "rocks" has no piece "gone", which 4 objects show ("copies" in scene "main", "fence" in scene "main", "ground" in scene "main" and 1 more): nothing is drawn there; pick another piece (its file holds "a", "b", "c" and 1 more) or import a file that has it',
    ]);
    // Shown by a prefab's object only: named by it.
    expect(missingPieceLines(content, [], () => glb('a')).lines).toEqual(['model "rocks" has no piece "gone", which one object shows ("e-1" in prefab "Camp"): nothing is drawn there; pick another piece (its file holds "a") or import a file that has it']);
  });

  it('reads a file only for a model one of whose pieces is shown, once a version, and says nothing of a file it cannot read', () => {
    const read: string[] = [];
    const files: Record<string, Uint8Array | null> = { 'rocks@1': glb('a'), 'rocks@2': glb('b') };
    const look = (version: number, known?: ModelPieceNames) => missingPieceLines({ assets: [model('rocks', version), model('hill')] }, [scene(shows('1', 'a'), shows('2', undefined, 'hill'))], (id, v) => (read.push(`${id}@${v}`), files[`${id}@${v}`] ?? null), known);
    const first = look(1);
    expect(first.lines).toEqual([]);
    expect(look(1, first.names).lines).toEqual([]);
    expect(read).toEqual(['rocks@1']);
    expect(look(2, first.names).lines).toHaveLength(1);
    expect(read).toEqual(['rocks@1', 'rocks@2']);
    expect(look(3, first.names)).toEqual({ lines: [], names: new Map() });
  });
});
