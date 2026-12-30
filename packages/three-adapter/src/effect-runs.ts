/**
 * The pictures of effects (flames, smoke, sparks) drawn together, over all the plays of a scene.
 *
 * Each play draws each of its systems by itself, with a program for each way of blending and shading: a fight with
 * fires in it is well over a hundred draws of a few particles each. What is see-through has to be drawn from far to
 * near, so draws can only be put together that follow one another, and a fire's flames, embers and smoke lie over each
 * other: draws of one program hardly ever follow one another. So here one program draws them all
 * (`effect-run-nodes.ts`), each particle its own system's way. Which of them may be one draw, and in which order, is
 * found out with everything else that is see-through (`transparent-runs.ts`); this is what they are drawn by.
 *
 * What a system's draw has of its own is a **row** of one table, and a **list** names, for every block of particles
 * drawn, the row it is of and which of the system's blocks it is. Both are written for each picture in the order it
 * draws them, and sent where something changed. A run is a part of one long index buffer: which corner of which
 * particle in the list a vertex is comes out of its number, so all runs read the same things and differ in where they
 * begin.
 *
 * What is drawn stays what it was to everything else: other views draw each system by itself, and so does this one
 * where a run would hold one only, until a run's program is there, and past the room of the table.
 */
import * as THREE from 'three/webgpu';

import { disposeSharingGeometry, liveRenderers, releaseStorage } from './dispose';
import { BLOCK, EffectRunMaterial, LIST_BLOCKS, ROW_WORDS, RUN_FLAG, RUN_ROWS, RUN_TEXTURES, runNodes, type RunBuffers } from './effect-run-nodes';
import type { EffectDrawValues, StoredParticles } from './effects-share';
import { STAND_INS_KEY } from './first-draws';
import { drawThroughBank, textureShape } from './graph-share';
import { DECAL_LAYERS_KEY } from './projected-decals';
import { SEE_THROUGH_KEY } from './see-through';

/** The page flag that draws effects together (`?effectRuns=on`: off until it is measured). */
export const EFFECT_RUNS_URL_PARAM = 'effectRuns';

/** A draw of pictures that may be drawn with others. */
export interface EffectBillboard {
  readonly values: EffectDrawValues;
  readonly stored: StoredParticles;
  readonly capacity: number;
  /** What of {@link RUN_FLAG} its particles are drawn by. */
  readonly flags: number;
  /** It fades where it meets the scene. */
  readonly soft: boolean;
  /** Null: it shows none. */
  readonly texture: THREE.Texture | null;
}

const billboards = new WeakMap<THREE.Object3D, EffectBillboard>();

/** `mesh` may be drawn as `b` says from now (null: only by itself). */
export function setEffectBillboard(mesh: THREE.Object3D, b: EffectBillboard | null): void {
  if (b === null) billboards.delete(mesh);
  else billboards.set(mesh, b);
}

/** Pictures no run of a kind was drawn in before what it holds is let go. */
const IDLE_PICTURES = 1200;
/** The indices a quad of two triangles has. */
const QUAD = [0, 2, 1, 2, 3, 1] as const;
/** The least particles the index buffer has room for. */
const MIN_PARTICLES = 4096;

interface Run {
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  readonly drawn: THREE.Mesh[];
}

/** The runs that read the same particles, and their program. */
export class EffectKind {
  /** The buffer of the order its sorted particles are read in (null: none is sorted). */
  order: StoredParticles['order'] = null;
  soft = false;
  readonly twoSided = false;
  readonly textures: THREE.Texture[] = [];
  material: EffectRunMaterial | null = null;
  readonly runs: Run[] = [];
  used = 0;
  idle = 0;

  constructor(readonly state: StoredParticles['state'], private readonly of: EffectRuns) {}

  draw(place: { readonly turns: readonly { readonly object: THREE.Object3D }[] }, eye: THREE.Vector3, ties: number): THREE.Mesh {
    return this.of.draw(this, place.turns, eye, ties);
  }

  /** Whether `b` can be one of these; what its program lacks for that is made. */
  takes(b: EffectBillboard): boolean {
    const { order } = b.stored;
    if (order !== null && this.order !== null && order.node !== this.order.node) return false;
    if (b.texture !== null && !this.textures.includes(b.texture)) {
      if (textureShape(b.texture) !== '' || this.textures.length === RUN_TEXTURES) return false;
      this.textures.push(b.texture);
      if (this.material !== null) this.dress();
    }
    if ((order === null || this.order !== null) && (!b.soft || this.soft)) return true;
    // (Another program: its runs are new ones, and what they stand for is drawn until it is there.)
    this.order ??= order;
    this.soft ||= b.soft;
    this.letGo();
    return true;
  }

