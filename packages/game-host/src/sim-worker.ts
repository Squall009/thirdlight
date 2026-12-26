/**
 * The simulation worker — the game's deterministic simulation
 * (runtime + physics + gameplay blocks + animators + timers, spawns, effect
 * and audio requests + the project's scripts) composed by the same
 * `composeGameRuntime` as the in-page host, driven by the page's frames.
 *
 * Environment-agnostic: it talks through a `SimEndpoint` (a browser worker's
 * `self`, a Node worker_threads `parentPort`) and gets its two platform
 * pieces injected — the physics port factory (physics-rapier; the Rapier WASM
 * comes inside the worker bundle) and the module importer for the compiled
 * scripts. It never touches the DOM, audio or storage; the scripts' network
 * connections (`ctx.net`) have their sockets here, beside the simulation.
 *
 * One frame: the page sends `tick` (its clock and one input sample); the
 * worker runs the runtime's frame (`tick(now)`: the fixed steps the time
 * allows, exactly as the page's runtime would), hands out its scene-load
 * requests, and answers with the frame's state (sim-state.ts). Commands
 * (pause, scene loads, UI events, the camera viewport) arrive
 * between frames, in order, and apply at the next step boundary — the same
 * boundary they reach in single-thread mode.
 */
import { createRecordedActionSource, DEFAULT_FIXED_STEP_HZ, fixedStepHzOf, hiddenStepHzOf, type ActionSource, type FloorTimers, type PhysicsPort3D, type Runtime, type SimulationModuleSpec, type VoxelWorldPorts } from '@thirdlight/runtime';
import { residentBytes, threadProfiler } from '@thirdlight/shared';
import { chunkDrawBatchTransfer, livePoolQueues, pageVoxelWorkers, poolWorkersEnded, type ShippedVoxelWorld } from '@thirdlight/voxel';
import { composeGameRuntime, linkBehaviorModules } from './host';
import { PlayDebugger, type DebugRequest, type DebugRuntime } from './play-debug';
import { RelayActionSource } from './relay-input';
import { RunProbe, runNowOf } from './run-probe';
import { hitUiTargets, type UiHitTarget } from './ui-hit';
import { FrameEncoder } from './sim-state';
import { PHYSICS_MEMORY_CAP_BYTES, type FrameState, type MainToWorker, type SimCommand, type SimEndpoint, type SimInitMessage, type SimQuery, type WorkerToMain } from './sim-protocol';
import { stepDigest } from './step-digest';
import { NetHost, recordedTransport, type NetTransport } from './net-host';
import { linkTransport, type LinkClock } from './net-link';
import { hostingOver, onlineSetupOf } from './online-wire';
import { socketTransport } from './net-socket';
import { TickInputSource } from './tick-input';
import { applySimCommand } from './sim-worker-commands';
import { createHiddenDriver, type HiddenDriver } from './sim-hidden';
import { gridPlacementsOf, presentVoxelWorlds, type FollowedVoxelPorts, type VoxelPresentation, type VoxelStreamsReport } from './voxel-play';

/** The tick's work outside the runtime's steps: the frame's state for the page, and the scene requests handed out. */
const STATE_SPAN = threadProfiler.span('frame state encoded', 'other');
const SCENE_REQUESTS_SPAN = threadProfiler.span('scene requests', 'other');

/** The streaming work a tick does after its answer (ms, about): with the steps it leaves a 60 Hz frame room before the next tick. */
const STREAM_AFTER_MS = 6;
/** The longest a tick may be slowed by a debugging delay. */
const MAX_TICK_DELAY_MS = 1000;

/** Keep the worker's thread busy (a slow step, not a sleep: the worker answers nothing meanwhile). */
function busyFor(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // spin
  }
}

