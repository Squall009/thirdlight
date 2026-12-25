/**
 * What this browser remembers of the Scene view, per project: where it
 * stood, so a reload comes back to the same place, and the speed it flies
 * at. Never part of the project.
 */
import type { ViewPose } from '../viewport/view-framing';

/** How long the view stands still before its place is kept (ms): a drag or a flight writes once, at its end. */
export const KEEP_VIEW_AFTER_MS = 400;

interface Kept {
  position?: ViewPose['position'];
  target?: ViewPose['target'];
  flySpeed?: number;
}

const isPlace = (v: unknown): v is ViewPose['position'] => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));

export class ViewMemory {
  private kept: Kept;
  private readonly key: string;
  private waiting: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null,
    projectId: string,
    private readonly speeds: { readonly min: number; readonly max: number; readonly default: number },
  ) {
    this.key = `thirdlight.view.${projectId}`;
    this.kept = this.read();
  }

  /** Where the view stood in this project (null: it was never opened here). */
  view(): ViewPose | null {
    const { position, target } = this.kept;
    return position === undefined || target === undefined ? null : { position, target };
  }

  /** The view moved: kept once it stands (`keepNow` sooner). */
  moved(pose: ViewPose): void {
    this.kept = { ...this.kept, position: pose.position, target: pose.target };
    if (this.waiting !== null) clearTimeout(this.waiting);
    this.waiting = setTimeout(() => this.keepNow(), KEEP_VIEW_AFTER_MS);
  }

  /** Metres per second. */
  flySpeed(): number {
    return this.kept.flySpeed ?? this.speeds.default;
  }

  setFlySpeed(metresPerSecond: number): void {
    this.kept = { ...this.kept, flySpeed: metresPerSecond };
    this.write();
  }

  /** The page goes: what the view did last is kept at once. */
  keepNow(): void {
    if (this.waiting === null) return;
    clearTimeout(this.waiting);
    this.waiting = null;
    this.write();
  }

  private read(): Kept {
    let raw: unknown = null;
    try {
      raw = JSON.parse(this.storage?.getItem(this.key) ?? 'null');
    } catch {
      // Storage blocked or its text damaged: the view opens as it does the first time.
    }
    if (typeof raw !== 'object' || raw === null) return {};
    const { position, target, flySpeed } = raw as Record<keyof Kept, unknown>;
    const { min, max } = this.speeds;
    return {
      ...(isPlace(position) && isPlace(target) && Math.hypot(position[0] - target[0], position[1] - target[1], position[2] - target[2]) > 0 ? { position, target } : {}),
      ...(typeof flySpeed === 'number' && flySpeed >= min && flySpeed <= max ? { flySpeed } : {}),
    };
  }

  private write(): void {
    try {
      this.storage?.setItem(this.key, JSON.stringify(this.kept));
    } catch {
      // No storage: it holds for this page.
    }
  }
}
