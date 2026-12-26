/**
 * Scripts that name an asset or a sprite sheet which is not loadable.
 *
 * A build ships what scenes reference, what scripts' asset fields start with
 * and what has an address or a label. A script that names one by its id in a
 * string literal (`ctx.audio.play("door-open")`,
 * `ctx.sprite(id).setSheet("cape")`) gets it only if one of those holds, so
 * the project's Problems say which scripts name which that have none (Unity's
 * Addressables load only addressable assets by key).
 *
 * Checked when the project loads and after a change that can change the
 * answer (a script or library published, an item's labels or address, an
 * item added or removed); a script's literals are kept by its source
 * digest, so a check reads only scripts that changed. One Problem line says
 * them all; it is written anew when the set of such items changes, and
 * withdrawn when none is left.
 */
import { scriptNamedItems, type ScriptNamedItem, type WorkspaceService } from '@thirdlight/workspace';

import { IMPORT_CHANGES } from './asset-changes';

/** The change types that can change which items scripts name or which are loadable. */
const RELEVANT = new Set(['publishBehavior', 'setScriptLibrary', 'setScriptLibraries', 'setLabels', 'setAddress', ...IMPORT_CHANGES, 'removeAsset', 'importResources', 'setSpriteSheet', 'deleteResources']);

const SCRIPT_NAMES_UNLOADABLE = 'script_names_unloadable_asset';

/** Items named in one Problem line (the count says how many). */
const NAMED_PER_LINE = 6;

type ScriptNameRow = Pick<ScriptNamedItem, 'id' | 'kind' | 'scripts'>;

export interface ScriptNameChecker {
  /** Check now (logging a changed, non-empty set); null: the project cannot be read. */
  check(projectId: string): ScriptNameRow[] | null;
  /** The project loaded: check it unless it was checked. */
  loaded(projectId: string): void;
  /** Forgets what it recorded for the project (its log was cleared): its next check records what still holds. */
  forget(projectId: string): void;
  /** After an applied change: check soon when the change can matter. */
  changed(projectId: string, change: unknown): void;
}

export function scriptNameProblemLine(rows: readonly ScriptNameRow[]): string {
  const shown = rows.slice(0, NAMED_PER_LINE).map((r) => `"${r.id}" (${r.scripts[0]}${r.scripts.length > 1 ? ` and ${r.scripts.length - 1} more` : ''})`);
  const sheets = rows.filter((r) => r.kind === 'spritesheet').length;
  const [one, many] = sheets === 0 ? ['an asset', 'assets'] : sheets === rows.length ? ['a sprite sheet', 'sprite sheets'] : ['', 'assets and sprite sheets'];
  const what = rows.length === 1 ? `A script names ${one} that isn't loadable` : `Scripts name ${rows.length} ${many} that aren't loadable`;
  return `${what}: ${shown.join(', ')}${rows.length > NAMED_PER_LINE ? ', …' : ''}. Give it an address or a label (Inspector, project window, or setLabels/setAddress), or an asset field of the script; a build ships it only when a scene or such a field references it or it is loadable.`;
}

export function createScriptNameChecker(deps: {
  service: Pick<WorkspaceService, 'readCapturedV3' | 'readSourceBlob'>;
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
  logStartup: (line: string) => void;
  closed: () => boolean;
}): ScriptNameChecker {
  /** Per project: the items last found, and the line that said so (null: none was needed). */
  const last = new Map<string, { readonly key: string; readonly line: string | null }>();
  const literals = new Map<string, Map<string, Set<string>>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const check = (projectId: string): ScriptNameRow[] | null => {
    const captured = deps.service.readCapturedV3(projectId);
    if (!captured.ok) return null;
    const cache = literals.get(projectId) ?? new Map<string, Set<string>>();
    literals.set(projectId, cache);
    const read = (digest: string): Uint8Array | null => {
      const r = deps.service.readSourceBlob(projectId, { digest });
      return r.ok ? r.bytes : null;
    };
    const rows = scriptNamedItems(read, captured.read.content as Parameters<typeof scriptNamedItems>[1], cache)
      .filter((n) => !n.loadable && !n.inField)
      .map(({ id, kind, scripts }) => ({ id, kind, scripts }));
    const key = JSON.stringify(rows);
    const before = last.get(projectId);
    if (before?.key !== key) {
      const line = rows.length > 0 ? scriptNameProblemLine(rows) : null;
      last.set(projectId, { key, line });
      if (before !== undefined && before.line !== null) deps.withdrawProblem(projectId, SCRIPT_NAMES_UNLOADABLE, before.line);
      if (line !== null) deps.recordProblem(projectId, SCRIPT_NAMES_UNLOADABLE, line);
    }
    return rows;
  };
  const safeCheck = (projectId: string): void => {
    try {
      check(projectId);
    } catch (e) {
      deps.logStartup(`script name check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return {
    forget(projectId) {
      last.delete(projectId);
    },
    check,
    loaded(projectId) {
      if (!last.has(projectId)) safeCheck(projectId);
    },
    changed(projectId, change) {
      const type = (change as { type?: unknown } | null)?.type;
      if (typeof type !== 'string' || !RELEVANT.has(type) || deps.closed() || timers.has(projectId)) return;
      const t = setTimeout(() => {
        timers.delete(projectId);
        if (!deps.closed()) safeCheck(projectId);
      }, 25);
      (t as { unref?: () => void }).unref?.();
      timers.set(projectId, t);
    },
  };
}
