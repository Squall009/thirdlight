/**
 * HTTP payload types + strict validators: establish / re-attach, the command
 * envelope pre-check, admin operations, play start and screenshot.
 *
 * All payloads are strict JSON (unknown fields rejected).
 * The command envelope is delegated to the workspace pipeline for the
 * authoritative validation (strict byte parse first, then the command
 * pipeline) — the pre-check here only routes on `op`.
 *
 * Pure: no I/O.
 */
import { ID_RE, MAX_LEN, MAX_LOCAL_PLAYERS, startingRoster, type RosterJoinEntry } from '@thirdlight/project-model/limits';
import { netLinkConditionsOf, netSourcesOf, PROJECT_SAVE_FORMAT, SCRIPT_SAVE_LIMITS, type NetEndpointSource } from '@thirdlight/project-model/limits';
import type { NetLinkConditions } from '@thirdlight/project-model';

export { PROJECT_SAVE_FORMAT };
import { MUTATION_OPS, QUERY_OPS, STRUCTURE_OPS, VOXEL_WORLD_OPS } from '@thirdlight/commands/mutation-ops';
import {
  isPlaySessionId,
  isProjectId,
  isSessionId,
  REQUEST_ID_RE,
} from './ids';
import { sessionError } from './errors';
import {
  checkField,
  checkOptionalObject,
  checkShape,
  isPlainObject,
  isStringNoControl,
  type FieldErrorResult,
  type FieldVerdict,
} from './strict';

// ---- POST /api/v1/sessions --------------------------------

export interface EstablishRequest {
  projectId: string;
  sessionId: string;
  clientInfo?: { kind: 'browser'; label?: string };
  /** The play this page runs already: it lost its connection and comes back (absent: it runs none). */
  playSessionId?: string;
}

const ESTABLISH_FIELDS = new Map([
  ['projectId', 'string (the project id syntax)'],
  ['sessionId', 'string (sess- + 32 hex)'],
  ['clientInfo', '{ kind: "browser", label?: string ≤ 128 }'],
  ['playSessionId', 'string (play- + 32 hex), the play this page runs already'],
]);
const CLIENT_INFO_FIELDS = new Map([
  ['kind', '"browser"'],
  ['label', 'string 1–128, no control chars'],
]);

export function parseEstablishRequest(value: unknown):
  | { ok: true; request: EstablishRequest }
  | { ok: false; error: import('./errors').SessionError } {
  const shape = checkShape(value, '', ESTABLISH_FIELDS, ['projectId', 'sessionId']);
  if (!shape.ok) return { ok: false, error: shape.error };
  const obj = shape.value;
  const pid = checkField(obj, 'projectId', '', 'project ID', (v) =>
    isProjectId(v) ? null : { problem: 'projectId must match the project-model ID syntax', kind: 'value' },
  );
  if (!pid.ok) return { ok: false, error: pid.error };
  const sid = checkField(obj, 'sessionId', '', 'sess- + 32 lowercase hex', (v) =>
    isSessionId(v) ? null : { problem: 'sessionId must be sess- + 32 lowercase hex', kind: 'value' },
  );
  if (!sid.ok) return { ok: false, error: sid.error };
  let clientInfo: EstablishRequest['clientInfo'];
  if (obj.clientInfo !== undefined) {
    const ci = checkOptionalObject(obj, 'clientInfo', '', CLIENT_INFO_FIELDS, ['kind']);
    if (!ci.ok) return { ok: false, error: ci.error };
    const kind = checkField(ci.value, 'kind', '/clientInfo', '"browser" (the only M1 session kind)', (v) =>
      v === 'browser' ? null : { problem: 'clientInfo.kind must be "browser"', kind: 'value' },
    );
    if (!kind.ok) return { ok: false, error: kind.error };
    let label: string | undefined;
    if (ci.value.label !== undefined) {
      const lb = checkField(ci.value, 'label', '/clientInfo', 'string 1–128, no control chars', (v) =>
        isStringNoControl(v) ? null : { problem: 'clientInfo.label must be 1–128 chars with no control chars', kind: 'type' },
      );
      if (!lb.ok) return { ok: false, error: lb.error };
      label = lb.value as string;
    }
    clientInfo = label === undefined ? { kind: 'browser' } : { kind: 'browser', label };
  }
  if (obj.playSessionId !== undefined) {
    const play = checkField(obj, 'playSessionId', '', 'play- + 32 lowercase hex', (v) =>
      isPlaySessionId(v) ? null : { problem: 'playSessionId must be play- + 32 lowercase hex', kind: 'value' },
    );
    if (!play.ok) return { ok: false, error: play.error };
  }
  return {
    ok: true,
    request: { projectId: obj.projectId as string, sessionId: obj.sessionId as string, clientInfo, ...(obj.playSessionId !== undefined ? { playSessionId: obj.playSessionId as string } : {}) },
  };
}

