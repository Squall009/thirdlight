/**
 * The plays a backend held when its run ended, so a client asking about one
 * after a restart is told the play was lost to the restart (`play_ended`,
 * reason `backend_restart`) instead of that no such play exists. Play
 * records live in memory only; the ids of the live ones are written to a
 * small file in the backend's data folder each time a play starts, is
 * presented or ends, so the file says what was live however the run ended
 * (a stop, a crash or a kill). The next run reads it once at start and
 * empties it. It is the backend's own run-time state, never a project's.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENDED_PLAY_RETENTION_MS, ENDED_PLAYS_KEPT } from './play';

/** The file in the backend's data folder that lists the plays live now. */
export const LIVE_PLAYS_FILE = '.live-plays.json';

/** A live play as the file keeps it. */
export interface LivePlayRow {
  readonly playSessionId: string;
  readonly projectId: string;
  readonly presented: boolean;
}

/** How a play lost to a restart ended (the `ended` of its `play_ended` answer). */
export interface RestartEnd {
  readonly reason: 'backend_restart';
  readonly presented: boolean;
  /** When this backend started (ISO): the play ended at or before it. */
  readonly at: string;
}

export interface PlaysLostToRestart {
  /** The end of a play the last run held live (null: not one, another project's, or kept past the hour). */
  lost(projectId: string, playSessionId: string): RestartEnd | null;
  /** The plays live now: the file says so from here on. */
  live(rows: readonly LivePlayRow[]): void;
  /** How many plays the last run held live when it ended. */
  readonly count: number;
}

const PLAY_ID = /^play-[0-9a-f]{32}$/;

function readRows(file: string): LivePlayRow[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // No file (a first start, or no play ever ran) or a torn one: nothing to answer for.
    return [];
  }
  const plays = (parsed as { plays?: unknown } | null)?.plays;
  if (!Array.isArray(plays)) return [];
  return plays
    .filter((r): r is LivePlayRow => typeof r === 'object' && r !== null && PLAY_ID.test(String((r as LivePlayRow).playSessionId)) && typeof (r as LivePlayRow).projectId === 'string')
    .slice(-ENDED_PLAYS_KEPT)
    .map((r) => ({ playSessionId: r.playSessionId, projectId: r.projectId, presented: r.presented === true }));
}

/**
 * Reads what the last run held live from `<dataRoot>/.live-plays.json` and
 * empties the file; the lost plays answer for an hour after this start, as
 * an ended play's record does.
 */
export function playsLostToRestart(dataRoot: string, nowMs: () => number, log: (message: string) => void): PlaysLostToRestart {
  const file = join(dataRoot, LIVE_PLAYS_FILE);
  const startedAt = nowMs();
  const previous = new Map(readRows(file).map((r) => [r.playSessionId, r]));
  const write = (rows: readonly LivePlayRow[]): void => {
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify({ plays: rows }));
      renameSync(`${file}.tmp`, file);
    } catch (e) {
      log(`live plays not written (${e instanceof Error ? e.message : String(e)}): a restart will not name them`);
    }
  };
  write([]);
  if (previous.size > 0) log(`${previous.size} play${previous.size === 1 ? '' : 's'} were live when the last run ended: answered play_ended (backend_restart) for an hour`);
  return {
    count: previous.size,
    lost: (projectId, playSessionId) => {
      const r = previous.get(playSessionId);
      if (r === undefined || r.projectId !== projectId || nowMs() - startedAt > ENDED_PLAY_RETENTION_MS) return null;
      return { reason: 'backend_restart', presented: r.presented, at: new Date(startedAt).toISOString() };
    },
    live: write,
  };
}
