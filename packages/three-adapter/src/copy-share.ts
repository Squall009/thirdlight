/**
 * A model's shared draws: the instance sets of one model with nothing of their own (`copies-gpu.ts` `shareKey`: the
 * same pieces, materials, shadow flags and render marks, levels, end and impostor; no paint) draw through one row of
 * the culled-instance table per mesh and level (`copy-rows.ts`'s shares), under one holder for the model, instead of
 * a row per set and mesh. Each set keeps its own copies' places, state and selection; it only stops drawing its own
 * meshes, which stay in its entity (hidden) for what asks the set itself: its cull, its picking through the copy
 * tools, its bounds.
 *
 * - **Drawn when needed.** A shared draw is shown while one of its sets wants its mesh (that set's cull: a block seen
 *   or casting where the key light's maps take casters); its copies come from the table's lists, which hold only
 *   the copies some pass needs.
 * - **One frame.** Its sets' copies are written into the share's places composed with their holders' worlds (rigid
 *   with one scale only: a set whose holder is not draws its own rows).
 * - **Only with the table.** Without it (WebGL 2, the culling of copies stopped) its sets draw their own meshes.
 * - **Picking.** A ray through a shared draw is answered by each of its sets, the hit carrying the set's own group
 *   and the copy's index, so `copyOf` and the entity a hit belongs to are the set's.
 */
import * as THREE from 'three';

import { CULLED_COPIES_KEY, INSTANCE_CULLER_KEY, showForStaticPass } from './attribute-instancing';
import { isStaticCaster, reportsOwnCasts, setCasterBoundsTest, STATIC_CASTER_KEY, type StaticShadowRevision } from './shadow-casters';
import { COPY_ROW_KEY, COPY_ROWS_ATTRIBUTE, rowsPlacement, TableRowDraw, type CopyRowDraw } from './copy-rows-draw';
import type { CopyRowsMesh, CopyRowsShare, CopyRowsSource } from './copy-rows';
import { COVER_DRAW_KEY } from './cover-gpu';
import { disposeSharingGeometry } from './dispose';
import { BEFORE_PROGRAM_KEY, choosesWhatIsDrawn } from './draw-hooks';
import { INSTANCE_SET_KEY } from './instancing';
import { MATERIAL_IDS_KEY } from './material-graph';
import { SOURCE_MATERIAL_KEY } from './material-keys';
import type { CopyCamera, CopyRowBinding, InstanceOcclusion } from './occlusion-instances';
import { CulledWithGroup, nextGuardPart, STATIC_SHADOW_CAMERA_KEY, VIEW_CULL_KEY, type CullView, type ViewCullable } from './view-cull';
import { DRAWN_ELSEWHERE_KEY, oneByProgramKey, programKeyOf, type WarmDraw } from './program-warmer';
import { markStaticDraw } from './static-draws';
import { markOwnMatrices } from './scene-matrices';
import { TEXTURE_NEEDS_MEASURE_KEY, type TextureNeedsCoverage, type TextureNeedsView } from './texture-needs';
import { dropMark } from './user-marks';
import { syncWindStill, WIND_STILL_ATTRIBUTE, windKeyOf } from './wind-reach';

const NOOP_VIEW_CULL: ViewCullable = { cull: (): boolean => false };

/** One of a member's draws as a shared draw copies it. */
export interface ShareDrawSpec {
  readonly mesh: THREE.Mesh;
  readonly group: number;
  readonly level: number;
  readonly near: boolean;
  readonly staticAll: boolean;
  readonly local: THREE.Matrix4;
  readonly bend: number;
}

