/**
 * Archived in 48.2 (block layers removed): cases moved out of surface-rooms.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { architectureStylesOf, buildRoomGraph, expandArchitecture, type ArchitectureComponent } from '@thirdlight/project-model';
import { RoomCulling } from './room-culling';
import { traceArchitectureOf } from './tracer-sources';
import { SurfaceChanges, savedLights, type CacheLight } from './surface-changes';
import { lightFrameCpu } from './surface-light-cpu';
import type { LightPassFrame } from './surface-light-frame';
import { SHADOW_TRACE } from './surface-light-pass';
import { SurfaceRelight } from './surface-relight';
import { NO_ROOM, SurfaceRooms, roomExitCpu, texelRoomCpu } from './surface-rooms';
import { packTraceScene } from './tracer-scene';
import { opaqueByBlockTypes, traceBlockLayerOf } from './tracer-sources';

describe('surface-rooms.test.ts: block layers (retired)', () => {
  it('generated rooms on a block layer: the door piece the drawn layer holds keeps the lamp in, though the layer came after the rooms', () => {
    // Room R (z 4–8) open to the outside by an arch, room C (z 0–4) behind R's door (x 1–2 on z = 4), on a 1 m soil layer.
    const box4 = (x0: number, z0: number, x1: number, z1: number): [number, number, number][] => [[x0, 1, z0], [x1, 1, z0], [x1, 1, z1], [x0, 1, z1]];
    const component = {
      elements: [],
      layer: 'ground',
      outlines: [
        { id: 'r', preset: 'starter-room', path: { points: box4(0, 4, 3, 8), closed: true }, openings: [{ id: 'arch', at: 8.5, width: 2.4, bottom: 0, top: 2.4 }, { id: 'door', at: 1.5, width: 1, bottom: 0, top: 2.1 }] },
        { id: 'c', preset: 'starter-room', path: { points: box4(0, 0, 3, 4), closed: true } },
      ],
    } as unknown as ArchitectureComponent;
    const expanded = expandArchitecture(component, [0, 0, 0], architectureStylesOf([]));
    const layer = { cellSize: [1, 1, 1] as [number, number, number], bounds: { min: [0, 0, 0] as [number, number, number], max: [7, 4, 9] as [number, number, number] } };
    const types = [{ blockId: 'soil', shape: 'full' }, { blockId: 'door', shape: 'full', placement: 'edge' }] as BlockType[];
    const cells = (shut: boolean): { entityId: string; chunks: ReturnType<BlockGrid['encodeChunk']>[] } => {
      const g = new BlockGrid(layer);
      for (let x = 0; x < 7; x += 1) for (let z = 0; z < 9; z += 1) g.set(x, 0, z, { block: 'soil' });
      if (shut) g.setEdge(1, 1, 4, 1, { block: 'door' });
      return { entityId: 'ground', chunks: g.chunkKeys().map((k) => g.encodeChunk(k)) };
    };
    const blocks = new BlockLayerView();
    blocks.setTypes(types);
    // Wired as the architecture adapter wires it: door pieces and the layer's placement from the drawn layer.
    const culling = new RoomCulling({ scene: new THREE.Scene(), edgeClosed: (l, x, y, z, a) => blocks.edgeClosed(l, x, y, z, a), layerPlacement: (l, out) => blocks.layerPlacement(l, out), regroup: () => undefined, roomLights: () => undefined, culling: false, changed: () => undefined });
    culling.setObject('rooms', [0, 0, 0], expanded.rooms, 'ground');
    // The doorway between R and C (the arch, on the outside, has no piece).
    const doors = (): { door: boolean; open: boolean }[] => {
      const r = culling.lighting()!;
      return r.graph.portals.flatMap((p, i) => (p.a >= 0 && p.b >= 0 ? [{ door: p.door !== null, open: r.open(i) }] : []));
    };
    // The rooms first, the layer not drawn yet: no door piece is known.
    expect(doors()).toEqual([{ door: false, open: true }]);
    blocks.setLayer('ground', layer, [0, 0, 0], cells(true) as never);
    const shutRooms = culling.lighting()!;
    expect(doors()).toEqual([{ door: true, open: false }]);
    const grid = new BlockGrid(layer);
    for (let x = 0; x < 7; x += 1) for (let z = 0; z < 9; z += 1) grid.set(x, 0, z, { block: 'soil' });
    const scene = packTraceScene({ blocks: [traceBlockLayerOf(grid, [0, 0, 0], opaqueByBlockTypes(types))], arch: traceArchitectureOf([{ component: expanded.component, origin: [0, 0, 0] }]) });
    const inC: CacheLight = { ...lamp, position: [1.5, 1.6, 2], range: 6, color: [30, 30, 30] };
    const shut = new SurfaceRooms(shutRooms);
    const c = shut.roomAt(inC.position);
    expect(shut.lightRooms(inC.position)).toEqual([c]);
    // R's ceiling over the doorway, which the lamp sees through it (the door piece stops no ray): lit without rooms, dark with them.
    const ceilingR: V3 = [1.5, 2.3, 5];
    const down: V3 = [0, -1, 0];
    expect(lit(ceilingR, down, null, scene, inC)).toBeGreaterThan(0.05);
    expect(lit(ceilingR, down, shut, scene, inC)).toBe(0);
    expect(lit([1.5, 1.2, 2], [0, 1, 0], shut, scene, inC)).toBeGreaterThan(0.05);
    // The door opened: the lamp is no longer held (R opens onto the outside) and lights R through it.
    blocks.setLayer('ground', layer, [0, 0, 0], cells(false) as never);
    const opened = culling.lighting()!;
    expect(opened.version).not.toBe(shutRooms.version);
    expect(doors()).toEqual([{ door: true, open: true }]);
    expect(lit(ceilingR, down, new SurfaceRooms(opened), scene, inC)).toBeCloseTo(lit(ceilingR, down, null, scene, inC), 6);
    blocks.dispose();
  });
});