// ---- POST /api/v1/projects/:projectId/play ---------------

export interface PlayStartRequest {
  demo: boolean;
  /** Optional: the authoring session (browser) the play must run in. */
  sessionId?: string;
  /** A test/debug start (absent: the game starts as it always does). */
  start?: PlayStartOptions;
}

/** A place the player character starts at: where it stands (world metres, its feet) and the way it faces. */
export interface PlayStartPlace {
  position: [number, number, number];
  /** Degrees about +Y (0 faces +Z, 90 +X; absent: the way the character is authored). */
  yaw?: number;
}

/**
 * Where Play starts and with what — a scene, a place in it, a game mode, script
 * variables (what the scripts' `ctx.save` holds from step 0) and/or a
 * project save (a save document, or one of the page's project save
 * slots). The
 * backend resolves them against the project (`RuntimeSnapshotDoc.start`).
 */
export interface PlayStartOptions {
  sceneId?: string;
  /** Where the player character starts, in place of a player spawn (in `sceneId`'s world; absent: the start scenes'). */
  place?: PlayStartPlace;
  mode?: string;
  /** Who is in the game when it starts, in place of the project's player settings' own start. */
  players?: readonly RosterJoinEntry[];
  variables?: Record<string, unknown>;
  save?: Record<string, unknown>;
  /** '1'–'99': a project save slot. */
  saveSlot?: string;
  /** Where this play's simulation runs (a worker or the page's main thread), over the project's `sim_thread`. */
  threads?: 'worker' | 'single';
  /** The network link conditions of this play (delay, jitter, bandwidth, a forced disconnect; seeded). */
  link?: NetLinkConditions;
  /** Where each named endpoint connects for this play: live, a recording, or a mock server script (a test setting). */
  net?: Readonly<Record<string, NetEndpointSource>>;
}

// ---- GET /api/v1/projects/:projectId/play/progress ---------

/**
 * Where the project's Play start is while its answer is awaited: the stage being prepared (`stage`, a start stage or
 * `closure.<stage>`; `what` says it in words), the time since the start and in that stage, and the stages done with
 * their ms (the start answer's `timings` so far). `starting: false`: no start is under way.
 */
export type PlayStartProgress =
  | { readonly ok: true; readonly starting: false }
  | { readonly ok: true; readonly starting: true; readonly stage: string; readonly what: string; readonly elapsedMs: number; readonly stageMs: number; readonly done: Readonly<Record<string, number>> };

/** The bounds of the start options' variables: the script save's own. */
export const PLAY_START_VARIABLES_MAX = SCRIPT_SAVE_LIMITS.keys;
export const PLAY_START_VARIABLE_MAX_CHARS = SCRIPT_SAVE_LIMITS.valueChars;
const PLAY_VARIABLE_KEY_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const PLAY_SCENE_ID_RE = ID_RE;
const PLAY_MODE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
/** A project save document (`format: "thirdlight.save"`) may be as large as a save slot (1 MiB; the request body bound applies too). */
export const PLAY_START_PROJECT_SAVE_MAX_BYTES = 1_048_576;
const PLAY_SAVE_SLOT_RE = /^[1-9][0-9]?$/;

