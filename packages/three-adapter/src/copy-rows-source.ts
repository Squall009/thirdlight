import type * as THREE from 'three';

import type { CopyRowsMesh, CopyRowsShare, CopyRowsSource } from './copy-rows';

/** What a set's rows are asked for anew each time (each as {@link CopyRowsSource} has it). */
export interface RowsNow {
  readonly copiesVersion: () => number;
  readonly world: () => THREE.Matrix4;
  readonly changes: () => number;
  readonly share?: () => CopyRowsShare | null;
  readonly density?: () => CopyRowsSource['density'];
  readonly end?: () => CopyRowsSource['end'];
  readonly used?: () => number;
}

/** What stays as it is, and what the table calls. */
export type RowsKept = Omit<CopyRowsSource, keyof RowsNow>;

const NONE = (): null => null;

/**
 * A set as the culled-instance table reads it (copy-rows.ts). There are hundreds, each asked in every frame, so they are
 * of one class: an object written out with getters of its own shares its shape with no other, and every read of one
 * would be looked up by name.
 */
export class LiveRowsSource implements CopyRowsSource {
  readonly name: string | undefined;
  readonly count: number;
  readonly groups: CopyRowsSource['groups'];
  readonly meshes: readonly CopyRowsMesh[];
  readonly cover: CopyRowsSource['cover'];
  readonly modelReach: number;
  readonly modelCentre: CopyRowsSource['modelCentre'];
  readonly nearReach: number | null;
  readonly told: CopyRowsSource['told'];
  readonly tuning: CopyRowsSource['tuning'];
  readonly writeCopies: CopyRowsSource['writeCopies'];
  readonly blockLevels: CopyRowsSource['blockLevels'];
  readonly vertexReach: CopyRowsSource['vertexReach'];
  readonly shown: CopyRowsSource['shown'];
  readonly drawn: CopyRowsSource['drawn'];
  readonly castsStatic: CopyRowsSource['castsStatic'];
  readonly released: CopyRowsSource['released'];
  private readonly versionNow: () => number;
  private readonly worldNow: () => THREE.Matrix4;
  private readonly changesNow: () => number;
  private readonly shareNow: () => CopyRowsShare | null;
  private readonly densityNow: () => CopyRowsSource['density'];
  private readonly endNow: () => CopyRowsSource['end'];
  private readonly usedNow: (() => number) | null;

  constructor(kept: RowsKept, now: RowsNow) {
    this.name = kept.name;
    this.count = kept.count;
    this.groups = kept.groups;
    this.meshes = kept.meshes;
    this.cover = kept.cover;
    this.modelReach = kept.modelReach;
    this.modelCentre = kept.modelCentre;
    this.nearReach = kept.nearReach;
    this.told = kept.told;
    this.tuning = kept.tuning;
    this.writeCopies = kept.writeCopies;
    this.blockLevels = kept.blockLevels;
    this.vertexReach = kept.vertexReach;
    this.shown = kept.shown;
    this.drawn = kept.drawn;
    this.castsStatic = kept.castsStatic;
    this.released = kept.released;
    this.versionNow = now.copiesVersion;
    this.worldNow = now.world;
    this.changesNow = now.changes;
    this.shareNow = now.share ?? NONE;
    this.densityNow = now.density ?? NONE;
    this.endNow = now.end ?? NONE;
    this.usedNow = now.used ?? null;
  }

  get copiesVersion(): number {
    return this.versionNow();
  }

  get world(): THREE.Matrix4 {
    return this.worldNow();
  }

  get changes(): number {
    return this.changesNow();
  }

  get share(): CopyRowsShare | null {
    return this.shareNow();
  }

  get density(): CopyRowsSource['density'] {
    return this.densityNow();
  }

  get end(): CopyRowsSource['end'] {
    return this.endNow();
  }

  get used(): number | undefined {
    return this.usedNow?.();
  }
}