/** What a share asks of a set drawing through it (`GpuCopySet`). */
export interface ShareMember {
  /** Its group (hits through a shared draw carry it: its entity, its `copyOf`). */
  readonly group: THREE.Group;
  /** Its draws, in its order (every member of a share has the same). */
  shareDraws(): readonly ShareDrawSpec[];
  /** Its source for the table (`share` set while it shares). */
  sourceForShare(): CopyRowsSource;
  /** The table takes it (false: there is none that can; it leaves the share). */
  adoptForShare(table: InstanceOcclusion): boolean;
  /** Draw its own meshes again (the share is gone or cannot draw). */
  leaveShare(): void;
  /** Answer a ray for its copies, hits carrying its group. */
  raycastShared(raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void;
  /** How near its copies come to the eye at draw `i`'s level, for the wind's mark (`levelNearestMetres`; 0: always within reach). */
  windNearest(i: number): number;
  /** The world sphere round its copies (null: none). */
  worldSphere(out: THREE.Sphere): THREE.Sphere | null;
  /** Test tighter per-block world spheres against `meets` (absent: fall back to `worldSphere`). */
  meetsRegion?(meets: (sphere: THREE.Sphere) => boolean, out: THREE.Sphere): boolean;
  /** It casts into the cached static shadow map, or will once placed (`SetStaticCast.eligible`). */
  castsStatic(): boolean;
  /** Measure screen coverage of this set's copies for streamed texture selection (true when any copy is visible). */
  measureTextureNeeds?(views: readonly TextureNeedsView[], localScale: number, out: TextureNeedsCoverage): boolean;
}

/** One shared draw. */
interface SharedDraw {
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.InstancedBufferGeometry;
  readonly binding: CopyRowBinding;
  readonly row: CopyRowDraw;
  /** A shadow-only draw near the eye (never answers a ray). */
  readonly near: boolean;
  /** Members wanting it now. */
  wants: number;
  windKey: string;
}

/** The page flag that keeps every instance set on its own rows (`?shareRows=off`: a diagnostic comparison). */
export const SHARE_ROWS_URL_PARAM = 'shareRows';

/** `mesh.userData[SHARED_ROWS_KEY]`: a model's shared draw (its copies' columns are read as a row draw's). */
export const SHARED_ROWS_KEY = '__tlSharedRows';

let ownDrawKeysCache: ReadonlySet<string> | null = null;

/** userData a member's draw holds for itself (not copied to a shared draw, not part of the key). */
export function ownDrawKeys(): ReadonlySet<string> {
  if (ownDrawKeysCache === null) {
    ownDrawKeysCache = new Set([
      COVER_DRAW_KEY,
      VIEW_CULL_KEY,
      COPY_ROW_KEY,
      CULLED_COPIES_KEY,
      INSTANCE_SET_KEY,
      DRAWN_ELSEWHERE_KEY,
      BEFORE_PROGRAM_KEY,
      STATIC_CASTER_KEY,
      SOURCE_MATERIAL_KEY,
      MATERIAL_IDS_KEY,
      TEXTURE_NEEDS_MEASURE_KEY,
    ]);
  }
  return ownDrawKeysCache;
}

/** The shared draws of one model (see the module's header). */
export class ModelShare {
  /** The model's holder: its draws, at the origin (a loose object of the scene). */
  readonly group = new THREE.Group();
  readonly rows: CopyRowsShare;
  /** The part of the view all its members are culled with: what the draws were last culled for is one view. */
  readonly part = nextGuardPart();
  private readonly members = new Set<ShareMember>();
  /** Members the table has not taken yet (taken at the next shared draw). */
  private readonly pending = new Set<ShareMember>();
  private readonly draws: SharedDraw[] = [];
  private readonly wanted = new Map<ShareMember, Uint8Array>();
  private table: InstanceOcclusion | null = null;
  private view: CullView | null = null;
  private stamp = -1;
  /** Bumped when members come, go or change (the wind's mark is worked out again). */
  private version = 0;
  private disposed = false;
  /** Hidden while its programs are built ahead (the members' copies show once they are). */
  private holding = false;
  /** Its draws cast into the cached static shadow map: every member does (a shared draw cannot cast half static). */
  private castsStatic = false;