const PLAY_START_FIELDS = new Map([
  ['options', '{ demo?: boolean, sceneId?, place?, mode?, players?, variables?, save?, saveSlot?, threads?, link?, net? }'],
  ['sessionId', 'sess- + 32 hex (optional: the browser session to play in)'],
]);
const PLAY_OPTIONS_FIELDS = new Map([
  ['demo', 'boolean (default true)'],
  ['sceneId', 'a scene id: Play starts there'],
  ['place', '{ position: [x, y, z], yaw? }: the player character starts standing there (world metres; yaw in degrees about +Y)'],
  ['mode', 'a game mode id (checked once the project has game modes)'],
  ['players', `who is there when the game starts: a number (that many at this machine, at most ${MAX_LOCAL_PLAYERS}) or [{ slot, name? }]`],
  ['variables', `{ key: JSON value } (at most ${PLAY_START_VARIABLES_MAX}; what the scripts' ctx.save holds from step 0)`],
  ['save', 'a project save document { format: "thirdlight.save", version, doc, ... } (at most 1 MiB)'],
  ['saveSlot', '1-99 (a project save slot)'],
  ['threads', '"worker" | "single": where the simulation runs for this play (absent: the project setting sim_thread)'],
  ['link', '{ delayMs?, jitterMs?, bandwidthBytesPerSecond?, disconnectAfterS?, seed? }: the network link conditions of this play'],
  ['net', '{ endpointId: { source: "live" } | { source: "recording", file (a recorded run in the game folder), connection? } | { source: "mock", script (a server module in the game folder) } }: where each endpoint connects for this play'],
]);

