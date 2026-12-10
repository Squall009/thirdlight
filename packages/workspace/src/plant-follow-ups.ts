/**
 * The large plants' tiles of a step, made after the step answers. A step
 * (a project command, a stroke, a plant override, an undo or redo of any)
 * writes its own records, voxels and overlay cells and answers; the tiles
 * whose inputs it changed (plant-commands.ts) are made next, in the
 * background, and then the plants' cells are written into the prop overlays
 * on the project's undo line (`UndoTimeline.followUp`), in turn with the
 * steps.
 *
 * The tiles belong to the step that caused them: they are not a step of
 * their own (a tile follows from the records and the ground, so an undo of
 * the step makes its tiles again from what it put back). A newer step that
 * comes while a step's tiles are being made (an undo of it, or any other)
 * stops them before the next tile is written; what was left of them is made
 * with the newer step's own, once, from the project as it then stands. So
 * after an undo nothing of the undone step's tiles is left, and a tile is
 * never written from inputs a newer step has changed.
 *
 * The overlay's plant cells are written from the plants its last write held
 * (kept across a stop: the tiles a stopped run wrote are in the next write).
 */
import type { PlantFollow, PlantReport, PlantStep } from './plant-commands';
import type { ProjectRecords } from './prop-commands';
import type { UndoTimeline } from './undo-timeline';
import type { VoxelCommandApplied } from './voxel-worlds';

/** Where a project's follow-ups stand (`queryProject`'s `followUps.plants`, what a client waits on). */
export interface PlantFollowState {
  /** Steps whose tiles are still to be made. */
  readonly pending: number;
  /** Runs that made every tile due and wrote the overlay. */
  readonly finished: number;
  /** Runs a newer step stopped (their steps' tiles made with the newer one's). */
  readonly stopped: number;
  /** The last finished run's reports (a world each). */
  readonly reports: readonly PlantReport[];
  /** The last run's failure (absent: none). */
  readonly failed?: string;
}

interface Line {
  /** Moves at every step that changed something: a run started before it writes nothing more. */
  gen: number;
  /** Steps under way: no tile is written meanwhile. */
  active: number;
  /** Runs waiting for the steps under way to end. */
  waiters: Array<() => void>;
  running: boolean;
  steps: PlantStep[];
  /** The plants the overlays were last written with (null: as the files hold them, nothing pending). */
  overlay: ProjectRecords['plants'] | null;
  run: Promise<void>;
  finished: number;
  stopped: number;
  reports: readonly PlantReport[];
  failed: string | null;
  /** The next run, once begun, waits here before it reads the project (`holdNextRun`); null: none held. */
  held: { readonly begun: () => void; readonly gate: Promise<void> } | null;
}

export interface PlantFollowUpsDeps {
  readonly plants: PlantFollow;
  readonly timeline: Pick<UndoTimeline, 'followUp'>;
  /** The project's records with its worlds' plants as their files hold them (null: not open). */
  readonly read: (projectId: string) => ProjectRecords | null;
  /** The prop overlays written from `before` to `after`; answers the writes (null: refused or nothing written). */
  readonly writeProps: (projectId: string, before: ProjectRecords, after: ProjectRecords) => Promise<readonly VoxelCommandApplied[] | null>;
  /** The overlay writes of a run, for the editor's feed. */
  readonly landed?: (projectId: string, voxels: readonly VoxelCommandApplied[]) => void;
}

export class PlantFollowUps {
  private readonly lines = new Map<string, Line>();

  constructor(private readonly d: PlantFollowUpsDeps) {}

  private line(projectId: string): Line {
    let l = this.lines.get(projectId);
    if (l === undefined) this.lines.set(projectId, (l = { gen: 0, active: 0, waiters: [], running: false, steps: [], overlay: null, run: Promise.resolve(), finished: 0, stopped: 0, reports: [], failed: null, held: null }));
    return l;
  }

  /** A step starts: no tile is written until it ends. Called at once, before the step reads anything. */
  begin(projectId: string): void {
    this.line(projectId).active++;
  }