  constructor(
    readonly key: string,
    first: ShareMember,
    private readonly hooks: {
      /** The model's holder enters (true) or leaves (false) the scene. */
      place(root: THREE.Object3D, shown: boolean): void;
      /** What the shared draws show changed (a set came, went or moved): a cached static shadow map draws again. */
      changed?(root: THREE.Object3D): void;
      /** The last member left: the share is let go. */
      empty(share: ModelShare): void;
      /**
       * A member's own mesh leaves three's walks while the share draws for it (true), or comes back (false); picking
       * and its cull still reach it (absent: it stays in the scene, hidden).
       */
      park?(mesh: THREE.Object3D, on: boolean): void;
      /** The LOD tuning's revision (the wind's mark follows it). */
      tuningRevision(): number;
      /** Build the shared draws' programs ahead of their first draw (absent: built when first drawn). */
      warm?(d: WarmDraw): void;
      /** The program keys built ahead so far, across the realization's shares. */
      built?: Set<string>;
      /** The scene's static shadow casters' revision (absent or null: the shared draws cast as their marks say). */
      staticShadows?: StaticShadowRevision | null;
    },
  ) {
    this.group.name = `share:${key.slice(0, 40)}`;
    this.group.matrixAutoUpdate = false;
    markOwnMatrices(this.group);
    const meshes: CopyRowsMesh[] = [];
    const ownKeys = ownDrawKeys();
    for (const spec of first.shareDraws()) {
      const source = spec.mesh.geometry;
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.name = source.name;
      for (const [n, a] of Object.entries(source.attributes)) geometry.setAttribute(n, a);
      if (source.index !== null) geometry.setIndex(source.index);
      for (const gr of source.groups) geometry.addGroup(gr.start, gr.count, gr.materialIndex);
      geometry.setDrawRange(source.drawRange.start, source.drawRange.count);
      // Its own program reads the table's pools (the marker keys it); a member's wind mark is worked out here again.
      geometry.setAttribute(COPY_ROWS_ATTRIBUTE, source.getAttribute('position'));
      geometry.deleteAttribute(WIND_STILL_ATTRIBUTE);
      geometry.instanceCount = 0;
      const mesh = new THREE.Mesh(geometry, spec.mesh.material);
      mesh.name = spec.mesh.name;
      mesh.frustumCulled = false;
      // Never moved itself (its members' copies move in the table's pools): three-static.
      markStaticDraw(mesh, true);
      mesh.castShadow = spec.mesh.castShadow;
      mesh.receiveShadow = spec.mesh.receiveShadow;
      mesh.layers.mask = spec.mesh.layers.mask;
      mesh.renderOrder = spec.mesh.renderOrder;
      mesh.visible = false;
      for (const [k, v] of Object.entries(spec.mesh.userData)) if (v !== undefined && !ownKeys.has(k) && (typeof v !== 'object' || v === null)) mesh.userData[k] = v;
      const binding: CopyRowBinding = { mode: 0, list: 0, row: null };
      const row = new TableRowDraw(binding, spec.local.clone(), spec.bend, () => this.table);
      mesh.userData[COVER_DRAW_KEY] = rowsPlacement;
      mesh.userData[COPY_ROW_KEY] = row;
      mesh.userData[INSTANCE_SET_KEY] = true;
      mesh.userData[SHARED_ROWS_KEY] = true;
      const localScale = Math.max(1e-6, spec.local.getMaxScaleOnAxis());
      mesh.userData[TEXTURE_NEEDS_MEASURE_KEY] = spec.near
        ? () => false
        : (views: readonly TextureNeedsView[], out: TextureNeedsCoverage): boolean => {
            let hit = false;
            for (const m of this.members) if (m.measureTextureNeeds?.(views, localScale, out) === true) hit = true;
            return hit;
          };
      const index = this.draws.length;
      // Culled through its members (their culls want it); the frame probe reads the copies the view sees once.
      mesh.userData[VIEW_CULL_KEY] = new CulledWithGroup(NOOP_VIEW_CULL, () => (index === 0 && this.table !== null ? this.table.copySets.inViewOfShare(this.rows) : 0));
      const entry: SharedDraw = { mesh, geometry, binding, row, near: spec.near, wants: 0, windKey: '' };
      mesh.onBeforeRender = choosesWhatIsDrawn((_r, scene, camera) => this.beforeDraw(entry, scene, camera));
      // The static map reaches it while its members' blocks meet the map; its members report what changes under it.
      if (!spec.near && hooks.staticShadows != null) {
        reportsOwnCasts(mesh, (out) => (geometry.boundingSphere === null ? null : out.copy(geometry.boundingSphere)));
        setCasterBoundsTest(mesh, (meets, out) => {
          if (this.members.size === 0) return false;
          if (geometry.boundingSphere !== null && !meets(out.copy(geometry.boundingSphere))) return false;
          for (const m of this.members) {
            if (m.meetsRegion !== undefined) {
              if (m.meetsRegion(meets, out)) return true;
              continue;
            }
            const sp = m.worldSphere(out);
            if (sp === null || meets(sp)) return true;
          }
          return false;
        });
      }
      mesh.raycast = spec.near ? () => undefined : (raycaster, hits) => this.raycast(mesh, raycaster, hits);
      this.draws.push(entry);
      this.group.add(mesh);
      meshes.push({ mesh, group: spec.group, level: spec.level, near: spec.near, staticAll: spec.staticAll, local: row.local, bend: row.bend });
    }
    this.group.updateMatrixWorld(true);
    this.group.matrixWorldAutoUpdate = false;
    for (const d of this.draws) d.mesh.matrixWorldAutoUpdate = false;
    const groups = first.sourceForShare().groups;
    this.rows = { name: `model ${key.slice(0, 40)}`, groups, meshes, world: this.group.matrixWorld };
    hooks.place(this.group, true);
    if (hooks.warm !== undefined) {
      this.holding = true;
      hooks.warm(this.warmDraw(hooks.built ?? new Set()));
    }
  }

