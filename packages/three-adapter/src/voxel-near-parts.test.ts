/**
 * Which of a world's near draws each picture shows: its own view's part, by the view's name, whatever order the
 * pictures come in and before anything was told of them.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { NearParts, type WorldPicture } from './voxel-near-parts';

const HERE = { view: 'main', at: [0, 0], reach: 100 } as const;
const THERE = { view: 'player-2', at: [500, 0], reach: 100 } as const;
const picture = (slot: number, name: string | null): WorldPicture => ({ slot, name, camera: new THREE.PerspectiveCamera() });

describe('which part of the near field a picture shows', () => {
  it('is everything until parts are told; then its own view\'s, the pictures told before the parts or after', () => {
    const parts = new NearParts();
    expect([parts.of(0), parts.leftOut(500, 0, 32)]).toEqual([0, 0]);
    expect(parts.seat([picture(0, 'main'), picture(2, 'player-2')])).toBe(true);
    expect([parts.of(0), parts.of(2), parts.leftOut(500, 0, 32)]).toEqual([0, 0, 0]);
    expect(parts.tell([THERE, HERE])).toBe(true);
    expect([parts.of(0), parts.of(2)]).toEqual([1, 0]);
    // Ground round the first is left out of the second's picture (its bit), and the other way; ground in neither, of both.
    expect([parts.leftOut(0, 0, 32), parts.leftOut(500, 0, 32), parts.leftOut(250, 0, 32)]).toEqual([0b100, 0b001, 0b101]);
    // A coarse node that reaches from one into the other is in both.
    expect(parts.leftOut(0, 0, 512)).toBe(0);
    expect(parts.tell([])).toBe(true);
    expect(parts.leftOut(500, 0, 32)).toBe(0);
  });

  it('is nothing for a view that has no part yet, and the first there is for a host that names no views', () => {
    const parts = new NearParts();
    parts.tell([HERE]);
    parts.seat([picture(0, 'main'), picture(1, 'player-2')]);
    expect([parts.of(0), parts.of(1), parts.leftOut(0, 0, 32), parts.complete]).toEqual([0, null, 0b10, false]);
    parts.tell([HERE, THERE]);
    expect([parts.of(1), parts.complete]).toEqual([1, true]);
    parts.seat([picture(0, null)]);
    expect([parts.of(0), parts.leftOut(0, 0, 32), parts.leftOut(500, 0, 32), parts.complete]).toEqual([0, 0, 1, true]);
    // Several pictures of a world whose parts were never told: the second's view has not looked yet.
    const fresh = new NearParts();
    expect(fresh.complete).toBe(true);
    fresh.seat([picture(0, 'main'), picture(1, 'player-2')]);
    expect(fresh.complete).toBe(false);
  });

  it('answers a number no picture has as the first picture, never leaves anything out of it, and counts it as empty', () => {
    const parts = new NearParts();
    parts.tell([HERE, THERE]);
    parts.seat([picture(0, 'player-2'), picture(3, 'main')]);
    expect([0, 1, 2, 3].map((slot) => parts.of(slot))).toEqual([1, 1, 1, 0]);
    expect(parts.empty).toBe(0b0110);
    expect(parts.leftOut(0, 0, 32)).toBe(0b0001);
  });

  it('says whether anybody shows anything else: not for the same pictures or parts told again', () => {
    const parts = new NearParts();
    const seats = [picture(0, 'main'), picture(1, 'player-2')];
    expect([parts.seat(seats), parts.seat([picture(0, 'main'), picture(1, 'player-2')]), parts.seat(seats.slice(0, 1))]).toEqual([true, false, true]);
    expect([parts.tell([HERE, THERE]), parts.tell([{ ...HERE }, { ...THERE }]), parts.tell([HERE, { ...THERE, at: [516, 0] }])]).toEqual([true, false, true]);
  });
});
