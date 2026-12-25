/**
 * What the Scene view draws on an entity that the game does not: its icon
 * billboard, a light's reach or cone and a directional light's direction, a
 * spawn's facing, a fog volume's box and a wind zone's shape and blend edge.
 *
 * Each entity's overlays are one group handed to the scene adapter
 * (`attachOverlay`), which hangs it on the entity's node: it moves with the
 * entity's world matrix, hides with it, and stays on when the adapter
 * realizes the entity again. The adapter places the group's drawables with
 * their offset baked when the group is attached, so a change of an
 * overlay's own drawables attaches the group again.
 *
 * Browser-only (three.js).
 */
import * as THREE from 'three';
import type { SceneAdapter } from '@thirdlight/three-adapter';
import { WIND_DEFAULTS } from '@thirdlight/runtime';

import type { ProjectedEntity } from '../session/projection';
import { lightGizmo } from './helper-shapes';
import { fitSprite, iconKindFor, makeIconSprite, setSpriteSelected, type IconKind, type IconTable } from './icons';

/** Marks an overlay group (bounds and outlines leave it out). */
export const OVERLAY_KEY = 'tlOverlay';

/** A probe volume's box size (null: the entity has none). */
function probeVolumeSize(e: ProjectedEntity): number[] | null {
  const size = (e.components['probeVolume'] as { size?: number[] } | undefined)?.size;
  return Array.isArray(size) && size.length === 3 ? size : null;
}

/** A wind zone's shape, size, blend and direction (null: the entity has none). */
function windZoneOf(e: ProjectedEntity): { shape: string; size?: number[]; radius?: number; blend?: number; direction?: number[] } | null {
  const z = e.components['windZone'] as { shape?: string } | undefined;
  return z !== undefined && typeof z.shape === 'string' ? (z as { shape: string }) : null;
}

/** Points of a horizontal circle (line segments) of radius `r` at height `y`. */
function circleSegments(r: number, y = 0, steps = 64): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < steps; i += 1) {
    const a = (i / steps) * Math.PI * 2;
    const b = ((i + 1) / steps) * Math.PI * 2;
    out.push(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r), new THREE.Vector3(Math.cos(b) * r, y, Math.sin(b) * r));
  }
  return out;
}

/**
 * A wind zone's gizmo: its shape (a box, or a sphere's circle on the ground with two upright rings) and, dashed,
 * where its blend ends inside its edge (it is whole within that line), with an arrow along the direction it sets.
 * In the object's own units (the object's scale applies to the drawing, as to the zone).
 */
function windZoneGizmo(z: NonNullable<ReturnType<typeof windZoneOf>>): THREE.Group {
  const g = new THREE.Group();
  g.name = 'wind-zone';
  const colour = 0x8fd3ff;
  const solid = new THREE.LineBasicMaterial({ color: colour, transparent: true, opacity: 0.85 });
  const dashed = new THREE.LineDashedMaterial({ color: colour, dashSize: 0.4, gapSize: 0.25, transparent: true, opacity: 0.6 });
  const blend = Math.max(0, z.blend ?? WIND_DEFAULTS.zoneBlend);
  let reach: number;
  if (z.shape === 'sphere') {
    const r = z.radius ?? WIND_DEFAULTS.zoneRadius;
    reach = r;
    const ring = circleSegments(r);
    const upright = ring.map((p) => new THREE.Vector3(p.x, p.z, 0));
    const across = ring.map((p) => new THREE.Vector3(0, p.z, p.x));
    g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([...ring, ...upright, ...across]), solid));
    if (blend > 0 && blend < r) {
      const inner = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(circleSegments(r - blend)), dashed);
      inner.computeLineDistances();
      inner.name = 'wind-zone-blend';
      g.add(inner);
    }
  } else {
    const s = z.size ?? [...WIND_DEFAULTS.zoneSize];
    reach = Math.min(s[0]!, s[2]!) / 2;
    g.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(s[0], s[1], s[2])), solid));
    const w = s[0]! - 2 * blend;
    const d = s[2]! - 2 * blend;
    if (blend > 0 && w > 0 && d > 0) {
      const y = -s[1]! / 2;
      const c = [new THREE.Vector3(-w / 2, y, -d / 2), new THREE.Vector3(w / 2, y, -d / 2), new THREE.Vector3(w / 2, y, d / 2), new THREE.Vector3(-w / 2, y, d / 2)];
      const inner = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([c[0]!, c[1]!, c[1]!, c[2]!, c[2]!, c[3]!, c[3]!, c[0]!]), dashed);
      inner.computeLineDistances();
      inner.name = 'wind-zone-blend';
      g.add(inner);
    }
  }
  if (Array.isArray(z.direction) && z.direction.length === 2) {
    const len = Math.hypot(z.direction[0]!, z.direction[1]!) || 1;
    const dir = new THREE.Vector3(z.direction[0]! / len, 0, z.direction[1]! / len);
    const side = new THREE.Vector3(dir.z, 0, -dir.x);
    const size = Math.max(1, reach * 0.5);
    const tip = dir.clone().multiplyScalar(size);
    const back = dir.clone().multiplyScalar(size * 0.7);
    const arrow = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([dir.clone().multiplyScalar(-size), tip, tip, back.clone().addScaledVector(side, size * 0.2), tip, back.clone().addScaledVector(side, -size * 0.2)]), solid);
    arrow.name = 'wind-zone-direction';
    g.add(arrow);
  }
  return g;
}

