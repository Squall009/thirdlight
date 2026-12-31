/**
 * The dispatches that pick stored copies (`copy-rows-select.ts`) as the copies' table (`copy-rows.ts`) runs them:
 * their programs, built beside the frames, the numbers they are run with, and the lists' counters, which nothing on
 * the page writes.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { grownCapacity } from '@thirdlight/shared';
import { StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';

import { dropPass, passesReady } from './compute-passes';
import { COPY_THIN_FADE_BAND } from './copy-rows-rule';
import { copySelectKernels, FRUSTUM_PLANES, SELECT_DISPATCH_ROW, SELECT_WORKGROUP, type SelectBuffers, type SelectKernels, type SelectTableLayout, type SelectView } from './copy-rows-select';
import { releaseStorage } from './dispose';
import type { N } from './effects-tsl';
import { pageSearch } from './renderer-factory';
import { MOST_VIEWS, type CullView } from './view-cull';
import { EyeNodes } from './view-eyes';

const TSL: N = TSLTyped;
/** The page flag for comparisons and measurements: `?copyFade=off` has copies thinned by distance leave between two frames. */
export const COPY_FADE_URL_PARAM = 'copyFade';

export function copyFadeFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(COPY_FADE_URL_PARAM) !== 'off';
}

/** Counters held at first. */
const FIRST_COUNTERS = 16;

/** A buffer of the copies' selection. */
export function selectBuffer(type: 'uint' | 'float', n: number, name: string): StorageBufferAttribute {
  const a = new StorageBufferAttribute(type === 'uint' ? new Uint32Array(n) : new Float32Array(n), 1);
  a.name = `tl-copy-rows-${name}`;
  return a;
}

/** What a run is of: how much there is to dispatch, where the selection data's parts start, and how far fades run down. */
export interface SelectRun {
  readonly chunks: number;
  readonly outputs: number;
  readonly rows: number;
  readonly headersAt: number;
  readonly outsAt: number;
  readonly fadeStep: number;
  /** The clock the copies' presence words were written by (seconds). */
  readonly seconds: number;
}

export class CopySelectPasses {
  /** The passes' uniform nodes (see `SelectView`), set every run. */
  private readonly uniforms = {
    eyes: new EyeNodes(),
    planes: TSL.uniformArray(Array.from({ length: FRUSTUM_PLANES * MOST_VIEWS }, () => new THREE.Vector4())),
    fadeStep: TSL.uniform(0, 'uint'),
    now: TSL.uniform(0),
    thinBand: TSL.uniform(copyFadeFromUrl(pageSearch()) ? COPY_THIN_FADE_BAND : 0),
    rowCount: TSL.uniform(0, 'uint'),
    chunkCount: TSL.uniform(0, 'uint'),
    headersAt: TSL.uniform(0, 'uint'),
    outsAt: TSL.uniform(0, 'uint'),
    outputCount: TSL.uniform(0, 'uint'),
  } satisfies SelectView;
  private kernels: SelectKernels | null = null;
  /** The counters a select runs up, and the lists' counts as the last one left them. */
  private tally = selectBuffer('uint', FIRST_COUNTERS, 'tally');
  counts = selectBuffer('uint', FIRST_COUNTERS, 'counts');

  constructor(
    private readonly renderer: WebGPURenderer,
    private readonly layout: SelectTableLayout,
  ) {}

  /** Room for `n` counters (true: they were made anew). */
  reserve(n: number): boolean {
    if (n <= this.tally.count) return false;
    releaseStorage(this.renderer, [this.tally, this.counts]);
    const size = grownCapacity(this.tally.count, n, FIRST_COUNTERS);
    this.tally = selectBuffer('uint', size, 'tally');
    this.counts = selectBuffer('uint', size, 'counts');
    return true;
  }

  /** The passes with what they read bound as it is now, and whether their programs are there; if not they are being built, beside the frames. */
  ready(reads: Omit<SelectBuffers, 'tally' | 'counts'>): boolean {
    const bound = { ...reads, tally: this.tally, counts: this.counts };
    this.kernels ??= copySelectKernels(bound, this.uniforms, this.layout);
    this.kernels.bind(bound);
    return passesReady(this.renderer, [this.kernels.select, this.kernels.outputs, this.kernels.rows]);
  }

  /** Pick for `view` (its eyes and their frustums), in one submit; only once {@link ready}. */
  run(view: CullView, o: SelectRun): void {
    const { uniforms: u, kernels: k } = this;
    if (k === null) return;
    u.eyes.set({ eyes: view.eyes, count: view.eyeCount });
    const planes = view.planes;
    const uPlanes = u.planes.array as THREE.Vector4[];
    for (let i = 0; i < FRUSTUM_PLANES * view.eyeCount; i += 1) uPlanes[i]!.set(planes[i * 4]!, planes[i * 4 + 1]!, planes[i * 4 + 2]!, planes[i * 4 + 3]!);
    u.fadeStep.value = o.fadeStep;
    u.now.value = o.seconds;
    u.rowCount.value = o.rows;
    u.chunkCount.value = o.chunks;
    u.headersAt.value = o.headersAt;
    u.outsAt.value = o.outsAt;
    u.outputCount.value = o.outputs;
    k.select.dispatchSize = [Math.min(o.chunks, SELECT_DISPATCH_ROW), Math.ceil(o.chunks / SELECT_DISPATCH_ROW), 1];
    k.outputs.dispatchSize = [Math.max(1, Math.ceil((o.outputs * 2) / SELECT_WORKGROUP)), 1, 1];
    k.rows.dispatchSize = [Math.max(1, Math.ceil(o.rows / SELECT_WORKGROUP)), 1, 1];
    void this.renderer.compute([k.select, k.outputs, k.rows]);
  }

  /** GPU bytes of the counters. */
  get bytes(): number {
    return (this.tally.count + this.counts.count) * 4;
  }

  dispose(): void {
    const k = this.kernels;
    for (const pass of k === null ? [] : [k.select, k.outputs, k.rows]) dropPass(pass);
    this.kernels = null;
    releaseStorage(this.renderer, [this.tally, this.counts]);
  }
}