/** Validate the start fields of the play-start options (pure). */
function parsePlayStartOptions(o: Record<string, unknown>): { ok: true; start: PlayStartOptions | undefined } | { ok: false; error: import('./errors').SessionError } {
  const bad = (path: string, message: string) => ({ ok: false as const, error: sessionError('field_value', 'validation', message, { path }) });
  const start: PlayStartOptions = {};
  if (o.sceneId !== undefined) {
    if (typeof o.sceneId !== 'string' || !PLAY_SCENE_ID_RE.test(o.sceneId)) return bad('/options/sceneId', 'options.sceneId must be a scene id');
    start.sceneId = o.sceneId;
  }
  if (o.place !== undefined) {
    const p = o.place;
    if (!isPlainObject(p) || Object.keys(p).some((k) => k !== 'position' && k !== 'yaw')) return bad('/options/place', 'options.place must be { position: [x, y, z], yaw? }');
    const at = p.position;
    if (!Array.isArray(at) || at.length !== 3 || !at.every((v) => typeof v === 'number' && Math.abs(v) <= MAX_LEN)) return bad('/options/place/position', `options.place.position must be three numbers of at most ${MAX_LEN} either way (world metres)`);
    if (p.yaw !== undefined && !(typeof p.yaw === 'number' && Math.abs(p.yaw) <= 360)) return bad('/options/place/yaw', 'options.place.yaw must be a number -360 to 360 (degrees about +Y)');
    start.place = { position: [at[0] as number, at[1] as number, at[2] as number], ...(p.yaw !== undefined ? { yaw: p.yaw as number } : {}) };
  }
  if (o.mode !== undefined) {
    if (typeof o.mode !== 'string' || !PLAY_MODE_ID_RE.test(o.mode)) return bad('/options/mode', 'options.mode must be a game mode id (1-64 of A-Z a-z 0-9 _ . : -)');
    start.mode = o.mode;
  }
  if (o.players !== undefined) {
    const p = startingRoster(o.players);
    if (!p.ok) return bad(`/options/players${p.field === '' ? '' : `/${p.field}`}`, `options.players: ${p.message}`);
    start.players = p.players;
  }
  if (o.variables !== undefined) {
    const v = o.variables;
    if (!isPlainObject(v) || Object.keys(v).length > PLAY_START_VARIABLES_MAX) return bad('/options/variables', `options.variables must map at most ${PLAY_START_VARIABLES_MAX} keys to JSON values`);
    for (const [k, value] of Object.entries(v)) {
      let text: string | undefined;
      try {
        text = JSON.stringify(value);
      } catch {
        text = undefined;
      }
      if (!PLAY_VARIABLE_KEY_RE.test(k)) return bad(`/options/variables/${k.slice(0, 64)}`, 'a variable key is 1-64 of A-Z a-z 0-9 _ . : -');
      if (text === undefined || text.length > PLAY_START_VARIABLE_MAX_CHARS) return bad(`/options/variables/${k}`, `a variable value is JSON of at most ${PLAY_START_VARIABLE_MAX_CHARS} characters`);
    }
    start.variables = v;
  }
  if (o.save !== undefined) {
    const s = o.save;
    // A project save document (its content is checked against the project's schema by the backend and the game).
    if (!isPlainObject(s) || s.format !== PROJECT_SAVE_FORMAT || !Number.isInteger(s.version) || (s.version as number) < 1 || !('doc' in s)) return bad('/options/save', 'options.save must be a project save document { format: "thirdlight.save", version, doc, playSeconds?, sections? }');
    if (new TextEncoder().encode(JSON.stringify(s)).length > PLAY_START_PROJECT_SAVE_MAX_BYTES) return bad('/options/save', `options.save is larger than ${PLAY_START_PROJECT_SAVE_MAX_BYTES} bytes`);
    start.save = s;
  }
  if (o.saveSlot !== undefined) {
    if (typeof o.saveSlot !== 'string' || !PLAY_SAVE_SLOT_RE.test(o.saveSlot)) return bad('/options/saveSlot', 'options.saveSlot must be a project save slot 1-99');
    start.saveSlot = o.saveSlot;
  }
  if (o.threads !== undefined) {
    // A play-test's threading mode (the page URL flag ?threads= still wins, as over the setting).
    if (o.threads !== 'worker' && o.threads !== 'single') return bad('/options/threads', 'options.threads must be "worker" or "single"');
    start.threads = o.threads;
  }
  if (o.link !== undefined) {
    const l = netLinkConditionsOf(o.link);
    if (!l.ok) return bad(`/options/link${l.path}`, `options.link: ${l.message}`);
    start.link = l.value;
  }
  if (o.net !== undefined) {
    const n = netSourcesOf(o.net);
    if (!n.ok) return bad(`/options/net${n.path}`, `options.net: ${n.message}`);
    start.net = n.value;
  }
  if (start.save !== undefined && start.saveSlot !== undefined) return bad('/options/saveSlot', 'give options.save or options.saveSlot, not both');
  const where = start.sceneId !== undefined ? 'sceneId' : start.place !== undefined ? 'place' : null;
  if (where !== null && (start.save !== undefined || start.saveSlot !== undefined)) return bad(`/options/${where}`, `a save decides where the game continues: give options.${where} or a save, not both`);
  return { ok: true, start: Object.keys(start).length > 0 ? start : undefined };
}

export function parsePlayStartRequest(value: unknown):
  | { ok: true; request: PlayStartRequest }
  | { ok: false; error: import('./errors').SessionError } {
  // Absent body is allowed (options optional) — the HTTP layer normalizes
  // an empty body to {} before calling this.
  const shape = checkShape(value ?? {}, '', PLAY_START_FIELDS, []);
  if (!shape.ok) return { ok: false, error: shape.error };
  const options = checkOptionalObject(shape.value, 'options', '', PLAY_OPTIONS_FIELDS, []);
  if (!options.ok) return { ok: false, error: options.error };
  let demo = true;
  if (options.value.demo !== undefined) {
    const dv = checkField(options.value, 'demo', '/options', 'boolean', (v) =>
      typeof v === 'boolean' ? null : { problem: 'options.demo must be a boolean', kind: 'type' },
    );
    if (!dv.ok) return { ok: false, error: dv.error };
    demo = dv.value as boolean;
  }
  const started = parsePlayStartOptions(options.value);
  if (!started.ok) return started;
  const sid = shape.value.sessionId;
  if (sid !== undefined && !isSessionId(sid)) {
    return { ok: false, error: sessionError('invalid_request', 'validation', 'sessionId must be sess- + 32 hex', { path: '/sessionId' }) };
  }
  return { ok: true, request: { demo, ...(typeof sid === 'string' ? { sessionId: sid } : {}), ...(started.start !== undefined ? { start: started.start } : {}) } };
}

