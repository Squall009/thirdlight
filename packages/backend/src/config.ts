/**
 * Backend configuration + the owner-issued token store (tokens are issued by
 * the owner's deployment — no issuance/refresh endpoint) + a test-only
 * timeouts seam (the default constants stand in production).
 */
import { studioAddress } from './studio-client';
import { parseCidrList } from './trusted';
import { PLAY_CONTENT_GRACE_SECONDS, PLAY_CONTENT_TTL_SECONDS, sessionError } from '@thirdlight/protocol';
import type { SessionError } from '@thirdlight/protocol';

/** The session timeouts (normative) — the production defaults. */
export const DEFAULT_TIMEOUTS = {
  wsTokenTtlSeconds: 60,
  silentDropSeconds: 60,
  presentTimeoutSeconds: 15,
  inactivityTtlSeconds: 30 * 60,
  playContentTtlSeconds: PLAY_CONTENT_TTL_SECONDS,
  playContentGraceSeconds: PLAY_CONTENT_GRACE_SECONDS,
  relayTimeoutSeconds: 10,
  stopAckTimeoutSeconds: 5,
  protocolErrorWindowSeconds: 60,
  protocolErrorLimit: 10,
} as const;

export type BackendTimeouts = typeof DEFAULT_TIMEOUTS;

export interface BackendTokenEntry {
  /** The bearer token value (owner-issued). */
  token: string;
  /** `authoring:<projectId>` or `admin`. */
  scope: string;
}

export interface BackendConfig {
  dataRoot: string;
  backendId?: string;
  processMarker?: string;
  authoringOrigin: string;
  previewOrigin: string;
  authoringBind: string;
  previewBind: string;
  authoringOrigins: string[];
  editorStaticDir: string;
  previewStaticDir: string;
  exportRoot?: string;
  /** Optional. The server backs its projects up into `dir` every so many minutes (absent: it makes no backups). */
  backups?: { dir: string; everyMinutes: number };
  /**
   * Optional. The engine installation root (the repository/install tree that
   * holds `packages/` + `node_modules/`). Used ONLY by the export route
   * (path containment + identity/reference paths). Optional; without it the
   * export route reports `unavailable`.
   */
  engineRoot?: string;
  /**
   * Optional (THIRDLIGHT_DESKTOP_CACHE). The folder the releases that builds are made of are kept in: Electron's zips
   * for desktop builds, and in `node` below it Node's archives for dedicated servers (absent:
   * `$XDG_CACHE_HOME/thirdlight/electron` and `…/node`, else `~/.cache/thirdlight/…`); never the repo or `/tmp`.
   */
  desktopCacheRoot?: string;
  /** Test-only seam: the Electron pin desktop builds check against (absent: the engine's `electron-pin.json`). */
  desktopElectronPin?: { version: string; files: Record<string, string> };
  /** Test-only seam: the Node pin dedicated servers check against (absent: the engine's `node-pin.json`). */
  serverNodePin?: { version: string; files: Record<string, string> };
  /**
   * Optional. The Blender executable FBX imports are converted with
   * (THIRDLIGHT_BLENDER; default `blender` on PATH). Without a working
   * Blender an FBX import fails with `converter_unavailable`.
   */
  blenderPath?: string;
  /**
   * A headless editor for MCP play when no browser is connected
   * (absent = on, with defaults; see headless.ts).
   */
  headless?: { enabled: boolean; libs?: string; idleMs: number };
  /** Keep the games' lists of shaders up to date by itself, once a project was left alone this long (absent: off; shader-list-keeper.ts). */
  shaderLists?: { idleMs: number };
  /**
   * Optional. Comma-separated IPv4 ranges whose requests count as the owner
   * without a token (THIRDLIGHT_TRUSTED_NETWORKS), for a single-user install
   * that is only reachable on the owner's network. See trusted.ts.
   */
  trustedNetworks?: string;
  /** Optional. Reverse proxies whose X-Forwarded-For names the client (THIRDLIGHT_TRUSTED_PROXIES). */
  trustedProxies?: string;
  /** Optional (THIRDLIGHT_STUDIO_URL). The address of Thirdlight Studio; the editor can then not set another (studio.ts). */
  studioUrl?: string;
  /**
   * Optional (THIRDLIGHT_CROSS_ORIGIN_ISOLATION=1): serve the
   * editor and the preview origin cross-origin isolated (COOP + COEP), so the
   * Play page can use SharedArrayBuffer for the simulation worker's
   * transforms. Off by default: Play then streams them as messages (the same
   * results; see docs/manual/features/physics.md).
   */
  crossOriginIsolation?: boolean;
  /**
   * Optional (THIRDLIGHT_FILE_WATCH=off → false): watch open projects'
   * folders so file checks look only at changed files (default on).
   * `maxEventsPerTurn`: the event count taken as a possible overflow of the
   * kernel's queue (a test seam; default the kernel's queue length).
   */
  fileWatch?: false | { maxEventsPerTurn?: number };
  tokens: BackendTokenEntry[];
  /** Test-only seam (`DEFAULT_TIMEOUTS` stand in production). */
  timeouts?: Partial<BackendTimeouts>;
}