/**
 * What an entity's overlays are built from — its kind, its light (type,
 * direction, range, cone, mode, an area light's shape and size), whether it has a fog volume or is a
 * spawn (with its facing), and its probe volume's size. A change rebuilds them; sizes and colours update in place.
 */
function buildKeyOf(e: ProjectedEntity): string {
  const l = e.light;
  const facing = e.playerSpawn === true ? ((e.components['playerSpawn'] as { yaw?: number } | undefined)?.yaw ?? null) : null;
  return JSON.stringify([e.kind, showsSprite(e), l === undefined ? null : [l.type, l.direction ?? null, l.range ?? null, l.angle ?? null, l.mode ?? null, l.shape ?? null, l.width ?? null, l.height ?? null, l.twoSided ?? null], e.fogVolume !== undefined, e.playerSpawn === true, facing, probeVolumeSize(e), windZoneOf(e)]);
}

/** Whether the object is seen by itself, as a sprite of a sheet. */
export const showsSprite = (e: Pick<ProjectedEntity, 'components'>): boolean => ((e.components['sprite'] as { sheet?: string } | undefined)?.sheet ?? '') !== '';

interface Built {
  readonly group: THREE.Group;
  key: string;
  icon: THREE.Sprite | null;
  fog: THREE.LineSegments | null;
}

export interface EntityOverlayHost {
  adapter(): SceneAdapter | null;
  requestRender(): void;
}

export class EntityOverlays {
  private readonly host: EntityOverlayHost;
  private readonly built = new Map<string, Built>();
  private gizmos = { icons: true, lights: true };
  /** The objects an edit mode edits: their own icons stand aside (the object itself is what is seen and worked on). */
  private editing: ReadonlySet<string> = new Set();
  /** A scene's edit mode is open: no icon is drawn. */
  private allEditing = false;
  private selected: ReadonlySet<string> = new Set();
  private iconTable: IconTable = [];

  constructor(host: EntityOverlayHost) {
    this.host = host;
  }

  /** Build or update an entity's overlays (no icon for what the adapter draws itself: boxes, models, sprites; none at all for folders). */
  sync(e: ProjectedEntity): void {
    const key = buildKeyOf(e);
    let b = this.built.get(e.id);
    if (b !== undefined && b.key !== key) {
      this.remove(e.id);
      b = undefined;
    }
    if (b === undefined) {
      const made = this.build(e, key);
      if (made === null) return;
      b = made;
      this.built.set(e.id, b);
      this.host.adapter()?.attachOverlay?.(e.id, b.group);
    }
    this.refresh(e, b);
  }

  /** The entity is gone: its overlays go. */
  remove(id: string): void {
    const b = this.built.get(id);
    if (b === undefined) return;
    this.built.delete(id);
    this.host.adapter()?.detachOverlay?.(id, b.group);
    b.group.traverse((o) => {
      const m = o as THREE.Mesh;
      // The icon textures are shared and kept; geometries and materials are each overlay's own.
      if (m.geometry !== undefined && !(o instanceof THREE.Sprite)) m.geometry.dispose();
      const mat = m.material as THREE.Material | undefined;
      mat?.dispose();
    });
  }