  /**
   * A step ended. `changed`: it wrote something (a step that changed nothing a tile reads, a camera moved, lets a
   * run go on where it paused); `step`: the tiles it made due. A change stops the run under way; once no step is
   * under way, the tiles due are made.
   */
  end(projectId: string, changed: boolean, step?: PlantStep): void {
    const l = this.line(projectId);
    l.active = Math.max(0, l.active - 1);
    if (changed) l.gen++;
    if (step !== undefined) {
      // The overlay holds the plants as the files hold them now: every earlier run wrote its cells, or is pending too.
      if (l.steps.length === 0) l.overlay = this.d.read(projectId)?.plants ?? new Map();
      l.steps.push(step);
    }
    if (l.active > 0) return;
    for (const w of l.waiters.splice(0)) w();
    if (l.steps.length > 0 && (changed || !l.running)) this.start(projectId, l);
  }

  /** Resolves once no tile is due (what a client or test waits on). */
  async idle(projectId: string): Promise<PlantFollowState> {
    const l = this.line(projectId);
    for (;;) {
      const run = l.run;
      await run;
      if (run === l.run && (l.steps.length === 0 || l.active > 0)) return this.state(projectId);
    }
  }

  state(projectId: string): PlantFollowState {
    const l = this.line(projectId);
    return { pending: l.steps.length, finished: l.finished, stopped: l.stopped, reports: l.reports, ...(l.failed !== null ? { failed: l.failed } : {}) };
  }

  /**
   * Holds the project's next run once it has begun, before it reads anything: `begun` resolves when it is there, and
   * it goes on at `release`. A caller (a test) lands a step while the tiles are being made, by the steps' own path.
   */
  holdNextRun(projectId: string): { readonly begun: Promise<void>; readonly release: () => void } {
    const l = this.line(projectId);
    let begun!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((ok) => (begun = ok));
    l.held = { begun, gate: new Promise<void>((ok) => (release = ok)) };
    return { begun: reached, release };
  }

  private start(projectId: string, l: Line): void {
    const gen = l.gen;
    l.run = l.run.then(async () => {
      // `keep` is asked in the same turn as each write; `wait` holds a run while a step is under way.
      const keep = (): boolean => l.gen === gen && l.active === 0;
      const wait = (): Promise<void> => (l.active === 0 ? Promise.resolve() : new Promise<void>((ok) => l.waiters.push(ok)));
      if (l.gen !== gen || l.steps.length === 0) return;
      const steps = [...l.steps];
      l.running = true;
      try {
        await wait();
        const held = l.held;
        if (held !== null) {
          l.held = null;
          held.begun();
          await held.gate;
        }
        const now = this.d.read(projectId);
        if (now === null) {
          l.steps = [];
          l.overlay = null;
          return;
        }
        const reports = await this.d.plants.regenerate(projectId, steps, now, { keep, wait });
        // The overlay is written on the undo line; a step under way there first: tried again once it ended.
        let wrote: ProjectRecords['plants'] | null | 'busy' = 'busy';
        while (wrote === 'busy') {
          await wait();
          if (l.gen !== gen) break;
          wrote = await this.d.timeline.followUp(projectId, async () => {
            if (l.gen !== gen) return null;
            if (l.active > 0) return 'busy' as const;
            const after = this.d.read(projectId);
            if (after === null) return new Map();
            const voxels = await this.d.writeProps(projectId, { ...after, plants: l.overlay ?? new Map() }, after);
            if (voxels !== null && voxels.length > 0) this.d.landed?.(projectId, voxels);
            return after.plants ?? new Map();
          });
        }
        if (wrote === null || wrote === 'busy') {
          l.stopped++;
          return;
        }
        // Steps that came while the overlay was written are made by the next run, from the plants it wrote.
        l.steps = l.steps.filter((s) => !steps.includes(s));
        l.overlay = l.steps.length === 0 ? null : wrote;
        l.finished++;
        l.reports = reports;
        l.failed = null;
      } catch (e) {
        // A tile job that failed: the steps are let go (a later step makes their tiles again), the failure kept.
        l.steps = l.steps.filter((s) => !steps.includes(s));
        if (l.steps.length === 0) l.overlay = null;
        l.failed = e instanceof Error ? e.message : String(e);
      } finally {
        l.running = false;
      }
    });
  }
}
