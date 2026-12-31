/**
 * The per-frame state of the simulation worker, encoded in the
 * worker (`FrameEncoder`) and mirrored in the page (`FrameMirror`).
 *
 * The encoder sends only what changed since the last frame: each entity's
 * last two finished steps as one transferred `Float64Array` (all entities, or
 * only the ones that changed when few did), the committed game view when a step committed a new one, the
 * animators' poses and the sprites' pictures that are not those the page has, the hidden/fading
 * entities, counters and the save state when they differ, the scene set when the runtime rebuilt it (entities only for a
 * batch the page does not have yet), and the queued audio and effect requests.
 * With shared memory (a cross-origin-isolated page) the transforms go through
 * a two-slot SharedArrayBuffer instead: the page has at most one frame in
 * flight, so it reads one slot while the worker writes the other.
 *
 * The page draws a frame behind the worker: it blends each entity's two
 * steps by its own clock (`FrameMirror.present`), from the alpha and rate
 * the worker's tick had, so it never waits for the next frame to draw.
 *
 * Float64 throughout: the page reads exactly the values the simulation has
 * (the MCP observation, bots and the determinism tests compare them).
 */
import { SETTLE_TICK_HZ } from '@thirdlight/voxel';
import { AUDIO_MAX_QUEUED_COMMANDS, DEFAULT_FIXED_STEP_HZ, drawnSecondsAt, EFFECT_MAX_QUEUED_REQUESTS, interpolateTransformInto, materialChangeKey, movedAlpha, PAD_REQUESTS_MAX, type TransformState } from '@thirdlight/runtime';
import { applyUiOutput, mergeUiOutput, type DebugCommandState, type AnimatorPose, type AudioCommand, type Runtime, type RuntimeDiagnostics, type RuntimeDiagnosticsHead, type SceneSetView, type PointerSample, type UiOutput, type UiStateView, type ModeView, type OnlineView, type PlayerView, type SpritePicture, type WrittenVisuals } from '@thirdlight/runtime';
import { PosesSent } from './poses-sent';
import { STEP_PAIR_STRIDE, TRANSFORM_STRIDE, type FrameState, type Requests, type RowsNews, type SceneEntities, type SceneSetWire } from './sim-protocol';
import { NO_OBJECT, ObjectRows } from './sim-rows';
import { ViewsSent, ViewsShown } from './sim-views';
import { deepFreeze, threadProfiler } from '@thirdlight/shared';

/** Send every transform when more than this share of the entities moved (the index list would cost more). */
const FULL_SHARE = 0.25;
/** How much room the page makes for the rows of what comes: this many times what it needs now. */
const ROOM_OVER = 1.25;
/** Diagnostics ride along at least this often (frames) even when nothing notable changed. */
const DIAG_EVERY = 60;
/** The runtime's diagnostics read for a frame (whether or not they ride along). */
const DIAGNOSTICS_SPAN = threadProfiler.span('runtime diagnostics read', 'other');

/** Binding requests that may wait for the page's host. */
const BINDING_REQUESTS_WAITING = 32;
const NO_REQUESTS: Requests<never> = Object.freeze({ requests: Object.freeze([]), dropped: 0 });

/** What waits for the page's host, with what a frame brings (what is over `most` is dropped, and counted). */
function waiting<T>(held: Requests<T>, more: Requests<T>, most: number): Requests<T> {
  const all = [...held.requests, ...more.requests];
  return { requests: all.slice(0, most), dropped: held.dropped + more.dropped + Math.max(0, all.length - most) };
}

/** What scripts asked of the page's host since it last took it. */
export function takeAsked<K extends 'bindings' | 'pads'>(mirror: FrameMirror, what: K): FrameMirror['asked'][K] {
  const taken = mirror.asked[what];
  if (taken !== NO_REQUESTS) mirror.asked = { ...mirror.asked, [what]: NO_REQUESTS };
  return taken;
}

type MutableFrame = { -readonly [K in keyof FrameState]: FrameState[K] };

type SharedGlobal = { SharedArrayBuffer?: new (n: number) => SharedArrayBuffer };

function readDiagnostics(rt: Runtime): RuntimeDiagnostics | null {
  threadProfiler.begin(DIAGNOSTICS_SPAN);
  const d = rt.getDiagnostics();
  threadProfiler.end(DIAGNOSTICS_SPAN);
  return d.ok ? d.diagnostics : null;
}

/** Worker side: builds one `FrameState` per frame from the real runtime. */
export class FrameEncoder {
  /** The row of each object, and by row its transform now and as last sent. */
  private readonly rows = new ObjectRows();
  private cur = new Float64Array(0);
  private last = new Float64Array(0);
  /** Scratch: the rows that moved or came this frame. */
  private readonly moved: number[] = [];
  private readonly pool: ArrayBuffer[] = [];
  private hidden: string[] | null = null;
  /** The switched-off objects last sent. */
  private inactive: string[] | null = null;
  /** The values scripts wrote for the renderer as last sent, by kind (absent: none). */
  private readonly writtenSent = new Map<string, string>();
  /** The sprites' pictures last sent (the runtime hands out a new record only when a picture changes). */
  private readonly pictures = new Map<string, SpritePicture>();
  /** The written parts last sent (their owner and revision; null: none sent). */
  private partsSent: { readonly of: unknown; readonly revision: number } | null = null;
  /** The material swaps last sent ('': none). */
  private swapsKey = '';
  /** The cut-away state last sent (the runtime hands out a new object only when it changes). */
  /** The look overrides last sent ('': none). */
  private looksKey = '';
  /** The animators' poses the page has. */
  private readonly poses = new PosesSent();
  private countersKey = '';
  /** The objects' health last sent (the runtime hands out a new object only when one changes), and the listed scene. */
  private healthsSent: ReturnType<NonNullable<Runtime['healthsView']>> | null = null;
  private listedSent = -2;
  /** The frame-rate cap last sent (undefined: none yet, so the first frame carries it). */
  private capSent: number | null | undefined = undefined;
  /** The views as they went out. */
  private readonly views = new ViewsSent();
  /** The environment blend last sent. */
  private envRef: unknown = null;
  private envKey = '';
  /** The cursor request and the pointer last sent. */
  private cursorSent: 'free' | 'locked' | null = null;
  /** The mode view last sent (the runtime hands out the same object until it changes). */
  private modeSent: ModeView | null | undefined = undefined;
  /** The players last sent (the runtime hands out the same list until something about them changed). */
  private playersSent: readonly PlayerView[] | undefined = undefined;
  /** Where the game stood online when that was last sent (the same object until something changed). */
  private onlineSent: OnlineView | undefined = undefined;
  private pointerSent: unknown = null;
  private sceneSetRef: SceneSetView | null = null;
  private readonly sentBatches = new Map<string, SceneEntities>();
  private readonly spawnTokens = new WeakMap<object, number>();
  private nextToken = 0;
  private framesSinceDiag = DIAG_EVERY;
  /** The diagnostics gathered after the last answer, for the next. */
  private diagReady: RuntimeDiagnostics | null = null;
  private diagState = '';
  private diagErrors = -1;
  private diagWanted = true;
  private memoryBytes = -1;
  private debugRevision = 0;
  /** The socket list last sent (the runtime keeps one array while nothing changes). */
  private socketsRef: readonly unknown[] | null = null;
  /** The timeline view last sent (the runtime keeps one object while nothing changes). */
  private timelineRef: unknown = null;
  /** The scene loading view last sent (the runtime keeps one object while nothing changes). */
  private loadingRef: unknown = null;
  private shared: { sab: SharedArrayBuffer; slotFloats: number; slot: number; fresh: boolean } | null = null;
  private readonly useShared: boolean;
  private readonly visit: (id: string, prev: TransformState, curr: TransformState) => void;
  /** Runtimes without step pairs: the interpolated transform as both steps. */
  private readonly visitOne: (id: string, p: readonly number[], r: readonly number[], s: readonly number[]) => void;