  ids(): IterableIterator<string> {
    return this.built.keys();
  }

  /** The descriptors' icon table (which component shows which icon): icons follow it. */
  setIconTable(table: IconTable, entities: readonly ProjectedEntity[]): void {
    this.iconTable = table;
    for (const e of entities) {
      const b = this.built.get(e.id);
      if (b !== undefined) this.refresh(e, b);
    }
  }

  /** The Gizmos menu: icons and light ranges shown or not. */
  setGizmos(g: { icons: boolean; lights: boolean }): void {
    this.gizmos = { ...g };
    for (const [id, b] of this.built) {
      if (b.icon !== null) b.icon.visible = this.iconShown(id);
      b.group.traverse((o) => {
        if (o.userData['gizmo'] === 'light') o.visible = g.lights && !this.allEditing;
      });
    }
  }

  /**
   * The objects an edit mode edits (empty: none). Their icons are not drawn
   * meanwhile: a terrain's icon floats in the middle of the ground being
   * sculpted, hiding it and catching nothing (the mode picks no objects).
   * `all`: no object's icon is drawn (a scene's mode shows the whole scene,
   * where the others' icons would stand over the decals being worked on and
   * pick nothing).
   */
  setEditing(ids: ReadonlySet<string>, all = false): void {
    this.editing = ids;
    this.allEditing = all;
    for (const [id, b] of this.built) {
      if (b.icon !== null) b.icon.visible = this.iconShown(id);
      // A light's reach and direction go with its icon in a scene's mode.
      b.group.traverse((o) => {
        if (o.userData['gizmo'] === 'light') o.visible = this.gizmos.lights && !all;
      });
    }
    this.host.requestRender();
  }

  private iconShown(id: string): boolean {
    return this.gizmos.icons && !this.allEditing && !this.editing.has(id);
  }

  /** The chosen entities' icons wear their selected artwork. */
  setSelected(ids: ReadonlySet<string>): void {
    const before = this.selected;
    this.selected = ids;
    const wear = (of: ReadonlySet<string>, but: ReadonlySet<string>, on: boolean): void => {
      for (const id of of) {
        const icon = but.has(id) ? null : this.built.get(id)?.icon;
        if (icon) setSpriteSelected(icon, on, () => this.host.requestRender());
      }
    };
    wear(before, ids, false);
    wear(ids, before, true);
  }

  /** The entities whose icon is drawn (it stands where the entity does). */
  shownIcons(): string[] {
    return [...this.built].flatMap(([id, b]) => (b.icon?.visible === true ? [id] : []));
  }

  /** A new adapter (another renderer backend): every group is attached to it. */
  attachAll(adapter: SceneAdapter): void {
    for (const [id, b] of this.built) adapter.attachOverlay?.(id, b.group);
  }

  dispose(): void {
    for (const id of [...this.built.keys()]) this.remove(id);
  }