// ---- POST …/play/:playSessionId/screenshot -----------------

/** Screenshot width bounds (default 1024, max 2048, min 256). */
export const SCREENSHOT_MAX_WIDTH_MIN = 256;
export const SCREENSHOT_MAX_WIDTH_MAX = 2048;
export const SCREENSHOT_MAX_WIDTH_DEFAULT = 1024;
/**
 * The screenshot answer's bound: data URL characters (a base64 PNG). The one
 * bound every hop applies — the preview shrinks a capture to fit it, the
 * bridge's screenshot rule and the backend's reply check it — so an answer
 * the preview sends is never refused further along.
 */
export const SCREENSHOT_DATA_URL_MAX = 1024 * 1024;
/** The longest `stale` note a screenshot answer carries (why the canvas may hold an older frame, with the frames). */
export const SCREENSHOT_STALE_MAX = 256;

export interface ScreenshotRequest {
  maxWidth: number;
  /** The game's UI and overlays drawn over the frame (absent: true); false: the rendered frame alone. */
  ui?: boolean;
}

const SCREENSHOT_FIELDS = new Map([['maxWidth', `integer ${SCREENSHOT_MAX_WIDTH_MIN}–${SCREENSHOT_MAX_WIDTH_MAX}`], ['ui', 'boolean']]);

export function parseScreenshotRequest(value: unknown):
  | { ok: true; request: ScreenshotRequest }
  | { ok: false; error: import('./errors').SessionError } {
  const shape = checkShape(value ?? {}, '', SCREENSHOT_FIELDS, []);
  if (!shape.ok) return { ok: false, error: shape.error };
  const ui = shape.value.ui;
  if (ui !== undefined && typeof ui !== 'boolean') return { ok: false, error: sessionError('invalid_request', 'validation', 'ui must be true or false', { path: '/ui' }) };
  const withUi = ui === false ? { ui: false } : {};
  if (shape.value.maxWidth === undefined) {
    return { ok: true, request: { maxWidth: SCREENSHOT_MAX_WIDTH_DEFAULT, ...withUi } };
  }
  const mw = checkField(shape.value, 'maxWidth', '', `integer ${SCREENSHOT_MAX_WIDTH_MIN}–${SCREENSHOT_MAX_WIDTH_MAX}`, (v) => {
    if (typeof v !== 'number' || !Number.isInteger(v)) return { problem: 'maxWidth must be an integer', kind: 'type' };
    if (v < SCREENSHOT_MAX_WIDTH_MIN || v > SCREENSHOT_MAX_WIDTH_MAX) {
      return { problem: `maxWidth must be in [${SCREENSHOT_MAX_WIDTH_MIN}, ${SCREENSHOT_MAX_WIDTH_MAX}]`, kind: 'value' };
    }
    return null;
  });
  if (!mw.ok) return { ok: false, error: mw.error };
  return { ok: true, request: { maxWidth: mw.value as number, ...withUi } };
}

// ---- POST /api/v1/admin/projects ---------------------------

export interface AdminCreateProjectRequest {
  projectId: string;
  name: string;
  /** Optional template/sample id to create the project from. */
  template?: string;
  /** Optional absolute server folder: the project is there (marker + thirdlight/) instead of the data root. */
  folder?: string;
}