  constructor(opts: { shared: boolean }) {
    this.useShared = opts.shared && typeof (globalThis as SharedGlobal).SharedArrayBuffer === 'function';
    const row = (id: string): number => {
      const o = this.rows.next(id) * STEP_PAIR_STRIDE;
      if (this.cur.length < o + STEP_PAIR_STRIDE) {
        const grown = (from: Float64Array<ArrayBuffer>): Float64Array<ArrayBuffer> => {
          const to = new Float64Array(Math.max(o + STEP_PAIR_STRIDE, from.length * 2, 64 * STEP_PAIR_STRIDE));
          to.set(from);
          return to;
        };
        this.cur = grown(this.cur);
        this.last = grown(this.last);
      }
      return o;
    };
    this.visit = (id, prev, curr) => {
      const o = row(id);
      writeTransform(this.cur, o, prev.position, prev.rotation, prev.scale);
      writeTransform(this.cur, o + TRANSFORM_STRIDE, curr.position, curr.rotation, curr.scale);
    };
    this.visitOne = (id, p, r, s) => {
      const o = row(id);
      writeTransform(this.cur, o, p, r, s);
      writeTransform(this.cur, o + TRANSFORM_STRIDE, p, r, s);
    };
  }

  /** The page returned a transform buffer it no longer reads. */
  give(buffer: ArrayBuffer): void {
    if (this.pool.length < 4) this.pool.push(buffer);
  }

  /** Include diagnostics in the next frame. */
  wantDiagnostics(): void {
    this.diagWanted = true;
  }

  get transport(): 'shared' | 'message' {
    return this.useShared ? 'shared' : 'message';
  }

  /**
   * After an answer went out: gathers the diagnostics the next one carries now and then (every voxel world's
   * statistics, milliseconds of work the page's frame must not wait for). Whether it did.
   */
  gatherDiagnostics(rt: Runtime): boolean {
    if (this.framesSinceDiag < DIAG_EVERY - 1 || this.diagReady !== null) return false;
    this.diagReady = readDiagnostics(rt);
    return true;
  }