  /** The shared draws held hidden until their programs are built (in the background, frames presenting). */
  private warmDraw(built: Set<string>): WarmDraw {
    let held: THREE.Mesh[] = [];
    const show = (): void => {
      this.holding = false;
      for (const d of this.draws) this.showDraw(d);
    };
    return {
      kind: 'copies',
      background: true,
      keeps: this.meshes,
      objects: () => held,
      wanted: () => {
        // Marked past the wind's reach before the precompile sees them (the mark keys their programs).
        for (const d of this.draws) this.syncWind(d);
        held = oneByProgramKey(this.meshes, programKeyOf, built);
        // Programs another share built already: shown at once.
        if (held.length === 0) show();
        return held.length > 0;
      },
      hold: () => {
        for (const d of this.draws) this.showDraw(d);
      },
      release: () => {
        for (const m of held) built.add(programKeyOf(m));
        held = [];
        show();
      },
      alive: () => !this.disposed,
    };
  }

  get size(): number {
    return this.members.size;
  }

  /** Whether this share currently casts into the cached static shadow map. */
  castsStaticNow(): boolean {
    return this.castsStatic && !this.disposed;
  }

  /** Whether shared draw `i` is currently cast into and held by the cached static shadow map. */
  drawHeldInStatic(i: number): boolean {
    if (!this.castsStatic || this.disposed) return false;
    const d = this.draws[i];
    if (d === undefined || d.near || !d.mesh.castShadow || !isStaticCaster(d.mesh)) return false;
    const rev = this.hooks.staticShadows;
    return rev != null && rev.holdsInStaticMap(d.mesh);
  }

  /** Monotonic stamp of the cached static shadow map's drawn caster set (0 when uncached). */
  staticDrawnStamp(): number {
    return this.hooks.staticShadows?.drawnStamp ?? 0;
  }

  /** `m` draws through the share from now on (the table takes it at the next shared draw). */
  add(m: ShareMember): void {
    if (this.disposed || this.members.has(m)) return;
    this.members.add(m);
    this.pending.add(m);
    this.wanted.set(m, new Uint8Array(this.draws.length));
    this.parkOwn(m, true);
    this.touched();
    this.memberCastChanged();
  }

  /** `m`'s own meshes out of three's walks (`on`) or back. */
  private parkOwn(m: ShareMember, on: boolean): void {
    const park = this.hooks.park;
    if (park !== undefined) for (const d of m.shareDraws()) park(d.mesh, on);
  }

  /** `m` no longer draws through the share (its wants withdrawn); the last one out lets the share go. */
  remove(m: ShareMember): void {
    if (!this.members.delete(m)) return;
    this.pending.delete(m);
    this.parkOwn(m, false);
    const w = this.wanted.get(m);
    if (w !== undefined) for (let i = 0; i < w.length; i += 1) if (w[i] === 1) this.setWant(i, -1);
    this.wanted.delete(m);
    this.touched();
    this.memberCastChanged();
    if (this.members.size === 0) this.hooks.empty(this);
  }

  /** Whether `m` wants draw `i` now (its cull's answer for its own mesh `i`). */
  want(m: ShareMember, i: number, on: boolean): void {
    const w = this.wanted.get(m);
    if (w === undefined || i >= w.length || (w[i] === 1) === on) return;
    w[i] = on ? 1 : 0;
    this.setWant(i, on ? 1 : -1);
  }

