/**
 * `ctx.nav` over a made-up physics world: what it asks of that world and
 * when, how it goes about bodies that move, and that no step does much.
 */
import { describe, expect, it } from 'vitest';

import type { NavPathAnswer } from './nav-api';
import { NavSystem } from './nav-system';
import type { SolidBodies3D, StaticColliderSpec3D } from './ports';

const LEVEL = { x: 0, y: 0, z: 0, w: 1 };
const HZ = 60;
const box = (entityId: string, at: [number, number, number], half: [number, number, number], more: Partial<StaticColliderSpec3D> = {}): StaticColliderSpec3D => ({
  entityId, shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] }, position: { x: at[0], y: at[1], z: at[2] }, rotation: LEVEL, ...more,
});
const GROUND = box('ground', [0, -0.5, 0], [30, 0.5, 30]);
/** A wall along x = 0 with a gap of 1.2 m at z = 0. */
const WALL = [box('north', [0, 1, -15.3], [0.1, 1, 14.7]), box('south', [0, 1, 15.3], [0.1, 1, 14.7])];
const DOOR = box('door', [0, 1, 0], [0.1, 1, 0.6], { kinematic: true });

class World implements SolidBodies3D {
  readonly bodies = new Map<string, StaticColliderSpec3D>();
  read: string[] = [];
  listener: ((id: string) => void) | null = null;
  readonly nav: NavSystem;
  readonly answers = new Map<number, NavPathAnswer & { readonly step: number }>();
  steps = 0;

  constructor(bodies: readonly StaticColliderSpec3D[]) {
    for (const b of bodies) this.bodies.set(b.entityId, b);
    this.nav = new NavSystem({ solids: () => this, hz: HZ, slopeDeg: 45 });
  }
  ids(): Iterable<string> {
    return this.bodies.keys();
  }
  of(id: string): StaticColliderSpec3D | null {
    this.read.push(id);
    return this.bodies.get(id) ?? null;
  }
  at(id: string): StaticColliderSpec3D | null {
    return this.bodies.get(id) ?? null;
  }
  watch(changed: ((id: string) => void) | null): void {
    this.listener = changed;
  }

  put(b: StaticColliderSpec3D): void {
    this.bodies.set(b.entityId, b);
    this.listener?.(b.entityId);
  }
  take(id: string): void {
    this.bodies.delete(id);
    this.listener?.(id);
  }
  step(n = 1, each: () => void = () => undefined): void {
    for (let i = 0; i < n; i += 1) {
      each();
      this.nav.step();
      this.steps += 1;
      for (const a of this.nav.api.paths) this.answers.set(a.path, { ...a, step: this.steps });
    }
  }
  /** The way from the west to the east side: how it is there, and after how many steps. */
  way(each?: () => void): string {
    const id = this.nav.api.findPath([-5, 0, 0], [5, 0, 0]);
    for (let i = 0; i < 2000 && !this.answers.has(id); i += 1) this.step(1, each);
    return this.answers.get(id)!.status;
  }
}