  encode(rt: Runtime, seq: number, extra: { digests?: string[]; tickError?: FrameState['tickError']; memoryBytes?: number | null }): { state: FrameState; transfer: ArrayBuffer[] } {
    const transfer: ArrayBuffer[] = [];
    // Every frame reads only the head; the full diagnostics (every voxel world's stats among them) are built on
    // the frames that send them.
    const full = (): RuntimeDiagnostics | null => readDiagnostics(rt);
    let diag: RuntimeDiagnostics | null = null;
    const head: RuntimeDiagnosticsHead | null = rt.diagnosticsHead !== undefined ? rt.diagnosticsHead() : (diag = full());
    const out: MutableFrame = {
      seq,
      stepIndex: head?.stepIndex ?? 0,
      simTime: head?.simTime ?? 0,
      alpha: 0,
      rate: 0,
      frameCount: head?.frameCount ?? 0,
      state: head?.state ?? 'disposed',
      paused: rt.isPaused === true,
      debugHeld: rt.debugHeld === true,
    };
    // Transforms.
    this.rows.begin();
    if (rt.forEachStepPair !== undefined) rt.forEachStepPair(this.visit);
    else if (rt.forEachInterpolated !== undefined) rt.forEachInterpolated(this.visitOne);
    else {
      const s = rt.getInterpolatedState();
      if (s.ok) for (const t of s.state.transforms) this.visitOne(t.id, t.position, t.rotation, t.scale);
    }
    const news = this.rows.end((from, to) => this.cur.copyWithin(to * STEP_PAIR_STRIDE, from * STEP_PAIR_STRIDE, (from + 1) * STEP_PAIR_STRIDE));
    if (news !== null) out.rows = news;
    const n = this.rows.count;
    out.alpha = rt.interpolationAlpha ?? alphaOf(rt);
    if (head?.clockAhead) out.ahead = head.clockAhead;
    out.rate = rt.forEachStepPair !== undefined ? (rt.interpolationRate ?? 0) : 0;
    const floats = n * STEP_PAIR_STRIDE;
    if (this.useShared) {
      if (this.shared === null || this.shared.slotFloats < floats) {
        const slotFloats = Math.max(floats, 64 * STEP_PAIR_STRIDE) * 2;
        const Sab = (globalThis as SharedGlobal).SharedArrayBuffer!;
        this.shared = { sab: new Sab(slotFloats * 2 * 8), slotFloats, slot: 1, fresh: true };
      }
      const sh = this.shared;
      sh.slot = 1 - sh.slot;
      new Float64Array(sh.sab, sh.slot * sh.slotFloats * 8, floats).set(this.cur.subarray(0, floats));
      out.xfShared = { slot: sh.slot, count: n, slotFloats: sh.slotFloats, ...(sh.fresh ? { buffer: sh.sab } : {}) };
      sh.fresh = false;
    }
    // Which rows moved since the last frame (the page places only those), and the ones that are new.
    const newFrom = news?.from ?? n;
    const moved = this.moved;
    let changed = 0;
    const move = (i: number): void => {
      if (moved.length <= changed) moved.push(i);
      else moved[changed] = i;
      changed += 1;
    };
    const c = this.cur;
    const l = this.last;
    for (let i = 0; i < newFrom; i += 1) {
      const o = i * STEP_PAIR_STRIDE;
      for (let k = 0; k < STEP_PAIR_STRIDE; k += 1) {
        if (!Object.is(c[o + k], l[o + k])) {
          move(i);
          break;
        }
      }
    }
    for (let i = newFrom; i < n; i += 1) move(i);
    const movedList = (): Uint32Array => {
      const idx = new Uint32Array(changed);
      for (let j = 0; j < changed; j += 1) idx[j] = moved[j]!;
      transfer.push(idx.buffer as ArrayBuffer);
      return idx;
    };
    const known = news === null || newFrom > 0;
    if (this.useShared) {
      if (known) out.xfMoved = movedList();
    } else {
      if (!known || changed > n * FULL_SHARE) {
        const buf = this.takeBuffer(floats * 8);
        const arr = new Float64Array(buf, 0, floats);
        arr.set(this.cur.subarray(0, floats));
        out.xf = arr;
        transfer.push(buf);
        if (known) out.xfMoved = movedList();
      } else if (changed > 0) {
        const idx = new Uint32Array(changed);
        const val = new Float64Array(changed * STEP_PAIR_STRIDE);
        for (let j = 0; j < changed; j += 1) {
          const i = moved[j]!;
          idx[j] = i;
          val.set(this.cur.subarray(i * STEP_PAIR_STRIDE, (i + 1) * STEP_PAIR_STRIDE), j * STEP_PAIR_STRIDE);
        }
        out.xfIdx = idx;
        out.xfVal = val;
        transfer.push(idx.buffer as ArrayBuffer, val.buffer as ArrayBuffer);
      }
    }
    for (let j = 0; j < changed; j += 1) {
      const o = moved[j]! * STEP_PAIR_STRIDE;
      for (let k = o; k < o + STEP_PAIR_STRIDE; k += 1) l[k] = c[k]!;
    }
    // Hidden entities.
    const hidden = rt.hiddenEntities?.();
    if (hidden !== undefined && !sameSet(hidden, this.hidden)) {
      this.hidden = [...hidden];
      out.hidden = this.hidden;
    }
    // The switched-off objects (audio sources go silent), then the values scripts wrote for the renderer.
    const inactive = rt.inactiveEntities?.();
    if (inactive !== undefined && !sameSet(inactive, this.inactive ?? [])) {
      this.inactive = [...inactive];
      out.inactive = this.inactive;
    }
    const written = rt.writtenVisuals?.();
    const lights = this.changedValues('lights', rt.lightOverrides?.());
    if (lights !== null) out.lights = lights;
    const fogVolumes = this.changedValues('fogVolumes', written?.fogVolumes);
    if (fogVolumes !== null) out.fogVolumes = fogVolumes;
    const interactors = this.changedValues('interactors', written?.interactors);
    if (interactors !== null) out.interactors = interactors;
    const sprites = this.changedValues('sprites', written?.sprites);
    if (sprites !== null) out.sprites = sprites;
    const pictures = this.changedPictures(written?.pictures);
    if (pictures.length > 0) out.pictures = pictures;
    // The parts written on characters (only when they changed; never for a game that wrote none).
    const parts = written?.parts;
    if (parts !== undefined && (parts.slots.size > 0 || this.partsSent !== null) && (this.partsSent?.of !== parts || this.partsSent.revision !== parts.revision)) {
      this.partsSent = { of: parts, revision: parts.revision };
      out.parts = [...parts.slots].map(([id, slots]) => [id, { ...slots }] as const);
    }
    // The material swaps (only when they changed; never for a game that made none).
    const swapEntities = rt.materialSwaps?.();
    if ((swapEntities !== undefined && swapEntities.size > 0) || this.swapsKey !== '') {
      const swaps = { entities: [...(swapEntities ?? [])].map(([id, m]) => [id, { ...m }] as const) };
      const key = swaps.entities.length === 0 ? '' : JSON.stringify(swaps);
      if (key !== this.swapsKey) {
        this.swapsKey = key;
        out.swaps = swaps;
      }
    }
    // The look overrides (only when they changed; never for a game that set none).
    const looks = rt.entityLooks?.();
    if (looks !== undefined && (looks.size > 0 || this.looksKey !== '')) {
      const entries = [...looks].map(([id, l]) => [id, { ...l }] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const key = entries.length === 0 ? '' : JSON.stringify(entries);
      if (key !== this.looksKey) {
        this.looksKey = key;
        out.looks = entries;
      }
    }
    const posesNow = (rt as { animatorPoses?: () => ReadonlyMap<string, AnimatorPose> }).animatorPoses?.();
    const poses = posesNow === undefined ? [] : this.poses.changes(posesNow);
    if (poses.length > 0) out.poses = poses;
    const counters = rt.gameCounters?.();
    if (counters !== undefined) {
      const key = JSON.stringify(counters);
      if (key !== this.countersKey) {
        this.countersKey = key;
        out.counters = counters;
      }
    }
    const healths = rt.healthsView?.();
    if (healths !== undefined && healths !== this.healthsSent) {
      this.healthsSent = healths;
      out.healths = healths;
    }
    const listed = rt.listedSceneIndex?.();
    if (listed !== undefined && listed !== this.listedSent) {
      this.listedSent = listed;
      out.listed = listed;
    }
    const cap = rt.frameRateCap?.();
    if (cap !== undefined && cap !== this.capSent) {
      this.capSent = cap;
      out.frameRateCap = cap;
    }
    // The scene set (loaded batches, statuses, spawned entities).
    const set = rt.sceneSet?.();
    if (set !== undefined && set !== this.sceneSetRef) {
      this.sceneSetRef = set;
      const batches: SceneSetWire['batches'][number][] = [];
      const present = new Set<string>();
      for (const b of set.batches) {
        present.add(b.sceneId);
        const sent = this.sentBatches.get(b.sceneId);
        // The runtime's own refusal of an unload (the page's mirror refuses it the same way).
        const pinned = rt.sceneRequestProblem?.('unload', b.sceneId) ?? null;
        const head = { sceneId: b.sceneId, start: b.start, ...(pinned !== null ? { pinned } : {}) };
        if (sent === b.entities) batches.push(head);
        else {
          this.sentBatches.set(b.sceneId, b.entities);
          batches.push({ ...head, entities: b.entities });
        }
      }
      for (const id of [...this.sentBatches.keys()]) if (!present.has(id)) this.sentBatches.delete(id);
      const spawned = set.spawned.map((e) => {
        const known = this.spawnTokens.get(e);
        if (known !== undefined) return { k: known };
        const k = (this.nextToken += 1);
        this.spawnTokens.set(e, k);
        return { k, e };
      });
      out.sceneSet = { revision: set.revision, status: set.status, batches, spawned };
    }
    const audio = rt.takeAudioRequests?.() ?? [];
    if (audio.length > 0) out.audio = audio;
    const effects = rt.takeEffectRequests?.() ?? [];
    if (effects.length > 0) out.effects = effects;
    const decals = rt.takeDecalRequests?.() ?? [];
    if (decals.length > 0) out.decals = decals;
    const water = rt.takeWaterSurfaces?.() ?? [];
    if (water.length > 0) {
      out.water = water;
      for (const w of water) transfer.push(w.buffer);
    }
    // The views as their camera brains resolved them (from the first step on).
    Object.assign(out, this.views.collect(rt));
    // Project save requests (the page carries them out).
    const saveReq = rt.takeSaveRequests?.() ?? [];
    if (saveReq.length > 0) out.saveReq = saveReq;
    const appReq = rt.takeAppRequest?.() ?? null;
    if (appReq !== null) out.appReq = appReq;
    // Problems for the author (the page relays them to Play's Problems).
    const problems = rt.takeProblems?.() ?? [];
    if (problems.length > 0) out.problems = problems;
    // Scripts' asset loads and releases (the page holds the assets).
    const assetReq = rt.takeAssetRequests?.() ?? [];
    if (assetReq.length > 0) out.assetReq = assetReq;
    // Material parameters scripts changed (a data grid's bytes travel as a transfer).
    const mat = rt.takeMaterialChanges?.() ?? [];
    if (mat.length > 0) {
      out.mat = mat;
      for (const c of mat) if (c.op === 'data') transfer.push(c.bytes.buffer as ArrayBuffer);
    }
    // The environment blend (when it changed since the last frame).
    const env = rt.readEnvironmentBlend?.() ?? null;
    if (env !== this.envRef) {
      this.envRef = env;
      const key = env === null ? '' : JSON.stringify(env);
      if (key !== this.envKey) {
        this.envKey = key;
        out.env = env;
      }
    }
    // The scripts' binding requests (the page's host carries them out).
    const rb = rt.takeBindingRequests?.();
    if (rb !== undefined && (rb.requests.length > 0 || rb.dropped > 0)) out.rb = rb;
    // What they have the players' gamepads do (the page plays it).
    const pads = rt.takePadRequests?.();
    if (pads !== undefined && (pads.requests.length > 0 || pads.dropped > 0)) out.pads = pads;
    // The project UI's diff of the steps since the last frame.
    const ui = rt.takeUiOutput?.() ?? null;
    if (ui !== null) out.ui = ui;
    // The game modes (when they changed).
    const mode = rt.modeView?.() ?? null;
    if (mode !== this.modeSent) {
      out.mode = mode;
      this.modeSent = mode;
    }
    const players = rt.players?.view();
    if (players !== undefined && players !== this.playersSent) {
      out.players = this.playersSent = players;
      out.here = rt.players!.here();
    }
    const online = rt.online?.view();
    if (online !== undefined && online !== this.onlineSent) out.online = this.onlineSent = online;
    // The cursor a script asked for, and the pointer state (each when it changed).
    const cursor = rt.cursorRequest?.() ?? null;
    if (cursor !== this.cursorSent) {
      out.cursor = cursor;
      this.cursorSent = cursor;
    }
    const pointer = rt.readPointer?.() ?? null;
    if (pointer !== this.pointerSent) {
      out.pointer = pointer;
      this.pointerSent = pointer;
    }
    // Diagnostics: on a change of state or error count, on request, and now and then.
    this.framesSinceDiag += 1;
    if (head !== null && (this.diagWanted || head.state !== this.diagState || head.errorCount !== this.diagErrors || this.framesSinceDiag >= DIAG_EVERY)) {
      const ready = this.diagReady;
      this.diagReady = null;
      diag ??= !this.diagWanted && ready !== null && ready.state === head.state && ready.errorCount === head.errorCount ? ready : full();
      if (diag !== null) {
        this.diagWanted = false;
        this.diagState = diag.state;
        this.diagErrors = diag.errorCount;
        this.framesSinceDiag = 0;
        out.diag = diag;
      }
    }
    if (extra.digests !== undefined && extra.digests.length > 0) out.digests = extra.digests;
    if (extra.tickError !== undefined) out.tickError = extra.tickError;
    // The debug commands, when a script declared one or a call ran.
    const dbg = rt.debugCommandState?.();
    if (dbg !== undefined && dbg.revision !== this.debugRevision) {
      this.debugRevision = dbg.revision;
      out.debugCommands = dbg;
    }
    // The objects riding on sockets (only when the list changed; never for a game without them).
    const sockets = rt.socketAttachments?.();
    if (sockets !== undefined && sockets !== this.socketsRef && (sockets.length > 0 || this.socketsRef !== null)) {
      this.socketsRef = sockets;
      out.sockets = sockets;
    }
    // The timelines' view (only when it changed; never for a game that played none).
    const tl = rt.timelineView?.() ?? null;
    if (tl !== this.timelineRef) {
      this.timelineRef = tl;
      out.tl = tl;
    }
    // Scene loading (the scenes loading, a transition waiting, its swap) when it changed.
    const sl = rt.sceneLoadingView?.();
    if (sl !== undefined && sl !== this.loadingRef) {
      this.loadingRef = sl;
      out.sl = sl;
    }
    if (typeof extra.memoryBytes === 'number' && extra.memoryBytes !== this.memoryBytes) {
      this.memoryBytes = extra.memoryBytes;
      out.memoryBytes = extra.memoryBytes;
    }
    return { state: out, transfer };
  }

  /** One kind of values scripts wrote for the renderer when they changed since the last frame (the whole list; [] when cleared), else null. */
  private changedValues<T extends object>(kind: string, values: ReadonlyMap<string, T> | undefined): readonly (readonly [string, T])[] | null {
    if (values === undefined || (values.size === 0 && !this.writtenSent.has(kind))) return null;
    const key = values.size === 0 ? '' : JSON.stringify([...values]);
    if (key === this.writtenSent.get(kind)) return null;
    if (key === '') this.writtenSent.delete(kind);
    else this.writtenSent.set(kind, key);
    return [...values].map(([id, v]) => [id, { ...v }] as const);
  }

  /** The sprites' pictures that changed since the last frame (a playing animation: mostly its step alone). */
  private changedPictures(now: ReadonlyMap<string, SpritePicture> | undefined): (readonly [string, SpritePicture | number | null])[] {
    const { pictures } = this;
    const rows: (readonly [string, SpritePicture | number | null])[] = [];
    if (now === undefined || (now.size === 0 && pictures.size === 0)) return rows;
    for (const [id, p] of now) {
      const last = pictures.get(id);
      if (last === p) continue;
      pictures.set(id, p);
      const stepOnly = last !== undefined && last.sheet === p.sheet && last.animation === p.animation && last.frame === p.frame && last.direction === p.direction;
      rows.push([id, stepOnly ? p.step : p]);
    }
    if (pictures.size > now.size) {
      for (const id of pictures.keys()) {
        if (now.has(id)) continue;
        pictures.delete(id);
        rows.push([id, null]);
      }
    }
    return rows;
  }

  private takeBuffer(bytes: number): ArrayBuffer {
    for (let i = 0; i < this.pool.length; i += 1) {
      const b = this.pool[i]!;
      if (b.byteLength >= bytes && b.byteLength <= bytes * 2) {
        this.pool.splice(i, 1);
        return b;
      }
    }
    return new ArrayBuffer(bytes);
  }
}

function writeTransform(out: Float64Array, o: number, p: readonly number[], r: readonly number[], s: readonly number[]): void {
  out[o] = p[0]!;
  out[o + 1] = p[1]!;
  out[o + 2] = p[2]!;
  out[o + 3] = r[0]!;
  out[o + 4] = r[1]!;
  out[o + 5] = r[2]!;
  out[o + 6] = r[3]!;
  out[o + 7] = s[0]!;
  out[o + 8] = s[1]!;
  out[o + 9] = s[2]!;
}

function sameSet(set: ReadonlySet<string>, arr: readonly string[] | null): boolean {
  if (arr === null) return false;
  if (set.size !== arr.length) return false;
  for (const id of arr) if (!set.has(id)) return false;
  return true;
}

/** The interpolation alpha of the last frame (from the interpolated state; 0 when unavailable). */
function alphaOf(rt: Runtime): number {
  const s = rt.getInterpolatedState();
  return s.ok ? s.state.alpha : 0;
}

/** Page side: the mirrored state the page's runtime view reads. */
export class FrameMirror {
  seq = 0;
  stepIndex = 0;
  simTime = 0;
  /** The alpha the page draws with now (`present`): where its clock falls between the last two steps. */
  alpha = 0;
  /** The fixed step's length (seconds): how far a wall second moves the alpha. */
  stepSeconds = 1 / DEFAULT_FIXED_STEP_HZ;
  /** The applied frame's tick alpha and rate, the page time (seconds) it stands at, and how far the clock a draw goes by is ahead of the steps (seconds). */
  private clock = { alpha: 0, rate: 0, at: 0, ahead: 0 };
  frameCount = 0;
  state: RuntimeDiagnostics['state'] = 'running';
  paused = false;
  debugHeld = false;
  /**
   * A pause or hold the page set that frames already computed cannot show:
   * the worker takes the command after the ticks sent before it, so frames
   * answering those ticks (seq ≤ `untilSeq`) still carry the old value and
   * must not overwrite the page's.
   */
  private pausedSet: { value: boolean; untilSeq: number } | null = null;
  private heldSet: { value: boolean; untilSeq: number } | null = null;
  /** The object in each row of the transforms (`NO_OBJECT`: none), and the row of each. */
  readonly ids: string[] = [];
  readonly index = new Map<string, number>();
  xf: Float64Array<ArrayBufferLike> = new Float64Array(0);
  hidden: ReadonlySet<string> = new Set();
  /** The switched-off objects and the light values scripts wrote. */
  inactive: ReadonlySet<string> = new Set();
  lights: ReadonlyMap<string, import('@thirdlight/runtime').LightOverride> = new Map();
  /** What sprites show: one map, with a new record only for a picture that changed. */
  private readonly pictures = new Map<string, SpritePicture>();
  /** The other values scripts wrote for the renderer (each replaced by the frame that carries it; the parts with a new revision). */
  private written: Omit<Required<WrittenVisuals>, 'pictures'> = { fogVolumes: new Map(), interactors: new Map(), sprites: new Map(), parts: { revision: 0, slots: new Map() } };
  /** The values scripts wrote for the renderer and what sprites show, as the runtime hands them to it. */
  writtenVisuals(): WrittenVisuals {
    return { ...this.written, pictures: this.pictures };
  }
  /** The material swaps of objects. */
  swapEntities: ReadonlyMap<string, Readonly<Record<string, string>>> = new Map();
  /** The look overrides. */
  looks: ReadonlyMap<string, { readonly emissive?: string; readonly emissiveIntensity?: number; readonly tint?: string }> = new Map();
  readonly poses = new Map<string, AnimatorPose>();
  counters: { counters: Record<string, number>; health: { current: number; max: number } | null } = { counters: {}, health: null };
  /** Every object's health; the listed scene entry. */
  healths: Readonly<Record<string, { readonly current: number; readonly max: number }>> = {};
  listed = -1;
  sceneSet: SceneSetView | null = null;
  readonly batchEntities = new Map<string, SceneEntities>();
  /** Loaded scenes the runtime refuses to unload, and why. */
  pinned = new Map<string, string>();
  private spawnedByToken = new Map<number, SceneEntities[number]>();
  audio: AudioCommand[] = [];
  effects: unknown[] = [];
  decals: unknown[] = [];
  /** The moved water's surfaces not drawn yet (a later one of a tile stands over an earlier). */
  water: Float32Array<ArrayBuffer>[] = [];
  /** The views as the last frame had them. */
  readonly views = new ViewsShown();
  /** The latest material change per object, material and parameter, until the adapter takes them. */
  mat = new Map<string, import('@thirdlight/runtime').MaterialRenderChange>();
  /** The environment blend of the last frame that carried one (null: none yet). */
  env: import('@thirdlight/runtime').EnvironmentBlendView | null = null;
  /** Project save requests not carried out yet (the host takes them every frame). */
  saveReq: import('@thirdlight/runtime').SaveRequest[] = [];
  /** What scripts asked of the page through `ctx.app`, not carried out yet. */
  appReq: import('@thirdlight/runtime').AppRequest | null = null;
  /** Asset loads and releases not carried out yet (the host takes them every frame). */
  assetReq: import('@thirdlight/runtime').AssetHandleRequest[] = [];
  /** Problems the simulation raised, not relayed yet. */
  problems: { code: string; message: string }[] = [];
  /** What scripts asked of the bindings and the gamepads, not taken by the host yet. */
  asked: { bindings: Requests<import('@thirdlight/runtime').InputBindingRequest>; pads: Requests<import('@thirdlight/runtime').PadRequest> } = { bindings: NO_REQUESTS, pads: NO_REQUESTS };
  /** The project UI's changes the page host has not taken yet, and the mirrored view model and shown documents. */
  ui: UiOutput | null = null;
  uiView: UiStateView = { model: {}, shown: [] };
  /** The worker's cursor request and pointer. */
  cursor: 'free' | 'locked' | null = null;
  pointer: PointerSample | null = null;
  diag: RuntimeDiagnostics | null = null;
  memoryBytes = 0;
  debugCommands: DebugCommandState | null = null;
  /** The game modes as of the last frame (null: none). */
  mode: ModeView | null = null;
  /** Who plays and what each drives. */
  players: readonly PlayerView[] = Object.freeze([]);
  /** Who plays at this machine, who has been there longest first. */
  here: readonly number[] = Object.freeze([]);
  /** Where the game stands online (null: it was not said yet). */
  online: OnlineView | null = null;
  /** The objects riding on sockets. */
  sockets: readonly { readonly entityId: string; readonly target: string; readonly node: string }[] = Object.freeze([]);
  /** The timelines' view. */
  timeline: import('@thirdlight/runtime').TimelineView | null = null;
  /** Scene loading (absent until the worker sent it). */
  loading: import('@thirdlight/runtime').SceneLoadingView | undefined = undefined;
  private sharedSab: SharedArrayBuffer | null = null;
  /** The previous full transform buffer (returned to the worker for reuse). */
  spare: ArrayBuffer | null = null;
  /** The transform indices that changed since the presenter last read them (or every one). */
  private movedRows = new Uint8Array(0);
  private movedList: number[] = [];
  private allMoved = true;
  /** The rows whose two steps differ: they move between draws as the alpha moves. */
  private motionRows = new Uint8Array(0);
  private motionList: number[] = [];
  /** The alpha the presenter last read the moving rows at. */
  private alphaTaken = Number.NaN;
  /** Per-row marks of the rows one `takeMoved` call visited (no row twice). */
  private visitedAt = new Uint32Array(0);
  private visitRound = 0;
  private readonly scratchPrev = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number] };
  private readonly scratchCurr = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number] };

  /**
   * Draw at page time `now` (seconds): the alpha moves from the applied
   * frame's by the wall time from where it stands, at its rate, and stops at
   * the last finished step (the page never draws a step the worker has not
   * finished: the alpha stays below 1, the runtime's invariant). At the
   * frame's own time it is the worker's alpha exactly. A draw that comes
   * sooner than usual after its tick falls before that time, now and then
   * before the first of the frame's two steps: it shows that one.
   */
  present(now: number): void {
    const { alpha, rate, at } = this.clock;
    this.alpha = movedAlpha(alpha, rate > 0 ? ((now - at) * rate) / this.stepSeconds : 0);
  }

  /** `Runtime.drawnSeconds` of this draw. */
  get drawnSeconds(): number {
    return drawnSecondsAt(this.stepIndex, this.alpha, this.stepSeconds) + this.clock.ahead;
  }

  /** The page paused or resumed the game; `lastTickSeq` is the newest tick sent before the command. */
  setPaused(paused: boolean, lastTickSeq: number): void {
    this.paused = paused;
    this.pausedSet = { value: paused, untilSeq: lastTickSeq };
  }

  /** The page held or released the game for the debugger (as `setPaused`). */
  setDebugHeld(held: boolean, lastTickSeq: number): void {
    this.debugHeld = held;
    this.heldSet = { value: held, untilSeq: lastTickSeq };
  }

  /** The number of rows the transform array holds, empty ones too. */
  rowCount(): number {
    return Math.min(this.ids.length, Math.floor(this.xf.length / STEP_PAIR_STRIDE));
  }

  /** Row `i` at the draw alpha into the caller's arrays (the runtime's interpolation rule). */
  readRow(i: number, position: number[], rotation: number[], scale: number[]): void {
    const o = i * STEP_PAIR_STRIDE;
    readTransform(this.xf, o, this.scratchPrev);
    readTransform(this.xf, o + TRANSFORM_STRIDE, this.scratchCurr);
    interpolateTransformInto(position, rotation, scale, this.scratchPrev, this.scratchCurr, this.alpha);
  }

  /** Row `i`'s last finished step (not blended). */
  readCommittedRow(i: number, position: number[], rotation: number[], scale: number[]): void {
    readTransform(this.xf, i * STEP_PAIR_STRIDE + TRANSFORM_STRIDE, this.scratchCurr);
    interpolateTransformInto(position, rotation, scale, this.scratchCurr, this.scratchCurr, 0);
  }

  /**
   * Visit the rows whose transform changed since the last call, those that
   * came among them (every row when all are new), then forget them.
   */
  takeMoved(visit: (index: number) => void, count: number): void {
    const alphaMoved = !Object.is(this.alpha, this.alphaTaken);
    this.alphaTaken = this.alpha;
    if (this.allMoved) {
      this.allMoved = false;
      for (const i of this.movedList) this.movedRows[i] = 0;
      this.movedList.length = 0;
      for (let i = 0; i < count; i += 1) if (this.ids[i] !== NO_OBJECT) visit(i);
      return;
    }
    if (this.visitedAt.length < count) this.visitedAt = new Uint32Array(Math.max(count, this.visitedAt.length * 2, 64));
    const round = (this.visitRound = (this.visitRound + 1) >>> 0 || 1);
    const list = this.movedList;
    for (let k = 0; k < list.length; k += 1) {
      const i = list[k]!;
      this.movedRows[i] = 0;
      if (i < count && this.ids[i] !== NO_OBJECT) {
        this.visitedAt[i] = round;
        visit(i);
      }
    }
    list.length = 0;
    // The rows between two different steps move with the alpha; the others stand still.
    const motion = this.motionList;
    let kept = 0;
    for (let k = 0; k < motion.length; k += 1) {
      const i = motion[k]!;
      if (this.motionRows[i] !== 1) continue;
      motion[kept++] = i;
      if (alphaMoved && i < count && this.visitedAt[i] !== round) visit(i);
    }
    motion.length = kept;
  }

  /** Note whether row `i`'s two steps differ (it moves between draws). */
  private noteMotion(i: number): void {
    if (i >= this.motionRows.length) {
      const grown = new Uint8Array(Math.max(i + 1, this.motionRows.length * 2, 64));
      grown.set(this.motionRows);
      this.motionRows = grown;
    }
    const o = i * STEP_PAIR_STRIDE;
    const x = this.xf;
    let differs = false;
    for (let k = 0; k < TRANSFORM_STRIDE; k += 1) {
      if (!Object.is(x[o + k], x[o + TRANSFORM_STRIDE + k])) {
        differs = true;
        break;
      }
    }
    if (differs && this.motionRows[i] !== 1) this.motionList.push(i);
    this.motionRows[i] = differs ? 1 : 0;
  }

  private noteMoved(indices: Uint32Array): void {
    if (this.allMoved) return;
    for (let k = 0; k < indices.length; k += 1) {
      const i = indices[k]!;
      if (i >= this.movedRows.length) {
        const grown = new Uint8Array(Math.max(i + 1, this.movedRows.length * 2, 64));
        grown.set(this.movedRows);
        this.movedRows = grown;
      }
      if (this.movedRows[i] === 1) continue;
      this.movedRows[i] = 1;
      this.movedList.push(i);
    }
  }

  /** Which object is in which row, where that changed. */
  private takeRows({ gone, from, ids }: RowsNews): void {
    const leave = (row: number): void => {
      this.index.delete(this.ids[row]!);
      this.ids[row] = NO_OBJECT;
      if (row < this.motionRows.length) this.motionRows[row] = 0;
    };
    for (const row of gone) leave(row);
    for (let row = from; row < this.ids.length; row += 1) if (this.ids[row] !== NO_OBJECT) leave(row);
    this.ids.length = Math.min(from, this.ids.length);
    for (const id of ids) this.index.set(id, this.ids.push(id) - 1);
  }

  /** The transforms, with room for `rows` of them. */
  private roomFor(rows: number): Float64Array<ArrayBufferLike> {
    if (this.xf.length < rows * STEP_PAIR_STRIDE) {
      const grown = new Float64Array(Math.ceil(rows * ROOM_OVER) * STEP_PAIR_STRIDE);
      grown.set(this.xf);
      this.xf = grown;
    }
    return this.xf;
  }

  /** Apply one frame of the worker; its own alpha is drawn at page time `now` (seconds). */
  apply(s: FrameState, now = 0): void {
    this.seq = s.seq;
    this.stepIndex = s.stepIndex;
    this.simTime = s.simTime;
    this.clock = { alpha: s.alpha, rate: s.rate, at: now, ahead: s.ahead ?? 0 };
    this.alpha = s.alpha;
    this.frameCount = s.frameCount;
    this.state = s.state;
    if (this.pausedSet !== null && s.seq <= this.pausedSet.untilSeq) this.paused = this.pausedSet.value;
    else {
      this.pausedSet = null;
      this.paused = s.paused;
    }
    if (this.heldSet !== null && s.seq <= this.heldSet.untilSeq) this.debugHeld = this.heldSet.value;
    else {
      this.heldSet = null;
      this.debugHeld = s.debugHeld;
    }
    if (s.rows !== undefined) this.takeRows(s.rows);
    // What moved since the presenter last read it (`takeMoved`).
    const changed = s.xfIdx ?? s.xfMoved;
    if (changed !== undefined) this.noteMoved(changed);
    else if (s.xf !== undefined || s.xfShared !== undefined) this.allMoved = true;
    if (s.xf !== undefined) {
      // The replaced buffer goes back to the worker with the next tick (no garbage per frame).
      if (this.xf.byteLength > 0 && this.spare === null && !isShared(this.xf.buffer)) this.spare = this.xf.buffer as ArrayBuffer;
      this.xf = s.xf;
    } else if (s.xfIdx !== undefined && s.xfVal !== undefined) {
      const xf = this.roomFor(this.ids.length);
      for (let j = 0; j < s.xfIdx.length; j += 1) xf.set(s.xfVal.subarray(j * STEP_PAIR_STRIDE, (j + 1) * STEP_PAIR_STRIDE), s.xfIdx[j]! * STEP_PAIR_STRIDE);
    } else if (s.xfShared !== undefined) {
      if (s.xfShared.buffer !== undefined) this.sharedSab = s.xfShared.buffer;
      if (this.sharedSab !== null) this.xf = new Float64Array(this.sharedSab, s.xfShared.slot * s.xfShared.slotFloats * 8, s.xfShared.count * STEP_PAIR_STRIDE);
    }
    // Which rows move between draws: the changed ones again, every one when all of them are new.
    const rows = this.rowCount();
    if (changed !== undefined) {
      for (let k = 0; k < changed.length; k += 1) if (changed[k]! < rows) this.noteMotion(changed[k]!);
    } else if (s.xf !== undefined || s.xfShared !== undefined) {
      this.motionRows.fill(0);
      this.motionList.length = 0;
      for (let i = 0; i < rows; i += 1) this.noteMotion(i);
    }
    if (s.hidden !== undefined) this.hidden = new Set(s.hidden);
    if (s.inactive !== undefined) this.inactive = new Set(s.inactive);
    if (s.lights !== undefined) this.lights = new Map(s.lights);
    if (s.fogVolumes !== undefined) this.written = { ...this.written, fogVolumes: new Map(s.fogVolumes) };
    if (s.interactors !== undefined) this.written = { ...this.written, interactors: new Map(s.interactors) };
    if (s.sprites !== undefined) this.written = { ...this.written, sprites: new Map(s.sprites) };
    if (s.parts !== undefined) this.written = { ...this.written, parts: { revision: this.written.parts.revision + 1, slots: new Map(s.parts) } };
    for (const [id, p] of s.pictures ?? []) {
      const last = this.pictures.get(id);
      if (p === null) this.pictures.delete(id);
      else if (typeof p !== 'number') this.pictures.set(id, p);
      else if (last !== undefined) this.pictures.set(id, { ...last, step: p });
    }
    if (s.swaps !== undefined) this.swapEntities = new Map(s.swaps.entities);
    if (s.looks !== undefined) this.looks = new Map(s.looks);
    for (const [id, p] of s.poses ?? []) {
      if (p === null) this.poses.delete(id);
      else this.poses.set(id, p);
    }
    if (s.counters !== undefined) this.counters = s.counters;
    if (s.healths !== undefined) this.healths = s.healths;
    if (s.listed !== undefined) this.listed = s.listed;
    if (s.sceneSet !== undefined) {
      const w = s.sceneSet;
      const present = new Set<string>();
      this.pinned = new Map(w.batches.filter((b) => b.pinned !== undefined).map((b) => [b.sceneId, b.pinned!]));
      const batches = w.batches.map((b) => {
        present.add(b.sceneId);
        if (b.entities !== undefined) this.batchEntities.set(b.sceneId, b.entities);
        return Object.freeze({ sceneId: b.sceneId, start: b.start, entities: this.batchEntities.get(b.sceneId) ?? [] });
      });
      for (const id of [...this.batchEntities.keys()]) if (!present.has(id)) this.batchEntities.delete(id);
      const tokens = new Map<number, SceneEntities[number]>();
      const spawned: SceneEntities[number][] = [];
      for (const s of w.spawned) {
        const e = s.e !== undefined ? deepFreeze(s.e) : this.spawnedByToken.get(s.k);
        if (e === undefined) continue;
        tokens.set(s.k, e);
        spawned.push(e);
      }
      this.spawnedByToken = tokens;
      this.sceneSet = Object.freeze({ revision: w.revision, batches: Object.freeze(batches), status: Object.freeze({ ...w.status }), spawned: Object.freeze(spawned) }) as unknown as SceneSetView;
    }
    // Bounded like the runtime's own queues (the newest 256 audio commands, the newest
    // 256 effect requests): a page that does not take them (headless, no adapter) never grows.
    if (s.audio !== undefined) {
      for (const a of s.audio) this.audio.push(a);
      if (this.audio.length > MIRROR_AUDIO_LIMIT) this.audio.splice(0, this.audio.length - MIRROR_AUDIO_LIMIT);
    }
    if (s.effects !== undefined) {
      for (const e of s.effects) this.effects.push(e);
      if (this.effects.length > MIRROR_EFFECT_LIMIT) this.effects.splice(0, this.effects.length - MIRROR_EFFECT_LIMIT);
    }
    if (s.water !== undefined) {
      this.water.push(...s.water);
      if (this.water.length > MIRROR_WATER_LIMIT) this.water.splice(0, this.water.length - MIRROR_WATER_LIMIT);
    }
    if (s.decals !== undefined) {
      for (const d of s.decals) this.decals.push(d);
      if (this.decals.length > MIRROR_EFFECT_LIMIT) this.decals.splice(0, this.decals.length - MIRROR_EFFECT_LIMIT);
    }
    this.views.apply(s);
    if (s.players !== undefined) this.players = s.players;
    if (s.here !== undefined) this.here = s.here;
    if (s.online !== undefined) this.online = s.online;
    if (s.env !== undefined) this.env = s.env;
    if (s.saveReq !== undefined) for (const r of s.saveReq) this.saveReq.push(r);
    if (s.appReq !== undefined) this.appReq = { quit: s.appReq.quit || this.appReq?.quit === true, shaders: s.appReq.shaders || this.appReq?.shaders === true };
    if (s.assetReq !== undefined) for (const r of s.assetReq) this.assetReq.push(r);
    if (s.problems !== undefined) for (const p of s.problems) this.problems.push(p);
    // A terrain's collision ring and each scatter copy cell: the latest of each.
    if (s.mat !== undefined) {
      for (const c of s.mat) {
        const k = materialChangeKey(c);
        this.mat.delete(k);
        this.mat.set(k, c);
      }
    }
    if (s.rb !== undefined) this.asked.bindings = waiting(this.asked.bindings, s.rb, BINDING_REQUESTS_WAITING);
    if (s.pads !== undefined) this.asked.pads = waiting(this.asked.pads, s.pads, PAD_REQUESTS_MAX);
    if (s.ui !== undefined) {
      this.ui = mergeUiOutput(this.ui, s.ui);
      this.uiView = applyUiOutput(this.uiView, s.ui);
    }
    if (s.cursor !== undefined) this.cursor = s.cursor;
    if (s.pointer !== undefined) this.pointer = s.pointer;
    if (s.diag !== undefined) this.diag = s.diag;
    if (s.memoryBytes !== undefined) this.memoryBytes = s.memoryBytes;
    if (s.debugCommands !== undefined) this.debugCommands = s.debugCommands;
    if (s.mode !== undefined) this.mode = s.mode;
    if (s.sockets !== undefined) this.sockets = deepFreeze(s.sockets);
    if (s.tl !== undefined) this.timeline = s.tl === null ? null : deepFreeze(s.tl);
    if (s.sl !== undefined) this.loading = deepFreeze(s.sl);
  }
}