/** The platform pieces a worker entry injects. */
export interface SimWorkerDeps {
  /** Import one compiled script module by URL. */
  importModule(url: string): Promise<unknown>;
  /**
   * The simulation module specs the worker entry provides
   * (keyed by manifest module id, in dependency order); the manifest's
   * `modules` pick from them. The entry imports only what its build ships.
   */
  moduleSpecs?: readonly SimulationModuleSpec[];
  /**
   * The physics backend, loaded on first use (a browser worker entry loads
   * the separate `physics-3d.js`, so a game without physics never fetches it).
   */
  loadPhysics3D?(): Promise<{
    createPhysicsPort3D(config: never): Promise<{ ok: true; port: unknown } | { ok: false; error: { code: string; message?: string } }>;
    physicsMemoryBytes3D?(): number | null;
  }>;
  /**
   * How the play's voxel worlds are opened from the root the page names, with the worlds an export ships (absent: they
   * stream nothing); `streams` is told the worlds they stream (Play's ports follow the edits made meanwhile).
   */
  voxelPorts?(root: string, worlds: readonly ShippedVoxelWorld[], streams: VoxelStreamsReport): FollowedVoxelPorts;
  /** How the scripts' connections reach their servers (absent: this thread's sockets; null: no network). */
  netTransport?: NetTransport | null;
  /** Tests: the link conditioner's clock and timers (absent: this thread's). */
  linkClock?: LinkClock;
  /** Tests: the worker's clock (seconds) and timers, driving the hidden page's frames by hand (absent: this thread's). */
  clock?: () => number;
  floorTimers?: FloorTimers;
}

/** Run the simulation worker on this endpoint (call once, at the worker's start). */
/** The network clock (ms) of a worker with an injected clock (seconds; tests), else the host's own. */
function workerNetClock(clock: (() => number) | undefined): (() => number) | undefined {
  return clock === undefined ? undefined : () => clock() * 1000;
}