  private build(e: ProjectedEntity, key: string): Built | null {
    if (e.kind === 'folder' || e.kind === 'model' || e.kind === 'box') return null;
    const group = new THREE.Group();
    group.name = `overlay:${e.id}`;
    group.userData[OVERLAY_KEY] = true;
    const b: Built = { group, key, icon: null, fog: null };
    if (e.light !== undefined) {
      // A directional light shows its direction.
      if (e.light.type === 'directional' && e.light.direction !== undefined) {
        const d = e.light.direction;
        const len = 2;
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(d[0] * len, d[1] * len, d[2] * len)]), new THREE.LineBasicMaterial({ color: 0xffe27a }));
        line.name = e.id;
        // A light's direction is one of its gizmos (the Gizmos menu's light ranges).
        line.userData = { lightKind: 'directional', gizmo: 'light' };
        line.visible = this.gizmos.lights;
        group.add(line);
      }
      // A point light shows its reach, a spot light its cone; an area light its outline, baked or not (its size is what it is).
      if (((e.light.type === 'point' || e.light.type === 'spot') && e.light.mode !== 'baked') || e.light.type === 'area') {
        const g = lightGizmo(e);
        g.userData['gizmo'] = 'light';
        g.visible = this.gizmos.lights;
        group.add(g);
      }
      b.icon = this.addIcon(group, e);
      return b;
    }
    // An empty entity: a spawn icon when it is a player spawn, an axis cross otherwise. One that shows a sprite has none.
    if (!showsSprite(e)) b.icon = this.addIcon(group, e);
    // A spawn's facing, as an arrow (its yaw, degrees about +Y, 0 = +Z).
    const yaw = e.playerSpawn === true ? (e.components['playerSpawn'] as { yaw?: number } | undefined)?.yaw : undefined;
    if (typeof yaw === 'number') {
      const r = (yaw * Math.PI) / 180;
      const dir = new THREE.Vector3(Math.sin(r), 0, Math.cos(r));
      const side = new THREE.Vector3(dir.z, 0, -dir.x);
      const tip = dir.clone().multiplyScalar(0.8);
      const back = dir.clone().multiplyScalar(0.55);
      const up = new THREE.Vector3(0, 0.18, 0);
      const arrow = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), tip, tip, back.clone().add(up), tip, back.clone().sub(up), tip, back.clone().addScaledVector(side, 0.18), tip, back.clone().addScaledVector(side, -0.18)]),
        new THREE.LineBasicMaterial({ color: 0xffc857, depthTest: false }),
      );
      arrow.name = `spawn-yaw:${yaw}`;
      arrow.renderOrder = 10;
      group.add(arrow);
    }
    // A fog volume shows its box.
    if (e.fogVolume !== undefined) {
      const box = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(e.fogVolume.size[0], e.fogVolume.size[1], e.fogVolume.size[2])),
        new THREE.LineBasicMaterial({ color: new THREE.Color(e.fogVolume.color), transparent: true, opacity: 0.7 }),
      );
      box.name = e.id;
      box.userData = { fogVolumeSize: e.fogVolume.size.join(',') };
      group.add(box);
      b.fog = box;
    }
    // A probe volume shows the box the probe bake fills (dashed, so it reads apart from a fog box).
    const probes = probeVolumeSize(e);
    if (probes !== null) {
      const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(probes[0], probes[1], probes[2])), new THREE.LineDashedMaterial({ color: 0x9be7a8, dashSize: 0.3, gapSize: 0.15, transparent: true, opacity: 0.8 }));
      box.computeLineDistances();
      box.name = `probe-volume:${e.id}`;
      group.add(box);
    }
    // A wind zone shows its shape and where its blend ends.
    const wind = windZoneOf(e);
    if (wind !== null) {
      const gizmo = windZoneGizmo(wind);
      gizmo.name = `wind-zone:${e.id}`;
      group.add(gizmo);
    }
    return b;
  }

  private addIcon(group: THREE.Group, e: ProjectedEntity): THREE.Sprite {
    const kind = iconKindFor(e, this.iconTable);
    const sprite = makeIconSprite(kind, () => this.host.requestRender());
    sprite.name = e.id;
    sprite.userData['iconKind'] = kind;
    sprite.visible = this.iconShown(e.id);
    fitSprite(sprite);
    if (this.selected.has(e.id)) setSpriteSelected(sprite, true, () => this.host.requestRender());
    group.add(sprite);
    return sprite;
  }

  /** What changes in place: the icon's kind (a component added or removed), the fog box's size and colour. */
  private refresh(e: ProjectedEntity, b: Built): void {
    if (b.icon !== null) {
      const kind: IconKind = iconKindFor(e, this.iconTable);
      if (b.icon.userData['iconKind'] !== kind) {
        const adapter = this.host.adapter();
        adapter?.detachOverlay?.(e.id, b.group);
        b.group.remove(b.icon);
        b.icon.material.dispose();
        b.icon = this.addIcon(b.group, e);
        adapter?.attachOverlay?.(e.id, b.group);
      }
    }
    if (b.fog !== null && e.fogVolume !== undefined) {
      const size = e.fogVolume.size.join(',');
      if (b.fog.userData['fogVolumeSize'] !== size) {
        b.fog.geometry.dispose();
        b.fog.geometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(e.fogVolume.size[0], e.fogVolume.size[1], e.fogVolume.size[2]));
        b.fog.userData['fogVolumeSize'] = size;
      }
      (b.fog.material as THREE.LineBasicMaterial).color.set(e.fogVolume.color);
    }
  }
}