const ADMIN_CREATE_FIELDS = new Map([
  ['projectId', 'string (the project id syntax)'],
  ['name', 'string 1–128, no control chars'],
  ['template', 'string (template id), optional'],
  ['folder', 'absolute server folder path, optional'],
]);

export function parseAdminCreateProjectRequest(value: unknown):
  | { ok: true; request: AdminCreateProjectRequest }
  | { ok: false; error: import('./errors').SessionError } {
  const shape = checkShape(value ?? {}, '', ADMIN_CREATE_FIELDS, ['projectId', 'name']);
  if (!shape.ok) return { ok: false, error: shape.error };
  const pid = checkField(shape.value, 'projectId', '', 'project ID', (v) =>
    isProjectId(v) ? null : { problem: 'projectId must match the project-model ID syntax', kind: 'value' },
  );
  if (!pid.ok) return { ok: false, error: pid.error };
  const name = checkField(shape.value, 'name', '', 'string 1–128, no control chars', (v) =>
    isStringNoControl(v) ? null : { problem: 'name must be 1–128 chars with no control chars', kind: 'type' },
  );
  if (!name.ok) return { ok: false, error: name.error };
  const template = shape.value.template;
  if (template !== undefined && !isProjectId(template)) {
    return { ok: false, error: sessionError('invalid_request', 'validation', 'template must be a template id', { path: '/template' }) };
  }
  const folder = shape.value.folder;
  if (folder !== undefined && (typeof folder !== 'string' || folder.length === 0 || folder.length > 1024 || !folder.startsWith('/'))) {
    return { ok: false, error: sessionError('invalid_request', 'validation', 'folder must be an absolute path on the server', { path: '/folder' }) };
  }
  return {
    ok: true,
    request: {
      projectId: shape.value.projectId as string,
      name: shape.value.name as string,
      ...(typeof template === 'string' ? { template } : {}),
      ...(typeof folder === 'string' ? { folder } : {}),
    },
  };
}

/**
 * Strict no-argument admin body (admin routes without arguments): exactly `{}` — no fields (unknown fields rejected). An
 * empty body is normalized to `{}` by the HTTP layer before this.
 */
export function parseAdminNoArgsBody(value: unknown): FieldErrorResult {
  return checkShape(value ?? {}, '', new Map(), []);
}

// ---- POST /api/v1/admin/projects/:projectId/export -------

/** The platforms a desktop build is made for (Linux x64 is also the Steam Deck's). */
export const DESKTOP_PLATFORMS = ['windows-x64', 'linux-x64'] as const;
export type DesktopPlatform = (typeof DESKTOP_PLATFORMS)[number];
/** The platforms a dedicated server is packed for (ARM: small home machines and many rented ones). */
export const SERVER_PLATFORMS = ['windows-x64', 'linux-x64', 'linux-arm64'] as const;
export type ServerPlatform = (typeof SERVER_PLATFORMS)[number];

/** The export route's body: `{}` for the web export alone, or also what is packed from it for the named platforms: programs to play it with, and dedicated servers others join (a game with online play). */
export interface AdminExportRequest {
  desktop?: { platforms: DesktopPlatform[] };
  server?: { platforms: ServerPlatform[] };
}

const PACKED = { desktop: DESKTOP_PLATFORMS, server: SERVER_PLATFORMS } as const;
const platformsWanted = (known: readonly string[]): string => `(${known.map((p) => `"${p}"`).join(' | ')})[], 1–${known.length}, no repeats`;
const ADMIN_EXPORT_FIELDS = new Map(Object.entries(PACKED).map(([kind, known]) => [kind, `{ platforms: ${platformsWanted(known)} }, optional`]));