  private setWant(i: number, delta: number): void {
    const d = this.draws[i]!;
    d.wants += delta;
    this.showDraw(d);
  }

  /** A shared draw shown while a member wants it, else kept for the static shadow map's pass while it casts there. */
  private showDraw(d: SharedDraw): void {
    d.mesh.visible = d.wants > 0 && !this.holding;
    showForStaticPass(d.mesh, !d.mesh.visible && !this.holding && !this.disposed && this.castsStatic && !d.near && d.mesh.castShadow && isStaticCaster(d.mesh));
  }

  /**
   * A member came, went or turned static or not: the shared draws cast into the static map while every member does.
   * Turning so arrives in the map where the members are (drawn at its next drawing); turning not drops them there once.
   */
  memberCastChanged(): void {
    const revision = this.hooks.staticShadows;
    if (revision == null) return;
    let all = this.members.size > 0 && !this.disposed;
    for (const m of this.members) if (all && !m.castsStatic()) all = false;
    if (all === this.castsStatic) return;
    this.castsStatic = all;
    for (const d of this.draws) {
      if (d.near) continue;
      if (all) d.mesh.userData[STATIC_CASTER_KEY] = true;
      else dropMark(d.mesh.userData, STATIC_CASTER_KEY);
      this.showDraw(d);
    }
    const s = this.draws[0]?.geometry.boundingSphere ?? null;
    if (s === null || s.isEmpty()) revision.bump();
    else if (all) revision.arrived(s.center.x, s.center.y, s.center.z, s.radius);
    else revision.changedWithin(s.center.x, s.center.y, s.center.z, s.radius, 'share');
  }

  /** A member was culled for `view` (the shared draws tell the view's camera from others by it). */
  culled(view: CullView): void {
    this.view = view;
    this.stamp = view.stamp;
    if (this.pending.size === 0) return;
    // Once the table draws the share, its rows may be drawn by a merged draw of several shares: a shared draw's own
    // `onBeforeRender` is not called then, so a set joining later would never be taken there, and never be seen.
    if (this.table !== null) {
      this.adoptPending(this.table);
      return;
    }
    // Members cast into the static shadow map once the table holds their copies: taken now, not at a first draw.
    if (this.hooks.staticShadows != null) {
      let root: THREE.Object3D = this.group;
      while (root.parent !== null) root = root.parent;
      if ((root as THREE.Scene).isScene === true) this.takePending(root as THREE.Scene);
    }
  }

  /** A member's copies or world changed: the wind's mark and the bounds are worked out again. */
  touched(): void {
    this.version += 1;
    this.updateBounds();
    this.hooks.changed?.(this.group);
  }

  /** The table's row a shared draw draws (its counts; null: not taken). */
  rowFor(i: number): CopyRowBinding['row'] {
    return this.draws[i]?.binding.row ?? null;
  }

  /** The material shared draw `i` draws with (a member drawing another leaves the share). */
  materialOf(i: number): THREE.Material | THREE.Material[] | undefined {
    return this.draws[i]?.mesh.material;
  }

  /** The shared draws (diagnostics and tests). */
  get meshes(): readonly THREE.Mesh[] {
    return this.draws.map((d) => d.mesh);
  }

  private beforeDraw(d: SharedDraw, scene: THREE.Scene | null, camera: THREE.Camera): void {
    if (this.pending.size > 0) this.takePending(scene);
    if (this.disposed) return;
    this.syncWind(d);
    const t = this.table;
    if (t === null || d.binding.row === null) {
      d.geometry.instanceCount = 0;
      return;
    }
    t.drawCopies(d.binding.row, d.geometry, this.cameraKind(camera), d.binding);
  }

  /** The members not taken yet go to the scene's table; without one every member draws its own meshes again. */
  private takePending(scene: THREE.Scene | null): void {
    const host = scene?.userData[INSTANCE_CULLER_KEY] as Partial<InstanceOcclusion> | undefined;
    const table = typeof host?.adoptCopies === 'function' ? (host as InstanceOcclusion) : null;
    this.adoptPending(table);
    if (table === null || this.table !== null || this.members.size === 0) return;
    this.table = table;
    for (const d of this.draws) {
      d.binding.row = table.copySets.sharedRowOf(this.rows, d.mesh);
      d.mesh.userData[CULLED_COPIES_KEY] = d.binding.row;
    }
  }

