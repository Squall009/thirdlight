/**
 * The Flow rail's arrows over the liquid round the pointer: where the
 * liquid's surface moves and which way, read by the view's worker with the
 * flow function's point form over the cells and the flow records it holds
 * now (`flowArrowsIn`), drawn as lines on the surface. Nothing is stored:
 * a read is asked again when the pointer has moved a few metres, or when a
 * guide was just laid. Owned by the fill gesture (the Flow rail's tool).
 *
 * Browser-only (three.js).
 */
import * as THREE from 'three';

import { tokenColour } from './brush-cursor';

/** Metres across round the pointer the arrows are read for. */
export const FLOW_ARROWS_RADIUS_M = 16;
/** The pointer moves this far (metres) before the arrows are read again. */
const FLOW_ARROWS_STEP_M = 2;
/** An arrow's length a metre a second of flow, held between its shortest and longest (metres). */
const ARROW_M_PER_MS = 1;
const ARROW_MIN_M = 0.4;
const ARROW_MAX_M = 1.8;
/** Lifted off the surface so the waves do not hide them. */
const LIFT_M = 0.08;
const ORDER = 22;

/** The world's arrows read by `world`, `at` (metres), `radiusM`: six numbers an arrow (null: not open; null at once: no worker). */
export type FlowArrowsRead = (world: string, at: readonly [number, number, number], radiusM: number) => Promise<readonly number[] | null> | null;

/** Line pairs (x y z, x y z) of each arrow: its shaft along the flow and two barbs at its head. */
export function arrowLines(arrows: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 5 < arrows.length; i += 6) {
    const [x, y, z, fx, fy, fz] = arrows.slice(i, i + 6) as [number, number, number, number, number, number];
    const speed = Math.hypot(fx, fy, fz);
    if (speed <= 0) continue;
    const len = Math.min(ARROW_MAX_M, Math.max(ARROW_MIN_M, speed * ARROW_M_PER_MS));
    const ux = fx / speed;
    const uy = fy / speed;
    const uz = fz / speed;
    const y0 = y + LIFT_M;
    const hx = x + ux * len;
    const hy = y0 + uy * len;
    const hz = z + uz * len;
    out.push(x, y0, z, hx, hy, hz);
    // The barbs: back from the head a third of its length, turned out across the flow (in the ground plane).
    const b = len / 3;
    const sx = -uz;
    const sz = ux;
    out.push(hx, hy, hz, hx - ux * b + sx * b * 0.5, hy - uy * b, hz - uz * b + sz * b * 0.5);
    out.push(hx, hy, hz, hx - ux * b - sx * b * 0.5, hy - uy * b, hz - uz * b - sz * b * 0.5);
  }
  return out;
}

export class FlowArrowsView {
  private readonly lines: THREE.LineSegments;
  /** Where the last read was asked (null: none, or let go). */
  private at: [number, number, number] | null = null;
  private world: string | null = null;
  private busy = false;
  private count = 0;
  /** A read asked while one was in flight: taken when it answers. */
  private next: { world: string; at: [number, number, number] } | null = null;

  constructor(overlay: THREE.Object3D, private readonly read: () => FlowArrowsRead | null, private readonly requestRender: () => void) {
    this.lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: tokenColour('--accent'), depthTest: false, depthWrite: false, transparent: true, opacity: 0.95 }));
    this.lines.name = 'voxel-flow-arrows';
    this.lines.renderOrder = ORDER;
    this.lines.frustumCulled = false;
    this.lines.raycast = () => undefined;
    this.lines.visible = false;
    overlay.add(this.lines);
  }

  /** The pointer is over `at` in `world` (null: the Flow rail is not in hand): read again once it has moved far enough. */
  near(world: string | null, at: readonly [number, number, number] | null, force = false): void {
    if (world === null || at === null) return this.off();
    const moved = this.at === null || this.world !== world || Math.hypot(at[0] - this.at[0], at[2] - this.at[2]) >= FLOW_ARROWS_STEP_M;
    if (!moved && !force) return;
    this.ask(world, [at[0], at[1], at[2]]);
  }

  /** Read again where the last read was (a guide was laid: its flow reaches the view's worker with the scene). */
  again(): void {
    if (this.world !== null && this.at !== null) this.ask(this.world, this.at);
  }

  private ask(world: string, at: [number, number, number]): void {
    if (this.busy) {
      this.next = { world, at };
      return;
    }
    const read = this.read();
    const p = read?.(world, at, FLOW_ARROWS_RADIUS_M) ?? null;
    if (p === null) return;
    this.busy = true;
    this.world = world;
    this.at = at;
    void p.then((arrows) => {
      this.busy = false;
      // Let go while it was read: nothing drawn.
      if (this.world === world) this.show(arrows ?? []);
      const n = this.next;
      this.next = null;
      if (n !== null) this.ask(n.world, n.at);
    });
  }

  private show(arrows: readonly number[]): void {
    const pts = arrowLines(arrows);
    this.count = arrows.length / 6;
    this.lines.geometry.dispose();
    this.lines.geometry = new THREE.BufferGeometry();
    if (pts.length > 0) this.lines.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.lines.visible = pts.length > 0;
    this.requestRender();
  }

  /** The arrows go (the rail put down). */
  off(): void {
    this.at = null;
    this.world = null;
    this.next = null;
    if (!this.lines.visible) return;
    this.count = 0;
    this.lines.visible = false;
    this.requestRender();
  }

  /** What is drawn (the tool's published mark: tests and pictures read it). */
  mark(): { arrows: number; at: readonly number[] | null } {
    return { arrows: this.count, at: this.at };
  }

  dispose(): void {
    this.lines.removeFromParent();
    this.lines.geometry.dispose();
    (this.lines.material as THREE.Material).dispose();
  }
}
