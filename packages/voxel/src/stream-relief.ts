/**
 * The streamer's relief (relief-settings.ts): while a world asks for any,
 * every level-0 section also derives its relief patches; turning it on
 * derives the resident sections once more for them, turning it off leaves
 * what is held (the draws take none). Moving derives nothing.
 */
import { checkReliefSettings, NO_RELIEF, type ReliefSettings } from './relief-settings';

/** What the draws are told of a world's relief when it changes ({@link ReliefSettings}). */
export interface ReliefEvent extends ReliefSettings {
  readonly type: 'relief';
}

export class StreamRelief {
  private now: ReliefSettings = NO_RELIEF;
  /** What the draws were last told. */
  private told: ReliefSettings = NO_RELIEF;

  constructor(
    /** Derives the resident level-0 sections without patches again. */
    private readonly rederive: () => void,
  ) {}

  /** The world's relief now. */
  get settings(): ReliefSettings {
    return this.now;
  }

  /** Whether level-0 sections derive their patches. */
  get on(): boolean {
    return this.now.n > 0 && this.now.radius > 0;
  }

  /** A world's relief from now on; true when it differs. */
  set(s: ReliefSettings): boolean {
    checkReliefSettings(s);
    if (s.n === this.now.n && s.radius === this.now.radius) return false;
    const was = this.on;
    this.now = { n: s.n, radius: s.radius };
    if (this.on && !was) this.rederive();
    return true;
  }

  /** What the draws have not been told yet (null: nothing). */
  news(): ReliefEvent | null {
    if (this.told === this.now) return null;
    this.told = this.now;
    return { type: 'relief', ...this.now };
  }
}