export function runSimWorker(endpoint: SimEndpoint, deps: SimWorkerDeps): void {
  // This worker's spans are the simulation's thread in a profile.
  threadProfiler.thread = 'sim';
  const post = (m: WorkerToMain, transfer?: readonly unknown[]): void => endpoint.post(m, transfer);
  let runtime: Runtime | null = null;
  let physics: PhysicsPort3D | null = null;
  let tickInput: TickInputSource | null = null;
  let relay: RelayActionSource | null = null;
  let probe: RunProbe | null = null;
  /** The page's UI hit targets (sent while an input exercise runs). */
  let uiTargets: readonly UiHitTarget[] = [];
  let encoder: FrameEncoder | null = null;
  let debug: PlayDebugger | null = null;
  let stepHz = DEFAULT_FIXED_STEP_HZ;
  let memoryCap = PHYSICS_MEMORY_CAP_BYTES;
  /** The loaded backend's memory probe. */
  let memoryProbe: (() => number | null) | undefined;
  let unregisterPhysics: (() => void) | undefined;
  let memoryStopped = false;
  let hidden: HiddenDriver | null = null;
  let digestOn = false;
  let digests: string[] = [];
  let debugWatcher: ((stepIndex: number) => boolean) | null = null;
  let phase: 'idle' | 'starting' | 'ready' | 'disposed' = 'idle';
  /** The voxel worlds' draws on their way to the page. */
  let voxels: VoxelPresentation | null = null;
  /** The scenes' own winds the page sent (its looks' as read; see SceneWinds). */
  const sceneWinds = new Map<string, unknown>();
  /** The voxel worlds' streaming work, run once a tick's answer is out (`afterAnswer`). */
  let streamWork: ((ms: number) => void) | null = null;
  const waiting: MainToWorker[] = [];

  const installWatcher = (): void => {
    const rt = runtime;
    if (rt === null) return;
    if (!digestOn && debugWatcher === null) {
      rt.setStepWatcher?.(null);
      return;
    }
    rt.setStepWatcher?.((stepIndex) => {
      if (digestOn) digests.push(stepDigest(rt));
      return debugWatcher !== null ? debugWatcher(stepIndex) : false;
    });
  };

  const debuggerOf = (): PlayDebugger | null => {
    const rt = runtime;
    if (rt === null) return null;
    if (debug === null) {
      // The debugger arms its breakpoints through this runtime view: its
      // watcher shares the step hook with the digest.
      const view: DebugRuntime = {
        get debugHeld() {
          return rt.debugHeld;
        },
        setDebugHold: (h) => rt.setDebugHold?.(h),
        debugStep: () => rt.debugStep?.(),
        setStepWatcher: (w) => {
          debugWatcher = w;
          installWatcher();
        },
        behaviorDebug: (f) => rt.behaviorDebug?.(f) ?? [],
        getDiagnostics: () => rt.getDiagnostics(),
      };
      debug = new PlayDebugger(view, Math.max(1, Math.round(stepHz / 2)));
    }
    return debug;
  };

  const memoryNow = (): number | null => {
    try {
      return memoryProbe?.() ?? null;
    } catch {
      return null;
    }
  };

  const sendFrame = (seq: number, tickError?: FrameState['tickError']): void => {
    if (runtime === null || encoder === null) return;
    const memory = memoryNow();
    if (memory !== null && memory > memoryCap && !memoryStopped) {
      // A physics memory past the cap stops the simulation (it never grows without bound).
      memoryStopped = true;
      runtime.stop();
      tickError = { code: 'physics_memory_limit', message: `the physics memory grew to ${Math.round(memory / 1048576)} MiB, past the ${Math.round(memoryCap / 1048576)} MiB limit: the simulation stopped`, ended: true };
      post({ t: 'log', level: 'error', message: `[sim-worker] ${tickError.message}` });
    }
    const out = digests;
    digests = [];
    threadProfiler.begin(STATE_SPAN);
    const { state, transfer } = encoder.encode(runtime, seq, { digests: out, ...(tickError !== undefined ? { tickError } : {}), memoryBytes: memory });
    threadProfiler.end(STATE_SPAN);
    // The tick's profiler frame (and the job workers' answers since the last) rides on the frame the page waits for.
    threadProfiler.endFrame();
    const profile = threadProfiler.pack();
    const queues = livePoolQueues();
    // This thread's resident bytes by budget (the voxel streamers', physics), for the page's memory report.
    const resident = residentBytes.read();
    post({ t: 'frame', state, resident, ...(profile !== null ? { profile } : {}), ...(queues !== null ? { queues } : {}) }, profile !== null ? [...transfer, profile.data.buffer as ArrayBuffer] : transfer);
  };

  /**
   * What a tick leaves for after its answer: the page draws the answer on its next frame, and one that comes a frame
   * late stands the view still for that frame. The diagnostics' tick streams nothing (the next one does).
   */
  const afterAnswer = (rt: Runtime): void => {
    if (encoder?.gatherDiagnostics(rt) !== true) streamWork?.(STREAM_AFTER_MS);
  };

  const init = async (m: SimInitMessage): Promise<void> => {
    phase = 'starting';
    stepHz = fixedStepHzOf(m.settings);
    memoryCap = typeof m.memoryCapBytes === 'number' && m.memoryCapBytes > 0 ? m.memoryCapBytes : PHYSICS_MEMORY_CAP_BYTES;
    try {
      let port: PhysicsPort3D | undefined;
      if (m.physics !== null && m.physics !== undefined) {
        if (deps.loadPhysics3D === undefined) {
          post({ t: 'failed', error: { code: 'physics_init_failed', message: 'physics init failed: this worker has no physics backend' } });
          phase = 'idle';
          return;
        }
        const backend = await deps.loadPhysics3D();
        memoryProbe = backend.physicsMemoryBytes3D;
        // The memory report's physics entry: the probe the cap is checked with.
        unregisterPhysics?.();
        unregisterPhysics = residentBytes.register('physics', memoryNow);
        const made = await backend.createPhysicsPort3D(m.physics as never);
        if (!made.ok) {
          post({ t: 'failed', error: { code: 'physics_init_failed', message: `physics init failed: ${made.error.code}${made.error.message !== undefined ? ` (${made.error.message})` : ''}` } });
          phase = 'idle';
          return;
        }
        port = made.port as PhysicsPort3D;
        physics = port;
      }
      const behaviorModules = await linkBehaviorModules(m.behaviors.rows, m.behaviors.enginePins, (path) => deps.importModule(m.behaviors.urls[path] ?? path));
      let base: ActionSource & { reset?: (reason?: string) => void };
      if (m.replay !== undefined) base = createRecordedActionSource(m.replay);
      else {
        tickInput = new TickInputSource((reason) => post({ t: 'input.reset', ...(reason !== undefined ? { reason } : {}) }));
        base = tickInput;
      }
      relay = new RelayActionSource(base);
      // A relayed pointer is hit-tested against the page's UI targets; UI edges and clicks go to the page.
      relay.setUiHit((x, y) => hitUiTargets(uiTargets, x, y)?.key ?? null);
      relay.setEffectSink((effect) => post({ t: 'relay.effect', effect }));
      // Each swap's chunk draws go to the page in one message, their buffers handed over.
      for (const [id, w] of Object.entries(m.voxels?.winds?.scenes ?? {})) sceneWinds.set(id, w);
      // The page's start comes first: the voxel workers leave it more threads until it shows a picture (`voxels.presented`).
      if (m.voxels !== undefined) pageVoxelWorkers.setArriving(true);
      if (m.voxels !== undefined && deps.voxelPorts !== undefined) voxels = presentVoxelWorlds(deps.voxelPorts(m.voxels.root, m.voxels.worlds ?? [], (worlds) => post({ t: 'voxels.streams', worlds: [...worlds] })), (batch) => post({ t: 'voxels', batch }, chunkDrawBatchTransfer(batch)), m.voxels.kits ?? [], m.voxels.pieceSeed ?? 0, m.voxels.qualityLevels, m.voxels.materials, m.voxels.fineBricks === true, m.voxels.walkFeed ?? 0, gridPlacementsOf(m.voxels.grids), m.voxels.gridStamp, m.voxels.cover, m.voxels.stampedModels, m.voxels.detailHeld === true, m.voxels.propCellsLevel);
      const composed = composeGameRuntime({
        // The sockets of an online game's session; a replay's frames hold what came over them.
        ...(m.online !== undefined ? { online: onlineSetupOf(m.online, m.replay !== undefined ? null : linkTransport(deps.netTransport !== undefined ? deps.netTransport : socketTransport(), m.net?.link, deps.linkClock), hostingOver((what) => post({ t: 'online.hosting', what })), deps.linkClock) } : {}),
        snapshot: m.snapshot,
        settings: m.settings,
        ...(port !== undefined ? { physics: port } : {}),
        behaviorModules,
        ...(m.modules !== undefined ? { modules: m.modules } : {}),
        ...(deps.moduleSpecs !== undefined ? { moduleSpecs: deps.moduleSpecs } : {}),
        actions: relay,
        driver: { kind: 'manual' },
        ...(m.variables !== undefined ? { variables: m.variables } : {}),
        ...(m.startMode !== undefined ? { startMode: m.startMode } : {}),
        ...(m.roster !== undefined ? { roster: m.roster } : {}),
        ...(m.projectSettings !== undefined ? { projectSettings: m.projectSettings } : {}),
        ...(m.system !== undefined ? { system: m.system } : {}),
        ...(m.canQuit === true ? { canQuit: true } : {}),
        // The scripts' connections: their sockets live here, beside the simulation (the page never relays them);
        // a replay's carry no socket (its frames hold what arrived).
        ...(m.net !== undefined ? { net: new NetHost(m.net, deps.netTransport !== undefined ? linkTransport(deps.netTransport, m.net.link, deps.linkClock) : m.replay !== undefined ? recordedTransport() : linkTransport(socketTransport(), m.net.link), workerNetClock(deps.clock)) } : {}),
        // The waves read the active scene's wind (its look's as the page read it, else the project's).
        ...(voxels !== null ? { voxels: { ...voxels.ports, sceneWind: (id: string) => (sceneWinds.get(id) ?? m.voxels?.winds?.project ?? null) as ReturnType<NonNullable<VoxelWorldPorts['sceneWind']>>, streamWork: (run: (ms: number) => void) => void (streamWork = run) } } : {}),
      });
      if (!composed.ok) {
        port?.dispose?.();
        physics = null;
        post({ t: 'failed', error: { code: composed.error.code, message: composed.error.message } });
        phase = 'idle';
        return;
      }
      runtime = composed.runtime;
      relay.setPlayers(runtime.players);
      // The run digests (its step observer; the digest watcher and the debugger use the step watcher).
      probe = new RunProbe(runtime);
      encoder = new FrameEncoder({ shared: m.shared === true });
      digestOn = m.digestSteps === true;
      installWatcher();
      hidden = createHiddenDriver({ hz: hiddenStepHzOf(m.settings), clock: deps.clock ?? (() => performance.now() / 1000), timers: deps.floorTimers, input: tickInput, frame: hiddenFrame });
      phase = 'ready';
      const cam = runtime.getCamera();
      const { state, transfer } = encoder.encode(runtime, 0, { memoryBytes: memoryNow() });
      post({ t: 'ready', state, camera: cam.ok ? cam.camera : null, hasScenes: Object.keys(runtime.sceneSet?.().status ?? {}).length > 0 }, transfer);
      post({ t: 'log', level: 'info', message: `[sim-worker] simulation composed (transforms by ${encoder.transport === 'shared' ? 'shared memory' : 'messages'}${m.replay !== undefined ? '; recorded input' : ''})` });
      for (const w of waiting.splice(0)) handle(w);
    } catch (e) {
      phase = 'idle';
      post({ t: 'failed', error: { code: 'sim_init_failed', message: e instanceof Error ? e.message : String(e) } });
    }
  };

  /** A frame while the page is hidden: the steps and the scene requests, nothing for the page to draw. */
  const hiddenFrame = (now: number, catchUpSeconds: number): void => {
    if (runtime === null || memoryStopped) return;
    runtime.tick(now, catchUpSeconds);
    for (const req of runtime.takeSceneRequests?.() ?? []) post({ t: 'scene.request', sceneId: req.sceneId });
    streamWork?.(STREAM_AFTER_MS);
  };

  const command = (c: SimCommand): void => {
    const r = runtime === null ? null : applySimCommand(runtime, c);
    if (r !== null && !r.ok) post({ t: 'cmd.error', op: c.op, error: { code: r.error.code, message: r.error.message } });
  };

  const query = (q: SimQuery): unknown => {
    const rt = runtime;
    if (rt === null) return null;
    switch (q.op) {
      case 'raycast':
        return q.rays.map((ray) => physics?.raycast?.(ray.origin, ray.dir, ray.maxDistance) ?? null);
      case 'overlap':
        return physics?.overlap?.(q.shape, q.at) ?? [];
      case 'behaviorProperties':
        return (rt as { behaviorProperties?: (id: string) => unknown }).behaviorProperties?.(q.entityId) ?? [];
      case 'diagnostics':
        return rt.getDiagnostics();
      case 'debug.request':
        return debuggerOf()?.request(q.request as DebugRequest) ?? null;
      case 'debug.control':
        debuggerOf()?.control(q.command);
        return { ok: true };
      case 'debug.observation':
        return (debug ?? (rt.debugHeld === true ? debuggerOf() : null))?.observation() ?? null;
      case 'voxels.observe':
        return rt.voxelObservation?.() ?? null;
      case 'net.messages':
        return rt.net?.messages(q.limit) ?? null;
      case 'recording':
        return relay?.recorder.command(q.command, q.atRestart === true) ?? { ok: false, reason: 'no_input' };
      case 'runDigests':
        return probe?.read() ?? null;
      case 'runNow':
        return runNowOf(rt);
    }
  };

  const dispose = (): void => {
    if (phase === 'disposed') return;
    phase = 'disposed';
    hidden?.stop();
    const rt = runtime;
    runtime = null;
    if (rt !== null) {
      try {
        rt.stop();
      } catch {
        /* already stopped or failed */
      }
      // The runtime disposes its physics port (the Rapier world is freed).
      rt.dispose();
    } else {
      physics?.dispose?.();
    }
    physics = null;
    encoder = null;
    debug = null;
    // The page terminates this worker on `disposed`: the voxel workers it started get their time to end first (a worker
    // terminated while its own workers are still ending can outlive the page), within the page's wait for the answer.
    void poolWorkersEnded().then(() => post({ t: 'disposed' }));
  };

  const handle = (m: MainToWorker): void => {
    if (phase === 'disposed') return;
    if (m.t === 'init') {
      if (phase === 'idle') void init(m);
      return;
    }
    if (phase !== 'ready') {
      if (m.t === 'dispose' && phase === 'idle') {
        phase = 'disposed';
        post({ t: 'disposed' });
        return;
      }
      waiting.push(m);
      return;
    }
    const rt = runtime!;
    switch (m.t) {
      case 'tick': {
        threadProfiler.beginFrame();
        threadProfiler.tick(m.seq);
        if (m.give !== undefined) encoder?.give(m.give);
        if (m.uiTargets !== undefined) uiTargets = m.uiTargets;
        tickInput?.push(m.frame);
        let tickError: { code: string; message: string } | undefined;
        if (!memoryStopped) {
          const r = rt.tick(m.now);
          if (!r.ok && r.error.code !== 'runtime_not_running') tickError = { code: r.error.code, message: r.error.message };
        }
        threadProfiler.begin(SCENE_REQUESTS_SPAN);
        for (const req of rt.takeSceneRequests?.() ?? []) post({ t: 'scene.request', sceneId: req.sceneId });
        threadProfiler.end(SCENE_REQUESTS_SPAN);
        // A slowed simulation (debugging, tests): the worker is busy this long before it answers.
        if (m.delayMs !== undefined && m.delayMs > 0) busyFor(Math.min(m.delayMs, MAX_TICK_DELAY_MS));
        sendFrame(m.seq, tickError);
        afterAnswer(rt);
        return;
      }
      case 'cmd':
        command(m.command);
        return;
      case 'scene':
        if (m.wind !== undefined) sceneWinds.set(m.sceneId, m.wind);
        rt.provideScene?.(m.sceneId, m.result);
        return;
      case 'relay': {
        if (m.uiTargets !== undefined) uiTargets = m.uiTargets;
        const restart = m.restart === true;
        const hold = m.hold === true;
        // A game held by the last exercise starts this one at exactly the next step.
        const held = relay?.testActive !== true && probe?.held === true;
        if (held) probe?.release();
        const d = rt.getDiagnostics();
        const first = (d.ok ? d.diagnostics.stepIndex : 0) + (held ? 0 : 1);
        const accepted =
          relay?.beginTest(
            m.frames,
            first,
            (from, to) => {
              probe?.exerciseDone(from, to, restart, hold);
              post({ t: 'relay.done', from, to });
            },
            restart,
          ) ?? false;
        if (!accepted) post({ t: 'relay.done', from: -1, to: -1 });
        return;
      }
      case 'relay.idle':
        relay?.idle();
        return;
      case 'relay.hold':
        relay?.holdPad(m.on);
        return;
      case 'relay.padStyle':
        relay?.setPadStyle(m.style);
        return;
      case 'query':
        post({ t: 'query.result', id: m.id, result: query(m.query) });
        return;
      case 'voxels.drawn':
        voxels?.drawn(m.world, m.bytes, m.coarse, m.kits);
        return;
      case 'voxels.farSeen':
        voxels?.farSeen(m.world, m.seen);
        return;
      case 'voxels.fine':
        voxels?.setFine(m.on);
        return;
      case 'voxels.walk':
        voxels?.setWalkFeed(m.feed);
        return;
      case 'voxels.presented':
        pageVoxelWorkers.setArriving(false);
        return;
      case 'voxels.focus':
        voxels?.setFocus(m.n, m.cells);
        return;
      case 'voxels.again':
        post({ t: 'voxels.again', n: m.n });
        voxels?.again();
        return;
      case 'voxels.changed':
        voxels?.changed(m.change);
        return;
      case 'visibility':
        hidden?.set(m.hidden, m.now);
        return;
      case 'dispose':
        pageVoxelWorkers.setArriving(false);
        dispose();
        return;
    }
  };

  endpoint.listen((raw) => {
    const m = raw as MainToWorker;
    if (typeof m !== 'object' || m === null || typeof (m as { t?: unknown }).t !== 'string') return;
    try {
      handle(m);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // The page sends no tick before the last one is answered: one that threw ends the simulation, and the page is told.
      if (m.t === 'tick') post({ t: 'failed', error: { code: 'sim_tick_failed', message } });
      else post({ t: 'log', level: 'error', message: `[sim-worker] ${m.t} failed: ${message}` });
    }
  });
}
