/** Test support: a game of plain objects an online session keeps the same. */
import type { TransformState } from '../types';
import { SERVER, type CopyNews, type NewObject, type ObjectPart, type Replica, type ReplicaWorld, type SharedMap, type SharedPart } from './replica';

/** A game of plain objects: a transform each, a health number and a word; the whole game has a total and counters. */
export class TestWorld implements ReplicaWorld {
  readonly objects = new Map<string, { t: TransformState; health: number; word: string }>();
  readonly here = new Map<string, boolean>();
  readonly heard: [number, unknown, number][] = [];
  /** Objects that are not networked, by their number. */
  readonly own = new Map<number, string>();
  readonly counters = new Map<string, unknown>();
  /** How long ago each part an object was told came to be so (ms). */
  readonly late: [string, string, number][] = [];
  readonly under = new Map<string, string>();
  readonly ahead = new Map<string, string>();
  readonly foots = new Map<string, number>();
  readonly parentOf = new Map<string, string>();
  total = 0;
  room = true;
  replica!: Replica;

  private jsonPart(name: 'health' | 'word'): ObjectPart {
    return {
      name,
      has: (id) => this.objects.has(id),
      plain: () => true,
      mark: (id) => this.objects.get(id)![name],
      write: (id, w) => w.json(this.objects.get(id)![name]),
      read: (r) => r.json(),
      apply: (id, v, late) => {
        (this.objects.get(id) as Record<string, unknown>)[name] = v;
        this.late.push([id, name, late]);
      },
    };
  }

  readonly parts = [this.jsonPart('health'), this.jsonPart('word')];
  readonly shared: SharedPart[] = [{ name: 'total', mark: () => this.total, write: (w) => w.json(this.total), read: (r) => r.json(), apply: (v) => void (this.total = v as number) }];
  readonly maps: SharedMap[] = [
    {
      name: 'counters',
      values: () => this.counters,
      apply: (key, value) => {
        if (value === undefined) this.counters.delete(key);
        else this.counters.set(key, value);
      },
    },
  ];
  unshared = (ref: number): NewObject | null => {
    const id = this.own.get(ref);
    return id === undefined ? null : { id, ref, scene: 0, root: id };
  };
  transform = (id: string): TransformState | undefined => this.objects.get(id)?.t;
  authored = this.transform;
  free = (): boolean => true;
  standsOn = (id: string): string | null => this.under.get(id) ?? null;
  leansOn = (id: string): string | null => this.ahead.get(id) ?? null;
  foot = (id: string): number => this.foots.get(id) ?? 0;
  worldPose = (id: string, p: number[], q: number[]): boolean => {
    const o = this.objects.get(id);
    if (o === undefined) return false;
    for (let i = 0; i < 3; i += 1) p[i] = o.t.position[i]!;
    for (let i = 0; i < 4; i += 1) q[i] = o.t.rotation[i]!;
    return true;
  };

  /** Every prefab here is two objects, the second under the first. */
  copyObjects = (c: CopyNews): NewObject[] | null =>
    c.prefabId === 'missing' ? null : [0, 1].map((i) => ({ id: `spawn-${c.serial + i * 128}`, ref: (c.serial + i * 128) * 2 + 1, scene: -1, root: `spawn-${c.serial}` }));
  bring = (c: CopyNews): void => {
    if (this.room) this.make(c, SERVER);
  };
  take = (id: string): void => {
    const serial = Number(id.slice(6));
    const ids = [id, `spawn-${serial + 128}`];
    for (const x of ids) this.objects.delete(x);
    this.replica.remove(ids);
  };
  decided = (ids: readonly string[], here: boolean): void => {
    for (const id of ids) this.here.set(id, here);
  };
  happened = (kind: number, value: unknown, from: number): void => void this.heard.push([kind, value, from]);

  put(id: string, at: [number, number, number] = [0, 0, 0]): void {
    this.objects.set(id, { t: { position: [...at], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, health: 10, word: '' });
  }
  /** A copy's objects come in; `owner` when it is made here. */
  make(c: CopyNews, owner: number, bare = false): void {
    const list = this.copyObjects(c)!;
    list.forEach((o, i) => this.put(o.id, i === 0 ? [...c.position] as [number, number, number] : [0, 1, 0]));
    this.replica.add(list, owner, c, bare);
  }
  at(id: string): number[] {
    return [...this.objects.get(id)!.t.position];
  }
}
