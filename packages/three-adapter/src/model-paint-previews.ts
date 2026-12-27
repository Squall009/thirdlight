/**
 * A vertex paint brush's previews on the models and instance sets a realization attached (models.ts): drawn over
 * what the entity draws, kept while the stroke is being stored, taken off once its stored paint is drawn.
 */
import type * as THREE from 'three';

import type { InstanceSetPaint } from './instancing';
import { copyMatrixOf, copyPreview, modelPreviewMeshes, PreviewLife, swapInPreview, type MeshPaintPreview } from './vertex-paint-preview';

/** What an instance set's draws read of its paint, and how it is freed. */
export interface SetPaint {
  readonly paint: InstanceSetPaint;
  dispose(): void;
}

/** A brush preview on an attached model or set. */
export interface PaintPreviewRec {
  readonly life: PreviewLife;
  /** Draw it over what the entity draws now (again, after its stored paint was drawn under it). */
  apply(): void;
  /** Take it off: the entity's stored paint is drawn. */
  remove(): void;
  /** Draw the brush's values as they are now. */
  show(): void;
}

/** What the previews read of the realization. */
export interface PaintPreviewDeps {
  /** An attached model's root (null: none attached). */
  modelRoot(entityId: string): THREE.Object3D | null;
  /** An attached set's copies as drawn: its template's root, the paint it draws, its buffer, count and holder (null: none). */
  copySource(entityId: string): { readonly root: THREE.Object3D; readonly drawn: InstanceSetPaint | null; readonly floats: Float32Array; readonly count: number; readonly holder: THREE.Object3D } | null;
  /** The set's stored paint built on `template` (null: none stored). */
  storedPaint(entityId: string, template: THREE.Object3D): SetPaint | null;
  /** Draw the set again with other paint (absent: its stored paint); false when it could not be. */
  replaceSet(entityId: string, paintOf?: (template: THREE.Object3D) => SetPaint | null): boolean;
  /** An attached model's meshes draw other paint now. */
  repainted(entityId: string, root: THREE.Object3D): void;
}

export class PaintPreviews {
  readonly byEntity = new Map<string, PaintPreviewRec>();

  constructor(private readonly d: PaintPreviewDeps) {}

  /** Drop an entity's brush preview without drawing anything again (it goes with what it was drawn on). */
  forget(entityId: string): void {
    const p = this.byEntity.get(entityId);
    if (p === undefined) return;
    this.byEntity.delete(entityId);
    p.life.finish();
  }

  /** Take an entity's brush preview off what it is drawn on, without drawing anything again. */
  takeOff(entityId: string): void {
    const p = this.byEntity.get(entityId);
    if (p === undefined) return;
    this.byEntity.delete(entityId);
    p.remove();
    p.life.finish();
  }

  private end(entityId: string, p: PaintPreviewRec, keep: boolean): Promise<void> {
    if (this.byEntity.get(entityId) !== p || p.life.state === 'gone') return p.life.gone;
    if (keep) {
      if (p.life.state === 'live') p.life.state = 'held';
      return p.life.gone;
    }
    this.takeOff(entityId);
    const root = this.d.modelRoot(entityId);
    if (root !== null) this.d.repainted(entityId, root);
    return p.life.gone;
  }

  model(entityId: string): MeshPaintPreview | null {
    const root = this.d.modelRoot(entityId);
    if (root === null) return null;
    // What is drawn now is where the stroke starts (a held preview's paint included), then the held one goes.
    const meshes = modelPreviewMeshes(root);
    this.takeOff(entityId);
    if (meshes.length === 0) return null;
    let swap = swapInPreview(meshes);
    const life = new PreviewLife();
    const p: PaintPreviewRec = {
      life,
      apply: () => {
        swap = swapInPreview(meshes);
      },
      remove: () => swap.undo(),
      show: () => swap.show(),
    };
    this.byEntity.set(entityId, p);
    this.d.repainted(entityId, root);
    return { kind: 'meshes', meshes: meshes.map((m) => m.item), show: () => life.state === 'live' && p.show(), end: (keep) => this.end(entityId, p, keep) };
  }

  copy(entityId: string, copy: number): MeshPaintPreview | null {
    const src = this.d.copySource(entityId);
    if (src === null || copy < 0 || copy >= src.count) return null;
    const local = copyMatrixOf(src.floats, copy);
    if (local === null) return null;
    const world = src.holder.matrixWorld.clone().multiply(local);
    // The stroke starts from the copy's paint as drawn (a held preview's included).
    const drawn = src.drawn;
    const first = copyPreview(src.root, drawn, copy, world);
    if (first === null) return null;
    first.dispose();
    const values = new Map(first.items.map((it) => [it.mesh, it.values]));
    const cur: { shown: ReturnType<typeof copyPreview> } = { shown: null };
    /** The copy's preview over `under` (the paint drawn when the stroke starts; 'stored': the set's stored paint). */
    const paintOf = (under: InstanceSetPaint | null | 'stored') => (template: THREE.Object3D): SetPaint | null => {
      const stored = under === 'stored' ? this.d.storedPaint(entityId, template) : null;
      const made = copyPreview(template, under === 'stored' ? (stored?.paint ?? null) : under, copy, world, values);
      cur.shown = made;
      if (made === null) {
        stored?.dispose();
        return null;
      }
      return { paint: made.paint, dispose: () => (made.dispose(), stored?.dispose()) };
    };
    const old = this.byEntity.get(entityId);
    if (!this.d.replaceSet(entityId, paintOf(drawn)) || cur.shown === null) return null;
    if (old !== undefined) old.life.finish();
    const life = new PreviewLife();
    const p: PaintPreviewRec = {
      life,
      apply: () => void this.d.replaceSet(entityId, paintOf('stored')),
      remove: () => void this.d.replaceSet(entityId),
      show: () => cur.shown?.show(),
    };
    this.byEntity.set(entityId, p);
    return { kind: 'meshes', meshes: [...values].map(([mesh, v]) => ({ mesh, values: v, points: first.items.find((it) => it.mesh === mesh)!.points })), show: () => life.state === 'live' && p.show(), end: (keep) => this.end(entityId, p, keep) };
  }
}