  materialNow(buffers: RunBuffers): EffectRunMaterial {
    if (this.material !== null) return this.material;
    const nodes = runNodes(buffers, this.state.node, this.order?.node ?? null, this.soft);
    this.material = new EffectRunMaterial(nodes);
    this.dress();
    return this.material;
  }

  /** Its textures as they are now. */
  private dress(): void {
    const m = this.material!;
    drawThroughBank(m, m.nodes.bank, m.nodes.empty.map((none, i) => this.textures[i] ?? none));
    m.needsUpdate = true;
  }

  /** The program goes, and the draws made with it. */
  letGo(): void {
    for (const r of this.runs) {
      r.mesh.dispose();
      disposeSharingGeometry(r.geometry, []);
    }
    this.runs.length = 0;
    this.used = 0;
    this.material?.dispose();
    for (const t of this.material?.nodes.empty ?? []) t.dispose();
    this.material = null;
  }
}

const _away = new THREE.Vector3();
/** As the other runs' (`transparent-runs.ts`): how much farther a run stands for each place at the very same distance that comes after it. */
const TIE = 1e-9;

/** What of an array was written since it was sent. */
class Written {
  private from = Infinity;
  private to = 0;
  constructor(private readonly attribute: THREE.BufferAttribute) {}

  at(i: number): void {
    if (i < this.from) this.from = i;
    if (i >= this.to) this.to = i + 1;
  }

  send(): void {
    if (this.to === 0) return;
    this.attribute.clearUpdateRanges();
    this.attribute.addUpdateRange(this.from, this.to - this.from);
    this.attribute.needsUpdate = true;
    this.from = Infinity;
    this.to = 0;
  }
}

export class EffectRuns {
  private readonly kinds = new Map<object, EffectKind>();
  private readonly rows = new THREE.StorageBufferAttribute(new Uint32Array(RUN_ROWS * ROW_WORDS), 4);
  private readonly list = new THREE.StorageBufferAttribute(new Uint32Array(LIST_BLOCKS), 1);
  private readonly buffers: RunBuffers = { rows: this.rows, list: this.list };
  private readonly rowsWritten = new Written(this.rows);
  private readonly listWritten = new Written(this.list);
  private readonly row = new Uint32Array(ROW_WORDS);
  private readonly rowFloats = new Float32Array(this.row.buffer);
  /** (Every vertex reads the one place there is: where it stands comes out of the tables.) */
  private readonly position = new THREE.InstancedBufferAttribute(new Float32Array(3), 3);
  private index = quads(MIN_PARTICLES);
  /** Rows and blocks the picture being arranged has taken, and those it was asked for. */
  private taken = { rows: 0, blocks: 0 };
  private asked = { rows: 0, blocks: 0 };

  constructor() {
    this.rows.name = 'tl-effect-run-rows';
    this.list.name = 'tl-effect-run-list';
  }

  /** The kind `o` may be drawn with others as, in the picture being arranged (null: it draws itself). */
  kindOf(o: THREE.Object3D): EffectKind | null {
    const b = billboards.get(o);
    if (b === undefined || o.layers.mask !== 1) return null;
    const blocks = Math.ceil(b.capacity / BLOCK);
    const { asked } = this;
    if (asked.rows + 1 > RUN_ROWS || asked.blocks + blocks > LIST_BLOCKS) return null;
    const key = b.stored.state.node as object;
    let kind = this.kinds.get(key);
    if (kind === undefined) this.kinds.set(key, (kind = new EffectKind(b.stored.state, this)));
    if (!kind.takes(b)) return null;
    asked.rows += 1;
    asked.blocks += blocks;
    return kind;
  }

  /** Another picture is arranged. */
  begin(): void {
    this.taken.rows = this.taken.blocks = this.asked.rows = this.asked.blocks = 0;
    for (const [key, k] of this.kinds) {
      k.idle = k.used > 0 ? 0 : k.idle + 1;
      k.used = 0;
      if (k.idle <= IDLE_PICTURES) continue;
      k.letGo();
      this.kinds.delete(key);
    }
  }

  /** The picture's runs are all there: send what they read. */
  end(): void {
    this.rowsWritten.send();
    this.listWritten.send();
  }