  /** Every member not taken yet handed to `table`; one it cannot take (null: no table) draws its own meshes again. */
  private adoptPending(table: InstanceOcclusion | null): void {
    for (const m of [...this.pending]) {
      this.pending.delete(m);
      if (table === null || (this.table !== null && this.table !== table) || !m.adoptForShare(table)) m.leaveShare();
    }
  }

  private cameraKind(camera: THREE.Camera): CopyCamera {
    if (camera.userData[STATIC_SHADOW_CAMERA_KEY] === true) return 'static';
    return this.view !== null && this.view.stamp === this.stamp && this.view.is(camera) ? 'view' : 'other';
  }

  /** The wind's mark of a shared draw: its members' nearest approach at its level, worked out when they or the tuning change. */
  private syncWind(d: SharedDraw): void {
    const key = `${windKeyOf(d.mesh, this.hooks.tuningRevision(), 1)}|${this.version}`;
    if (d.windKey === key) return;
    d.windKey = key;
    const i = this.draws.indexOf(d);
    let nearest = Number.POSITIVE_INFINITY;
    for (const m of this.members) nearest = Math.min(nearest, m.windNearest(i));
    if (syncWindStill(d.mesh, Number.isFinite(nearest) ? nearest : 0) && d.binding.row !== null) {
      this.table?.copySets.relocateRowPool?.(d.binding.row);
    }
  }

  /** Each member answers the ray for its copies, through the first shared draw shown (else the first): one hit a copy. */
  private raycast(mesh: THREE.Mesh, raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
    const own = this.draws.filter((d) => !d.near);
    const answer = own.find((d) => d.mesh.visible)?.mesh ?? own[0]?.mesh;
    if (mesh !== answer) return;
    for (const m of this.members) m.raycastShared(raycaster, hits);
  }

  /** The shared draws' bounds: round every member's copies (what frames or fits them as a whole sees all). */
  private updateBounds(): void {
    const all = new THREE.Sphere();
    const one = new THREE.Sphere();
    all.makeEmpty();
    for (const m of this.members) if (m.worldSphere(one) !== null) all.union(one);
    if (all.isEmpty()) all.set(new THREE.Vector3(), 0);
    const box = all.getBoundingBox(new THREE.Box3());
    for (const d of this.draws) {
      d.geometry.boundingSphere = all.clone();
      d.geometry.boundingBox = box.clone();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.memberCastChanged();
    for (const m of [...this.members]) {
      this.members.delete(m);
      this.parkOwn(m, false);
      m.leaveShare();
    }
    this.hooks.place(this.group, false);
    this.group.removeFromParent();
    for (const d of this.draws) {
      showForStaticPass(d.mesh, false);
      reportsOwnCasts(d.mesh, null);
      setCasterBoundsTest(d.mesh, null);
      dropMark(d.mesh.userData, VIEW_CULL_KEY);
      d.mesh.removeFromParent();
      // The render objects go with the draw: its material may outlive it, and would keep them.
      d.mesh.dispose();
      disposeSharingGeometry(d.geometry, []);
    }
  }
}

/** The shares of one realization, by key. */
export class ModelShares {
  private readonly byKey = new Map<string, ModelShare>();
  private readonly built = new Set<string>();

  constructor(private readonly hooks: Omit<ConstructorParameters<typeof ModelShare>[2], 'empty' | 'built'>) {}

  /** `m` draws through the share of `key` (made with `m` as its first member). */
  join(key: string, m: ShareMember): ModelShare {
    let s = this.byKey.get(key);
    if (s === undefined) {
      s = new ModelShare(key, m, { ...this.hooks, built: this.built, empty: (share) => this.drop(share) });
      this.byKey.set(key, s);
    }
    s.add(m);
    return s;
  }

  private drop(share: ModelShare): void {
    if (this.byKey.get(share.key) === share) this.byKey.delete(share.key);
    share.dispose();
  }

  /** Shares (models) drawn now. */
  get size(): number {
    return this.byKey.size;
  }

  dispose(): void {
    for (const s of [...this.byKey.values()]) s.dispose();
    this.byKey.clear();
  }
}