describe('ctx.nav and the physics world', () => {
  it('asks nothing of it before the first question, and lets go of it at the end', () => {
    const w = new World([GROUND, ...WALL]);
    w.step(50);
    expect([w.read, w.listener]).toEqual([[], null]);
    expect(w.way()).toBe('found');
    expect(w.listener).not.toBeNull();
    expect(w.nav.api.paths).toHaveLength(1);
    expect(Object.isFrozen(w.nav.api.paths[0]!.points[0])).toBe(true);
    w.step();
    expect(w.nav.api.paths).toHaveLength(0);
    w.nav.dispose();
    expect(w.listener).toBeNull();
  });

  it('says of no place that nothing is there before the world has been taken in', () => {
    const w = new World([GROUND, ...WALL]);
    // Somebody asks about the floor there in the very first step, and goes on asking.
    const floors = w.nav.walker(0.3, 1.8)!.floors;
    const told: { readonly known: boolean; readonly floor: boolean }[] = [];
    w.step(200, () => {
      const floor = floors.floorNear(-5, 0, 1) >= 0;
      told.push({ known: floors.has(-1, 0), floor });
    });
    expect(told[0]).toEqual({ known: false, floor: false });
    expect(told.at(-1)).toEqual({ known: true, floor: true });
    expect(told.every((t) => t.known === t.floor)).toBe(true);
  });

  it('answers that there is nothing to walk on where there is no 3D physics', () => {
    const nav = new NavSystem({ solids: () => undefined, hz: HZ, slopeDeg: 45 });
    const id = nav.api.findPath([0, 0, 0], [1, 0, 0]);
    expect(nav.api.paths).toEqual([]);
    nav.step();
    expect(nav.api.paths).toEqual([{ path: id, status: 'unreachable', reason: 'no_physics', points: [], length: 0 }]);
    expect(nav.api.nearest([0, 0, 0])).toBeNull();
    expect(nav.api.straight([0, 0, 0], [1, 0, 0])).toBe(false);
    nav.step();
    expect(nav.api.paths).toEqual([]);
  });

  it('takes in a large scene over many steps, and finds no way before all of it is there', () => {
    // The door is the last of a thousand bodies.
    const crates = Array.from({ length: 1000 }, (_, i) => box(`crate-${i}`, [8 + Math.floor(i / 50), 0.5, (i % 50) - 25], [0.4, 0.5, 0.4]));
    const w = new World([GROUND, ...WALL, ...crates, { ...DOOR, kinematic: false }]);
    const id = w.nav.api.findPath([-5, 0, 0], [5, 0, 0]);
    const reads: number[] = [];
    while (!w.answers.has(id)) {
      w.step();
      reads.push(w.read.splice(0).length);
    }
    expect(w.answers.get(id)!.status).toBe('partial');
    expect(reads[0]).toBeLessThan(10);
    expect(Math.max(...reads)).toBeLessThan(200);
    expect(reads.length).toBeLessThan(4 * HZ);
  });

  it('counts a door once it has come to rest, and no longer once it leaves its place', () => {
    const w = new World([GROUND, ...WALL, DOOR]);
    expect(w.way()).toBe('partial');
    // It slides aside: open while it is still on its way.
    let z = 0;
    const slides = (): void => {
      z = Math.min(1.4, z + 0.02);
      if (z < 1.4) w.put({ ...DOOR, position: { x: 0, y: 1, z } });
    };
    w.step(30, slides);
    expect(w.way(slides)).toBe('found');
    w.step(100, slides);
    // Back: it still counts at the side a moment, and in the gap once it rests there.
    w.put(DOOR);
    expect(w.way()).toBe('found');
    w.step(2 * HZ);
    expect(w.way()).toBe('partial');
    w.take('door');
    w.step(HZ);
    expect(w.way()).toBe('found');
  });

  it('leaves one alone that trembles in its place, and reads one that never stays less and less often', () => {
    const w = new World([GROUND, ...WALL, DOOR]);
    expect(w.way()).toBe('partial');
    w.read = [];
    let n = 0;
    w.step(600, () => w.put({ ...DOOR, position: { x: 0, y: 1, z: Math.sin((n += 1)) * 0.05 } }));
    expect(w.read).toEqual([]);
    expect(w.way()).toBe('partial');
    // It is thrown about for a moment every second.
    w.step(20 * HZ, () => {
      n += 1;
      if (n % HZ < 5) w.put({ ...DOOR, position: { x: 0, y: 1, z: n % 7 } });
    });
    const early = w.read.filter((id) => id === 'door').length;
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(12);
  });

  it('counts what turns on the spot as what it sweeps, and as it lies once it rests', () => {
    // A bar beside the gap that reaches over it when it stands across.
    const bar = (turn: number): StaticColliderSpec3D => box('bar', [0, 0.8, 1.4], [0.05, 0.1, 2], { kinematic: true, rotation: { x: 0, y: Math.sin(turn / 2), z: 0, w: Math.cos(turn / 2) } });
    const w = new World([GROUND, ...WALL, bar(Math.PI / 2)]);
    expect(w.way()).toBe('found');
    let turn = Math.PI / 2;
    const turns = (): void => w.put(bar((turn += 0.05)));
    w.step(4 * HZ, turns);
    expect(w.way(turns)).toBe('partial');
    w.put(bar(Math.PI / 2));
    w.step(2 * HZ);
    expect(w.way()).toBe('found');
  });
});
