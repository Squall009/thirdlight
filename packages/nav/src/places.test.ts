/**
 * Places to go to: somewhere out of sight, somewhere to look out from, and
 * somewhere at all.
 */
import { describe, expect, it } from 'vitest';

import type { FoundPlace, PlacesRequest } from './places';
import { at, box, clearOf, ground, Level } from './test-helpers';
import type { Point, Solid } from './solids';

const EYES = 1.65;
/** Somebody crouched is this tall. */
const LOW = 1.1;
const eye = (x: number, z: number, y = 0): Point => at(x, z, y + EYES);
const flat = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.z - b.z);

/** What is found in a level, and what is seen in it. */
function look(solids: readonly Solid[], request: Partial<PlacesRequest> & Pick<PlacesRequest, 'from'>): { stands: boolean; places: readonly FoundPlace[]; clear: (a: Point, b: Point) => boolean; looks: number } {
  const all = [ground(), ...solids];
  const sees = clearOf(all);
  let looks = 0;
  const clear = (a: Point, b: Point): boolean => {
    looks += 1;
    return sees(a, b);
  };
  const { stands, places } = new Level(all).places({ within: 15, count: 1, gap: 1.5, low: LOW, eyes: EYES, clear, ...request });
  return { stands, places, clear: sees, looks };
}

/** Whether anything of somebody `low` metres tall there is seen from a point. */
const shows = (clear: (a: Point, b: Point) => boolean, from: Point, p: Point, low = LOW): boolean =>
  [0.1, 0.4, 0.7, 0.95].some((h) => [-0.25, 0, 0.25].some((d) => clear(from, { x: p.x + d, y: p.y + low * h, z: p.z }) || clear(from, { x: p.x, y: p.y + low * h, z: p.z + d })));

describe('places to hide', () => {
  it('is behind a low wall, crouched, and one sees over it standing up', () => {
    const wall = box('wall', [-1.5, 0, 0], [1.5, 1.22, 0.3]);
    const threat = eye(0, 10);
    const { places, clear } = look([wall], { from: at(3, -4), hiddenFrom: [threat], sees: [threat] });
    expect(places).toHaveLength(1);
    const [p] = places;
    // Right behind it, on the side away from the eyes.
    expect(p!.at.z).toBeLessThan(0);
    expect(p!.at.z).toBeGreaterThan(-1);
    expect(shows(clear, threat, p!.at)).toBe(false);
    expect(p!.look).toEqual(p!.at);
    expect(clear({ ...p!.look!, y: EYES }, threat)).toBe(true);
    expect(p!.way).toBeGreaterThan(flat(at(3, -4), p!.at) - 0.01);
  });

  it('behind something tall one looks out from a step beside it', () => {
    const pillar = box('pillar', [-0.6, 0, 0], [0.6, 3, 0.6]);
    const threat = eye(0, 12);
    const { places, clear } = look([pillar], { from: at(0, -5), hiddenFrom: [threat], sees: [threat] });
    const [p] = places;
    expect(shows(clear, threat, p!.at, 1.8)).toBe(false);
    expect(flat(p!.at, p!.look!)).toBeGreaterThan(0.4);
    expect(flat(p!.at, p!.look!)).toBeLessThan(1);
    expect(clear({ ...p!.look!, y: EYES }, threat)).toBe(true);
  });

  it('hides from everybody who is named, and nowhere when that cannot be', () => {
    // A corner open to one side only.
    const corner = [box('north', [-2, 0, 0], [2, 2.5, 0.3]), box('east', [1.7, 0, -4], [2, 2.5, 0])];
    const eyes = [eye(0, 10), eye(12, -2)];
    const both = look(corner, { from: at(-4, -6), hiddenFrom: eyes });
    expect(both.places).toHaveLength(1);
    expect(eyes.some((e) => shows(both.clear, e, both.places[0]!.at))).toBe(false);
    expect(both.places[0]!.look).toBeNull();
    expect(look(corner, { from: at(-4, -6), hiddenFrom: [...eyes, eye(-10, -2), eye(0, -14)] }).places).toEqual([]);
    expect(look([], { from: at(0, 0), hiddenFrom: [eye(0, 10)] })).toMatchObject({ stands: true, places: [] });
  });

  it('a crate one could be seen under or beside is no place to hide', () => {
    const threat = eye(0, 10);
    const table = [box('top', [-1.5, 0.75, 0], [1.5, 1.2, 0.6])];
    expect(look(table, { from: at(0, -5), hiddenFrom: [threat] }).places).toEqual([]);
    expect(look([box('post', [-0.12, 0, 0], [0.12, 2, 0.2])], { from: at(0, -5), hiddenFrom: [threat] }).places).toEqual([]);
  });

  it('the nearest by the way one walks, not through a wall', () => {
    // Behind the long wall is a place two metres off, and seventeen to walk.
    const long = box('long', [-8, 0, 0], [8, 2.5, 0.3]);
    const near = box('near', [5, 0, -7], [7, 1.22, -6.7]);
    const threat = eye(0, -19);
    const from = at(0, -1.2);
    const found = look([long, near], { from, within: 25, count: 2, gap: 6, hiddenFrom: [threat] }).places;
    expect(found).toHaveLength(2);
    // Behind the low wall (seen from the threat) first, though the other side of the long wall is closer.
    expect(found[0]!.at.z).toBeGreaterThan(-6.7);
    expect(found[0]!.at.z).toBeLessThan(-5.5);
    expect(found[1]!.at.z).toBeGreaterThan(0.3);
    expect(found[1]!.way).toBeGreaterThan(8);
    // No further than it may be: only the low wall is.
    const close = look([long, near], { from, within: 7.8, count: 5, gap: 1, hiddenFrom: [threat] }).places;
    expect(close.length).toBeGreaterThan(0);
    expect(close.every((p) => p.at.z < 0)).toBe(true);
  });

  it('keeps out of the places of others, and on the side that is asked for', () => {
    const row = [-8, -4, 0, 4, 8].map((x) => box(`crate${x}`, [x - 0.8, 0, 0], [x + 0.8, 1.22, 0.8]));
    const threat = eye(0, 14);
    const ask = (more: Partial<PlacesRequest>): number[] => look(row, { from: at(0, -5), count: 3, hiddenFrom: [threat], sees: [threat], ...more }).places.map((p) => Math.round(p.at.x / 4) * 4);
    expect(ask({})[0]).toBe(0);
    expect(new Set(ask({}))).toEqual(new Set([0, -4, 4]));
    expect(ask({ apart: [{ x: 0, z: 0, radius: 2.5 }], count: 1 })[0]).not.toBe(0);
    // Seen from the threat, to the left (its −x side) and no more than 20 degrees off that.
    const [dx, dz] = [-8, -14.4].map((v) => v / Math.hypot(8, 14.4)) as [number, number];
    expect(ask({ side: { x: 0, z: 14, dx, dz, cos: Math.cos((8 * Math.PI) / 180) }, count: 1, gap: 0 })).toEqual([-8]);
  });

  it('several are apart from each other, and no more looks are taken than it needs', () => {
    const wall = box('wall', [-6, 0, 0], [6, 1.22, 0.3]);
    const { places, looks } = look([wall], { from: at(0, -4), count: 4, gap: 2, hiddenFrom: [eye(0, 10)], sees: [eye(0, 10)] });
    expect(places).toHaveLength(4);
    for (const a of places) for (const b of places) if (a !== b) expect(flat(a.at, b.at)).toBeGreaterThanOrEqual(2);
    expect(looks).toBeLessThan(120);
    expect(places.map((p) => p.way)).toEqual(places.map((p) => p.way).sort((a, b) => a - b));
  });
});