export function parseAdminExportRequest(value: unknown):
  | { ok: true; request: AdminExportRequest }
  | { ok: false; error: import('./errors').SessionError } {
  const shape = checkShape(value ?? {}, '', ADMIN_EXPORT_FIELDS, []);
  if (!shape.ok) return { ok: false, error: shape.error };
  const request: { [kind: string]: { platforms: string[] } } = {};
  for (const [kind, known] of Object.entries(PACKED) as [keyof typeof PACKED, readonly string[]][]) {
    const asked = shape.value[kind];
    if (asked === undefined) continue;
    const expected = platformsWanted(known);
    const inner = checkShape(asked, `/${kind}`, new Map([['platforms', expected]]), ['platforms']);
    if (!inner.ok) return { ok: false, error: inner.error };
    const { platforms } = inner.value;
    if (!Array.isArray(platforms) || platforms.length === 0 || platforms.length > known.length) {
      return { ok: false, error: sessionError('invalid_request', 'validation', `${kind}.platforms must be ${expected}`, { path: `/${kind}/platforms`, expected }) };
    }
    for (let i = 0; i < platforms.length; i += 1) {
      const p: unknown = platforms[i];
      if (!(known as readonly unknown[]).includes(p) || platforms.indexOf(p) !== i) {
        return { ok: false, error: sessionError('invalid_request', 'validation', `${kind}.platforms[${i}] must be one of ${known.join(', ')}, named once`, { path: `/${kind}/platforms/${i}`, found: String(p), expected }) };
      }
    }
    request[kind] = { platforms: platforms as string[] };
  }
  return { ok: true, request: request as AdminExportRequest };
}

// ---- POST /api/v1/projects/:projectId/commands ------------

// The query ops are the commands package's one list (`QUERY_OPS`), re-exported here for the wire's clients.
export { QUERY_OPS };
// The voxel world ops ride the same route and envelope; the backend hands them to the workspace's voxel worlds.
const ALL_OPS: readonly string[] = [...MUTATION_OPS, ...VOXEL_WORLD_OPS, ...STRUCTURE_OPS, ...QUERY_OPS];

/**
 * Command envelope pre-check: the body is a commands.md
 * envelope; this pre-check only verifies it is an object carrying a
 * string `op` so the router can dispatch to the workspace pipeline (the
 * authoritative validator). Anything else is a
 * session-layer `invalid_request`.
 */
export function parseCommandEnvelope(value: unknown):
  | { ok: true; op: string }
  | { ok: false; error: import('./errors').SessionError } {
  if (!isPlainObject(value)) {
    return {
      ok: false,
      error: {
        code: 'invalid_request',
        cls: 'validation',
        message: 'command body must be a JSON object (a commands.md envelope)',
        path: '',
        expected: 'commands.md envelope object',
      },
    };
  }
  const op = (value as Record<string, unknown>).op;
  if (typeof op !== 'string' || !ALL_OPS.includes(op)) {
    return {
      ok: false,
      error: {
        code: 'invalid_request',
        cls: 'validation',
        message: `op must be one of the accepted ops (got ${JSON.stringify(String(op)).slice(0, 64)})`,
        path: '/op',
        expected: `one of: ${ALL_OPS.join(', ')}`,
      },
    };
  }
  // requestId, when present, must at least be a string (syntax is the
  // pipeline's).
  const rid = (value as Record<string, unknown>).requestId;
  if (rid !== undefined && typeof rid !== 'string') {
    return {
      ok: false,
      error: {
        code: 'invalid_request',
        cls: 'validation',
        message: 'requestId must be a string when present',
        path: '/requestId',
        expected: 'req- + 32 hex',
      },
    };
  }
  if (typeof rid === 'string' && !REQUEST_ID_RE.test(rid)) {
    return {
      ok: false,
      error: {
        code: 'invalid_request',
        cls: 'validation',
        message: 'requestId must be req- + 32 hex',
        path: '/requestId',
        expected: REQUEST_ID_RE.source,
      },
    };
  }
  return { ok: true, op };
}

export function isMutationOp(op: string): boolean {
  return (MUTATION_OPS as readonly string[]).includes(op);
}
export { ALL_OPS as ALL_COMMAND_OPS };