/** A strict origin string: scheme + host (+ port), no trailing slash. */
const ORIGIN_RE = /^[a-z][a-z0-9+.-]*:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/i;
const BIND_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/i;

export function parseBackendConfig(value: unknown):
  | { ok: true; config: BackendConfig }
  | { ok: false; error: SessionError } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, error: sessionError('invalid_request', 'validation', 'backend config must be an object') };
  }
  const obj = value as Record<string, unknown>;
  const allowed = new Set([
    'dataRoot', 'backendId', 'processMarker',
    'authoringOrigin', 'previewOrigin', 'authoringBind', 'previewBind',
    'authoringOrigins', 'editorStaticDir', 'previewStaticDir', 'exportRoot', 'backups',
    'engineRoot', 'desktopCacheRoot', 'desktopElectronPin', 'serverNodePin', 'blenderPath', 'trustedNetworks', 'trustedProxies', 'studioUrl',
    'tokens', 'timeouts', 'headless', 'shaderLists', 'crossOriginIsolation', 'fileWatch',
  ]);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return { ok: false, error: sessionError('invalid_request', 'validation', `unknown config field "${k}"`, { path: `/${k}` }) };
    }
  }
  const str = (k: string, required: boolean): { v?: string; e?: SessionError } => {
    const v = obj[k];
    if (v === undefined) {
      if (required) return { e: sessionError('invalid_request', 'validation', `config field "${k}" is required`, { path: `/${k}` }) };
      return {};
    }
    if (typeof v !== 'string' || v.length === 0) {
      return { e: sessionError('field_type', 'validation', `config field "${k}" must be a non-empty string`, { path: `/${k}` }) };
    }
    return { v };
  };
  const dataRoot = str('dataRoot', true);
  if (dataRoot.e) return { ok: false, error: dataRoot.e };
  const backendId = str('backendId', false);
  if (backendId.e) return { ok: false, error: backendId.e };
  const processMarker = str('processMarker', false);
  if (processMarker.e) return { ok: false, error: processMarker.e };
  const authoringOrigin = str('authoringOrigin', true);
  if (authoringOrigin.e) return { ok: false, error: authoringOrigin.e };
  if (!ORIGIN_RE.test(authoringOrigin.v!)) {
    return { ok: false, error: sessionError('field_value', 'validation', 'authoringOrigin must be an exact origin (scheme + host + port, no trailing slash)', { path: '/authoringOrigin' }) };
  }
  const previewOrigin = str('previewOrigin', true);
  if (previewOrigin.e) return { ok: false, error: previewOrigin.e };
  if (!ORIGIN_RE.test(previewOrigin.v!)) {
    return { ok: false, error: sessionError('field_value', 'validation', 'previewOrigin must be an exact origin', { path: '/previewOrigin' }) };
  }
  const authoringBind = str('authoringBind', true);
  if (authoringBind.e) return { ok: false, error: authoringBind.e };
  if (!BIND_RE.test(authoringBind.v!)) {
    return { ok: false, error: sessionError('field_value', 'validation', 'authoringBind must be host:port', { path: '/authoringBind' }) };
  }
  const previewBind = str('previewBind', true);
  if (previewBind.e) return { ok: false, error: previewBind.e };
  if (!BIND_RE.test(previewBind.v!)) {
    return { ok: false, error: sessionError('field_value', 'validation', 'previewBind must be host:port', { path: '/previewBind' }) };
  }
  const editorStaticDir = str('editorStaticDir', true);
  if (editorStaticDir.e) return { ok: false, error: editorStaticDir.e };
  const previewStaticDir = str('previewStaticDir', true);
  if (previewStaticDir.e) return { ok: false, error: previewStaticDir.e };
  const exportRoot = str('exportRoot', false);
  if (exportRoot.e) return { ok: false, error: exportRoot.e };
  const engineRoot = str('engineRoot', false);
  if (engineRoot.e) return { ok: false, error: engineRoot.e };
  const blenderPath = str('blenderPath', false);
  if (blenderPath.e) return { ok: false, error: blenderPath.e };
  const desktopCacheRoot = str('desktopCacheRoot', false);
  if (desktopCacheRoot.e) return { ok: false, error: desktopCacheRoot.e };
  const pins: Partial<Pick<BackendConfig, 'desktopElectronPin' | 'serverNodePin'>> = {};
  for (const name of ['desktopElectronPin', 'serverNodePin'] as const) {
    const pin = obj[name] as { version?: unknown; files?: unknown } | undefined;
    if (pin === undefined) continue;
    if (typeof pin !== 'object' || pin === null || typeof pin.version !== 'string' || typeof pin.files !== 'object' || pin.files === null || !Object.values(pin.files).every((h) => typeof h === 'string')) {
      return { ok: false, error: sessionError('field_value', 'validation', `${name} must be { version: string, files: { <file name>: <sha256> } }`, { path: `/${name}` }) };
    }
    pins[name] = { version: pin.version, files: { ...(pin.files as Record<string, string>) } };
  }
  // authoringOrigins: non-empty exact allowlist, no wildcards.
  const ao = obj.authoringOrigins;
  if (!Array.isArray(ao) || ao.length === 0) {
    return { ok: false, error: sessionError('field_value', 'validation', 'authoringOrigins must be a non-empty array of exact Origin strings', { path: '/authoringOrigins' }) };
  }
  for (const o of ao) {
    if (typeof o !== 'string' || !ORIGIN_RE.test(o) || o.includes('*')) {
      return { ok: false, error: sessionError('field_value', 'validation', 'authoringOrigins entries must be exact origin strings (no wildcards)', { path: '/authoringOrigins' }) };
    }
  }
  // tokens: non-empty, unique (token, scope) pairs with known scopes.
  const tokensRaw = obj.tokens as unknown[];
  if (!Array.isArray(tokensRaw) || tokensRaw.length === 0) {
    return { ok: false, error: sessionError('field_value', 'validation', 'tokens must be a non-empty array of { token, scope }', { path: '/tokens' }) };
  }
  const tokens: BackendTokenEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < tokensRaw.length; i += 1) {
    const e = tokensRaw[i];
    if (typeof e !== 'object' || e === null || Array.isArray(e)) {
      return { ok: false, error: sessionError('field_type', 'validation', 'token entry must be an object', { path: `/tokens/${i}` }) };
    }
    const rec = e as Record<string, unknown>;
    const token = rec.token;
    const scope = rec.scope;
    if (
      typeof token !== 'string' || token.length < 1 || token.length > 256 ||
      /[\u0000-\u001f\u007f]/.test(token) ||
      typeof scope !== 'string' || (scope !== 'admin' && !scope.startsWith('authoring:'))
    ) {
      return {
        ok: false,
        error: sessionError('field_value', 'validation', 'token entry must be { token (1–256, no control chars), scope: "admin" | "authoring:<projectId>" }', { path: `/tokens/${i}` }),
      };
    }
    const entry: BackendTokenEntry = { token, scope };
    const key = `${entry.scope}\u0000${entry.token}`;
    if (seen.has(key)) {
      return { ok: false, error: sessionError('field_value', 'validation', 'duplicate token for the same scope', { path: `/tokens/${i}` }) };
    }
    seen.add(key);
    tokens.push(entry);
  }
  // timeouts: test-only seam — partial overrides, positive numbers.
  let timeouts: Partial<BackendTimeouts> = {};
  if (obj.timeouts !== undefined) {
    const to = obj.timeouts as Record<string, unknown>;
    if (typeof to !== 'object' || to === null || Array.isArray(to)) {
      return { ok: false, error: sessionError('field_type', 'validation', 'timeouts must be an object', { path: '/timeouts' }) };
    }
    for (const [k, v] of Object.entries(to)) {
      if (!(k in DEFAULT_TIMEOUTS)) {
        return { ok: false, error: sessionError('field_unexpected', 'validation', `unknown timeout "${k}"`, { path: `/timeouts/${k}` }) };
      }
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
        return { ok: false, error: sessionError('field_value', 'validation', `timeouts.${k} must be a positive number (seconds)`, { path: `/timeouts/${k}` }) };
      }
      (timeouts as Record<string, number>)[k] = v;
    }
  }
  const config: BackendConfig = {
    dataRoot: dataRoot.v!,
    authoringOrigin: authoringOrigin.v!,
    previewOrigin: previewOrigin.v!,
    authoringBind: authoringBind.v!,
    previewBind: previewBind.v!,
    authoringOrigins: [...ao] as string[],
    editorStaticDir: editorStaticDir.v!,
    previewStaticDir: previewStaticDir.v!,
    tokens,
  };
  if (backendId.v !== undefined) config.backendId = backendId.v;
  if (processMarker.v !== undefined) config.processMarker = processMarker.v;
  if (exportRoot.v !== undefined) config.exportRoot = exportRoot.v;
  if (engineRoot.v !== undefined) config.engineRoot = engineRoot.v;
  if (obj.backups !== undefined) {
    const b = obj.backups as { dir?: unknown; everyMinutes?: unknown } | null;
    if (typeof b !== 'object' || b === null || typeof b.dir !== 'string' || b.dir === '' || typeof b.everyMinutes !== 'number' || !(b.everyMinutes >= 1)) {
      return { ok: false, error: sessionError('field_value', 'validation', 'backups must be { dir: string, everyMinutes: number of at least 1 }', { path: '/backups' }) };
    }
    config.backups = { dir: b.dir, everyMinutes: b.everyMinutes };
  }
  if (blenderPath.v !== undefined) config.blenderPath = blenderPath.v;
  if (desktopCacheRoot.v !== undefined) config.desktopCacheRoot = desktopCacheRoot.v;
  Object.assign(config, pins);
  if (obj.headless !== undefined) {
    const h = obj.headless as { enabled?: unknown; libs?: unknown; idleMs?: unknown } | null;
    if (typeof h !== 'object' || h === null || typeof h.enabled !== 'boolean' || (h.libs !== undefined && typeof h.libs !== 'string') || typeof h.idleMs !== 'number' || !(h.idleMs > 0)) {
      return { ok: false, error: sessionError('field_value', 'validation', 'headless must be { enabled: boolean, libs?: string, idleMs: number > 0 }', { path: '/headless' }) };
    }
    config.headless = { enabled: h.enabled, ...(h.libs !== undefined ? { libs: h.libs } : {}), idleMs: h.idleMs };
  }
  if (obj.shaderLists !== undefined) {
    const { idleMs } = (obj.shaderLists ?? {}) as { idleMs?: unknown };
    if (typeof idleMs !== 'number' || !(idleMs > 0)) return { ok: false, error: sessionError('field_value', 'validation', 'shaderLists must be { idleMs: number > 0 }', { path: '/shaderLists' }) };
    config.shaderLists = { idleMs };
  }
  for (const key of ['trustedNetworks', 'trustedProxies'] as const) {
    const v = str(key, false);
    if (v.e) return { ok: false, error: v.e };
    if (v.v === undefined) continue;
    try {
      parseCidrList(v.v);
    } catch (e) {
      return { ok: false, error: sessionError('field_value', 'validation', `config field "${key}": ${(e as Error).message}`, { path: `/${key}` }) };
    }
    config[key] = v.v;
  }
  const studio = str('studioUrl', false);
  if (studio.e) return { ok: false, error: studio.e };
  if (studio.v !== undefined) {
    const url = studioAddress(studio.v);
    if (url === null) return { ok: false, error: sessionError('field_value', 'validation', 'studioUrl must be the address of Thirdlight Studio, such as http://192.168.1.20:8080', { path: '/studioUrl' }) };
    config.studioUrl = url;
  }
  if (obj.crossOriginIsolation !== undefined) {
    if (typeof obj.crossOriginIsolation !== 'boolean') return { ok: false, error: sessionError('field_type', 'validation', 'crossOriginIsolation must be a boolean', { path: '/crossOriginIsolation' }) };
    if (obj.crossOriginIsolation) config.crossOriginIsolation = true;
  }
  if (obj.fileWatch !== undefined) {
    const w = obj.fileWatch as { maxEventsPerTurn?: unknown } | false | null;
    if (w === false) config.fileWatch = false;
    else if (typeof w === 'object' && w !== null && !Array.isArray(w) && Object.keys(w).every((k) => k === 'maxEventsPerTurn') && (w.maxEventsPerTurn === undefined || (typeof w.maxEventsPerTurn === 'number' && Number.isInteger(w.maxEventsPerTurn) && w.maxEventsPerTurn > 0))) {
      config.fileWatch = w.maxEventsPerTurn === undefined ? {} : { maxEventsPerTurn: w.maxEventsPerTurn };
    } else return { ok: false, error: sessionError('field_value', 'validation', 'fileWatch must be false or { maxEventsPerTurn?: integer > 0 }', { path: '/fileWatch' }) };
  }
  if (Object.keys(timeouts).length > 0) config.timeouts = timeouts;
  return { ok: true, config };
}

export function mergeTimeouts(overrides?: Partial<BackendTimeouts>): BackendTimeouts {
  return { ...DEFAULT_TIMEOUTS, ...overrides };
}