describe('places to look from, and places at all', () => {
  it('sees what is behind a wall from where it can be seen', () => {
    const wall = box('wall', [-5, 0, 0], [5, 2.5, 0.3]);
    const what = eye(0, 4);
    const { places, clear } = look([wall], { from: at(0, -3), sees: [what] });
    expect(clear(eye(0, -3), what)).toBe(false);
    expect(clear({ ...places[0]!.at, y: EYES }, what)).toBe(true);
    expect(places[0]!.look).toEqual(places[0]!.at);
  });

  it('by lot: other places each time, the same ones for the same number, all walked to', () => {
    // A room with one door, and a level around it.
    const room = [box('w', [-5, 0, -5], [-4.7, 2.5, 5]), box('e', [4.7, 0, -5], [5, 2.5, 5]), box('s', [-5, 0, -5], [5, 2.5, -4.7]), box('n1', [-5, 0, 4.7], [-0.6, 2.5, 5]), box('n2', [0.6, 0, 4.7], [5, 2.5, 5])];
    const go = (lot: number, within = 12): Point[] => look(room, { from: at(0, 0), within, count: 3, gap: 1, lot }).places.map((p) => p.at);
    expect(go(1)).toEqual(go(1));
    const all = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((lot) => go(lot));
    expect(new Set(all.map((p) => `${p.x} ${p.z}`)).size).toBeGreaterThan(15);
    // Near and far, inside and out.
    expect(all.some((p) => flat(p, at(0, 0)) > 7)).toBe(true);
    expect(all.some((p) => Math.abs(p.x) < 4.7 && Math.abs(p.z) < 4.7)).toBe(true);
    expect([1, 2, 3, 4].flatMap((lot) => go(lot, 4)).every((p) => Math.abs(p.x) < 4.7 && Math.abs(p.z) < 4.7)).toBe(true);
  });

  it('nobody who stands on no floor finds one, and a level is read a little a step', () => {
    expect(look([], { from: at(0, 0, 9) })).toMatchObject({ stands: false, places: [] });
    const level = new Level([ground()]);
    const found = level.places({ from: at(0, 0), within: 12, count: 2, gap: 2, lot: 3 }, 4000);
    expect(found.places).toHaveLength(2);
    expect(found.steps).toBeGreaterThan(20);
  });
});