  /** The next run of `kind`: `turns` in their order. */
  draw(kind: EffectKind, turns: readonly { readonly object: THREE.Object3D }[], eye: THREE.Vector3, ties: number): THREE.Mesh {
    const r = (kind.runs[kind.used] ??= this.makeRun(kind.materialNow(this.buffers)));
    kind.used += 1;
    r.drawn.length = 0;
    const from = this.taken.blocks;
    for (let i = 0; i < turns.length; i += 1) {
      const mesh = turns[i]!.object as THREE.Mesh;
      r.drawn.push(mesh);
      this.write(mesh, billboards.get(mesh)!, kind);
    }
    const blocks = this.taken.blocks - from;
    if (this.taken.blocks * BLOCK * QUAD.length > this.index.count) this.grow();
    if (r.geometry.index !== this.index) r.geometry.setIndex(this.index);
    r.geometry.setDrawRange(from * BLOCK * QUAD.length, blocks * BLOCK * QUAD.length);
    // three puts it in order by this: it stands where the first of it does.
    const { center } = r.geometry.boundingSphere!;
    center.copy(r.drawn[0]!.geometry.boundingSphere!.center);
    if (ties > 0) center.addScaledVector(_away.subVectors(center, eye), ties * TIE);
    return r.mesh;
  }

  /** Runs and particles drawn by the last picture (diagnostics, tests). */
  counts(): { readonly rows: number; readonly particles: number; readonly kinds: number } {
    return { rows: this.taken.rows, particles: this.taken.blocks * BLOCK, kinds: this.kinds.size };
  }

  dispose(): void {
    for (const k of this.kinds.values()) k.letGo();
    this.kinds.clear();
    free([this.rows, this.list, this.index, this.position]);
  }

  private write(mesh: THREE.Mesh, b: EffectBillboard, kind: EffectKind): void {
    const { row, rowFloats: f, taken } = this;
    const { values, stored } = b;
    const e = values.origin.elements;
    for (let i = 0; i < 3; i += 1) for (let k = 0; k < 4; k += 1) f[i * 4 + k] = e[k * 4 + i]!;
    f[12] = values.axis.x;
    f[13] = values.axis.y;
    f[14] = values.axis.z;
    f[15] = values.soft;
    f[16] = values.flipbook.x;
    f[17] = values.flipbook.y;
    f[18] = values.flipbook.z;
    row[19] = b.flags | (stored.order === null ? 0 : RUN_FLAG.ordered) | (b.soft ? RUN_FLAG.soft : 0) | ((b.texture === null ? 0 : kind.textures.indexOf(b.texture) + 1) * RUN_FLAG.texture);
    row[20] = values.first;
    row[21] = values.firstOfOrder;
    row[22] = b.capacity;
    copyInto(this.rows.array as Uint32Array, taken.rows * ROW_WORDS, row, this.rowsWritten);
    const list = this.list.array as Uint32Array;
    const blocks = Math.ceil(b.capacity / BLOCK);
    for (let k = 0; k < blocks; k += 1) {
      const at = taken.blocks + k;
      const word = (taken.rows | (k << 16)) >>> 0;
      if (list[at] === word) continue;
      list[at] = word;
      this.listWritten.at(at);
    }
    taken.rows += 1;
    taken.blocks += blocks;
  }

  private makeRun(material: THREE.Material): Run {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', this.position);
    geometry.setIndex(this.index);
    geometry.boundingSphere = new THREE.Sphere();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'tl-effect-run';
    // In world space, and in no scene: only the list of what the picture draws has it.
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = mesh.frustumCulled = false;
    mesh.raycast = () => undefined;
    const drawn: THREE.Mesh[] = [];
    Object.assign(mesh.userData, { [DECAL_LAYERS_KEY]: 0, [SEE_THROUGH_KEY]: false, [STAND_INS_KEY]: () => drawn });
    return { mesh, geometry, drawn };
  }

  private grow(): void {
    const old = this.index;
    this.index = quads(Math.min(LIST_BLOCKS * BLOCK, 2 * this.taken.blocks * BLOCK));
    // The runs of this picture made before this one go on with the longer one too: it begins with what they have.
    for (const k of this.kinds.values()) for (const r of k.runs) if (r.geometry.index === old) r.geometry.setIndex(this.index);
    free([old]);
  }
}

/** Let go of buffers several draws share. */
function free(buffers: readonly THREE.BufferAttribute[]): void {
  for (const r of liveRenderers()) releaseStorage(r, buffers);
}

/** The two triangles of each of `count` quads. */
function quads(count: number): THREE.BufferAttribute {
  const at = new Uint32Array(count * QUAD.length);
  for (let i = 0; i < at.length; i += 1) at[i] = Math.floor(i / QUAD.length) * 4 + QUAD[i % QUAD.length]!;
  return new THREE.BufferAttribute(at, 1);
}

function copyInto(to: Uint32Array, at: number, from: Uint32Array, written: Written): void {
  for (let i = 0; i < from.length; i += 1) {
    if (to[at + i] === from[i]) continue;
    to[at + i] = from[i]!;
    written.at(at + i);
  }
}
