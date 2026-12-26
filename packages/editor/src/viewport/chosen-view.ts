/**
 * The chosen objects in the Scene view: the outlines round them, which of
 * them the gizmo moves, and what a box dragged on the screen holds.
 *
 * Browser-only (three.js).
 */
import type { SceneAdapter } from '@thirdlight/three-adapter';
import type * as THREE from 'three';
import type { PlaneAxis } from '@thirdlight/project-model';
import { transformFreedom } from '@thirdlight/project-model/transform-freedom';
import type { EffectiveEntityFlags } from '../session/hierarchy';
import type { ProjectedEntity } from '../session/projection';
import { gizmoPlaneAxis } from '../session/scene-planes';
import { movedObjects, NOTHING_SELECTED, type BoxContents, type Selection } from '../session/scene-pick';
import { boxContents, ScreenRegion } from './box-contents';
import type { HelperOverlay } from './helper-overlay';
import type { SceneQueries } from './scene-queries';
import type { ClientBox } from './screen-box';
import type { GizmoMode } from './selection-gizmo';
import { SelectionOutline } from './selection-outline';
import type { ViewIsolationState } from './view-isolation';

export interface ChosenViewHost {
  readonly adapter: () => SceneAdapter;
  readonly root: () => HTMLElement;
  readonly camera: THREE.PerspectiveCamera;
  /** The view's own drawing, which the outlines hang on. */
  readonly overlay: THREE.Object3D;
  readonly synced: ReadonlyMap<string, ProjectedEntity>;
  readonly projected: () => readonly ProjectedEntity[];
  readonly flags: () => ReadonlyMap<string, EffectiveEntityFlags>;
  readonly isolation: ViewIsolationState;
  readonly queries: () => SceneQueries;
  readonly planes: () => HelperOverlay['planes'];
  /** The objects whose icon the view shows. */
  readonly shownIcons: () => Iterable<string>;
  /** The box round a structure object's cells where they stand: it draws nothing itself. */
  readonly structureBox: (id: string) => THREE.Box3 | null;
  /** The object is held in a camera's view, which places it. */
  readonly inView: (id: string) => boolean;
}

export class ChosenView {
  /** The chosen objects; the primary is the one the handles, the previews and the Inspector are on. */
  selection: Selection = NOTHING_SELECTED;
  readonly outline: SelectionOutline;

  constructor(private readonly host: ChosenViewHost) {
    this.outline = new SelectionOutline(host.overlay);
  }

  /** The chosen objects a drag of the gizmo moves, first the one it stands on, and the plane it keeps to. */
  moved(mode: GizmoMode): { ids: string[]; lock: PlaneAxis | null } {
    const { synced, flags, planes, inView } = this.host;
    const { primary } = this.selection;
    const heldLeads = primary !== null && inView(primary);
    // What is held in a view has its place there: it is moved alone, and stays when others are.
    const withIt = (id: string): boolean => (heldLeads ? id === primary : !inView(id));
    // No gizmo on a folder (no transform) or a locked entity; one that can turn or scale leads those that cannot.
    const canMove = (id: string): boolean => synced.has(id) && synced.get(id)!.kind !== 'folder' && flags().get(id)?.locked !== true && withIt(id);
    const canLead = (id: string): boolean => {
      const free = transformFreedom(synced.get(id)!.components);
      return mode === 'rotate' ? free.turn !== 'none' : mode === 'scale' ? free.scale !== 'none' : true;
    };
    const ids = movedObjects(this.selection, (id) => synced.get(id)?.parentId ?? null, canMove, canLead);
    // A body on a plane (its own, or its scene's default) is moved in the plane and turned about its normal only; one among several holds them all to it.
    let lock: PlaneAxis | null = null;
    for (const id of ids) lock ??= gizmoPlaneAxis(synced.get(id), planes());
    return { ids, lock };
  }

  /** Draw the outlines round what the chosen objects draw (a box, a model, an instance set). */
  drawOutlines(): void {
    const { flags, isolation, queries, root, structureBox } = this.host;
    const { ids, primary } = this.selection;
    const shown = isolation.active ? [] : ids.filter((id) => flags().get(id)?.active !== false);
    const drawn = queries().boxesOf(shown);
    const boxOf = (id: string): THREE.Box3 | undefined => structureBox(id) ?? drawn.get(id);
    const own = primary !== null && shown.includes(primary) ? boxOf(primary) : undefined;
    this.outline.update(root(), primary, own ?? null, shown.flatMap((id) => (id === primary ? [] : (boxOf(id) ?? []))));
  }

  /** What a box on the page holds of the objects a click could pick. A voxel world is the ground the others stand on: only a click chooses it. */
  contentsOf(box: ClientBox): BoxContents {
    const { adapter, camera, projected, root, shownIcons, structureBox } = this.host;
    const queries = this.host.queries();
    adapter().sync?.();
    const ids = new Set(projected().flatMap((e) => (e.components['voxelWorld'] === undefined && queries.pickable(e.id) ? [e.id] : [])));
    const standing = <T,>(of: Iterable<string>, at: (id: string) => T | null): (readonly [string, T])[] =>
      [...of].flatMap((id) => {
        const where = ids.has(id) ? at(id) : null;
        return where === null ? [] : [[id, where] as const];
      });
    return boxContents(new ScreenRegion(camera, root().getBoundingClientRect(), box), { drawn: queries.drawnBy(ids), cells: standing(ids, structureBox), icons: standing(shownIcons(), (id) => queries.worldOf(id)) });
  }
}