/** The runtime's own bounds for queued sound and effect requests. */
export const MIRROR_AUDIO_LIMIT = AUDIO_MAX_QUEUED_COMMANDS;
/** Water surfaces a page that draws none keeps at most (two seconds of them). */
const MIRROR_WATER_LIMIT = 2 * SETTLE_TICK_HZ;
export const MIRROR_EFFECT_LIMIT = EFFECT_MAX_QUEUED_REQUESTS;

/** What one of a mirror's presentation lists held; it starts again empty. */
export function takeList<K extends 'audio' | 'effects' | 'decals' | 'water'>(mirror: FrameMirror, list: K): FrameMirror[K] {
  const out = mirror[list];
  mirror[list] = [] as unknown as FrameMirror[K];
  return out;
}

function readTransform(x: ArrayLike<number>, o: number, out: { position: number[]; rotation: number[]; scale: number[] }): void {
  out.position[0] = x[o]!;
  out.position[1] = x[o + 1]!;
  out.position[2] = x[o + 2]!;
  out.rotation[0] = x[o + 3]!;
  out.rotation[1] = x[o + 4]!;
  out.rotation[2] = x[o + 5]!;
  out.rotation[3] = x[o + 6]!;
  out.scale[0] = x[o + 7]!;
  out.scale[1] = x[o + 8]!;
  out.scale[2] = x[o + 9]!;
}

function isShared(b: ArrayBufferLike): boolean {
  const Sab = (globalThis as SharedGlobal).SharedArrayBuffer;
  return typeof Sab === 'function' && b instanceof Sab;
}
