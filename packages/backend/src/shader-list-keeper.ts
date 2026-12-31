/**
 * Keeps each game's list of shaders (`shaders.bin` in its folder) up to date while people work on it, so that a build
 * finds it ready: once a project was left alone for a while, a draft of its export is made and `tools/shader-list.mjs`
 * adds what is new in it. That runs as a program of its own that gives way to everything else on the machine.
 *
 * One project at a time, and none that is being played: both would only be in each other's way.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { join } from 'node:path';

import { VOXEL_FAR_CACHE_BUILDING_PROBLEM } from '@thirdlight/project-model';
import type { WorkspaceService } from '@thirdlight/workspace';

import type { BackendConfig } from './config';
import { browserEnv } from './headless';

/** The drafts, in the data folder. */
const DRAFTS = '.shader-lists';
const TOOL = 'tools/shader-list.mjs';
/** How much of what the tool says is kept: its last line, or what went wrong first. */
const SAID_MAX = 500;
/** How often the wait before another look doubles while a part of the game is still being built (a minute becomes an hour). */
const LATER_MOST = 6;

export interface ShaderListKeeperDeps {
  readonly config: Pick<BackendConfig, 'dataRoot' | 'engineRoot' | 'shaderLists' | 'headless'>;
  /** The revision of an open project, null for one that is not open. */
  readonly revision: (projectId: string) => number | null;
  /** The game's own folder: where its list belongs. */
  readonly gameDir: (projectId: string) => string | null;
  /** Whether the project is being played. */
  readonly playing: (projectId: string) => boolean;
  /** Exports the project as a draft into a folder of `root`; `link` puts a file that is on disk already into it. */
  readonly draft: (projectId: string, engineRoot: string, root: string, link: (from: string, to: string) => void) => Promise<{ ok: true; outputDir: string; warnings?: readonly { code: string }[] } | { ok: false; error: { message: string } }>;
  readonly log: (message: string) => void;
  /** Test seam: the program and its arguments. */
  readonly tool?: readonly string[];
}

export function createShaderListKeeper(deps: ShaderListKeeperDeps) {
  const { log } = deps;
  const { dataRoot, engineRoot, shaderLists } = deps.config;
  const on = shaderLists !== undefined && engineRoot !== undefined;
  const root = join(dataRoot, DRAFTS);
  /** What waits to be left alone, and the revision a list was last made for. */
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  const done = new Map<string, number>();
  /** Those whose last draft lacked what the server still builds: how many times. */
  const unbuilt = new Map<string, number>();
  let running: { projectId: string; child?: ChildProcess } | null = null;
  let closed = false;

  if (on) rmSync(root, { recursive: true, force: true }); // A draft that a server that was stopped left.

  const run = (child: ChildProcess): Promise<{ ok: boolean; said: string }> =>
    new Promise((ok) => {
      let [said, wrong] = ['', ''];
      child.stdout?.on('data', (part: Buffer) => void (said = `${said}${part.toString()}`.slice(-SAID_MAX)));
      child.stderr?.on('data', (part: Buffer) => void (wrong = `${wrong}${part.toString()}`.slice(0, SAID_MAX)));
      child.once('error', (e) => ok({ ok: false, said: e.message }));
      child.once('close', (code) => ok(code === 0 ? { ok: true, said: said.trim().split('\n').at(-1)! } : { ok: false, said: wrong.trim().split('\n')[0]! }));
    });

  const make = async (projectId: string, revision: number, keep: string, engine: string): Promise<void> => {
    mkdirSync(root, { recursive: true });
    const draft = await deps.draft(projectId, engine, root, (from, to) => symlinkSync(from, to));
    // Not every state of a game can be exported: one being worked on often lacks something. The next change tries again.
    if (!draft.ok) return void log(`shader list of "${projectId}": not looked at (${draft.error.message})`);
    if (closed) return;
    // A far field that is built later changes nothing in the project, so nothing would say that it is there.
    if (draft.warnings?.some((w) => w.code === VOXEL_FAR_CACHE_BUILDING_PROBLEM) === true) {
      done.delete(projectId);
      unbuilt.set(projectId, (unbuilt.get(projectId) ?? 0) + 1);
      return touched(projectId);
    }
    unbuilt.delete(projectId);
    const [program, ...args] = deps.tool ?? [process.execPath, join(engine, TOOL)];
    // A group of its own: its browsers end with it.
    const child = spawn(program!, [...args, join(root, draft.outputDir), '--keep', keep, '--at-once', '1'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: browserEnv(dataRoot, deps.config.headless?.libs, log) });
    running = { projectId, child };
    try {
      if (child.pid !== undefined) setPriority(child.pid, constants.priority.PRIORITY_LOW);
    } catch {
      // It has ended already, or this system has no such thing.
    }
    const { ok, said } = await run(child);
    if (closed) return;
    log(`shader list of "${projectId}" at revision ${revision}: ${ok ? said : `not finished: ${said}`}`);
  };

  const due = (projectId: string): void => {
    waiting.delete(projectId);
    if (closed || engineRoot === undefined) return;
    const revision = deps.revision(projectId);
    const keep = deps.gameDir(projectId);
    if (revision === null || keep === null || done.get(projectId) === revision) return;
    if (running !== null || deps.playing(projectId)) return touched(projectId);
    running = { projectId };
    done.set(projectId, revision);
    void make(projectId, revision, keep, engineRoot)
      .catch((e: unknown) => log(`shader list of "${projectId}": ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        running = null;
        rmSync(root, { recursive: true, force: true });
      });
  };

  /** Something of the project may be another: its list is looked at once nothing more comes for a while. */
  function touched(projectId: string): void {
    if (!on || closed) return;
    clearTimeout(waiting.get(projectId));
    const timer = setTimeout(() => due(projectId), shaderLists!.idleMs * 2 ** Math.min(LATER_MOST, unbuilt.get(projectId) ?? 0));
    timer.unref();
    waiting.set(projectId, timer);
  }

  return {
    touched,
    /** Whether the list may still lack something: its project waits to be looked at, or is being. */
    behind: (projectId: string): boolean => waiting.has(projectId) || running?.projectId === projectId,
    dispose(): void {
      closed = true;
      for (const timer of waiting.values()) clearTimeout(timer);
      waiting.clear();
      const pid = running?.child?.pid;
      if (pid !== undefined && running?.child?.exitCode === null) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          // It has just ended.
        }
      }
      if (on && existsSync(root)) rmSync(root, { recursive: true, force: true });
    },
  };
}

/** The keeper of this server's projects. */
export function shaderListsOf({ config, service, playing, draft }: { readonly service: WorkspaceService } & Pick<ShaderListKeeperDeps, 'config' | 'playing' | 'draft'>) {
  return createShaderListKeeper({
    config, playing, draft,
    revision: (projectId) => {
      const r = service.readCapturedV3(projectId);
      return r.ok ? r.read.revision : null;
    },
    gameDir: (projectId) => service.gameDir(projectId),
    log: (message) => void process.stderr.write(`thirdlight-backend: ${message}\n`),
  });
}
