/**
 * The executable bootstrap — the owner-deployment process entry (the
 * default subpath may be executed; no package imports it). Reads the
 * deployment configuration from the environment, starts the backend, and records the outcome
 * on stderr (the bounded startup log is the authoritative record).
 *
 * Environment variables (all required except where noted):
 *   THIRDLIGHT_DATA_ROOT       the workspace data root
 *   THIRDLIGHT_AUTHORING_ORIGIN   e.g. http://127.0.0.1:8501
 *   THIRDLIGHT_PREVIEW_ORIGIN     e.g. http://127.0.0.1:8502
 *   THIRDLIGHT_AUTHORING_BIND     e.g. 0.0.0.0:8501
 *   THIRDLIGHT_PREVIEW_BIND       e.g. 0.0.0.0:8502
 *   THIRDLIGHT_AUTHORING_ORIGINS  comma-separated exact Origin allowlist
 *   THIRDLIGHT_EDITOR_DIR         the editor static bundle dir
 *   THIRDLIGHT_PREVIEW_DIR        the preview static bundle dir
 *   THIRDLIGHT_OWNER_TOKEN        the one bearer token (16–256 chars, no
 *                                 whitespace); it covers every project and
 *                                 the admin routes — this is a personal,
 *                                 single-owner deployment
 *   THIRDLIGHT_EXPORT_ROOT        optional; the export root
 *   THIRDLIGHT_BACKUP_ROOT        optional; the folder the server backs its projects up into (without it, it makes no backups)
 *   THIRDLIGHT_BACKUP_EVERY_MINUTES optional; the time between two rounds of backups (default 60)
 *   THIRDLIGHT_ENGINE_ROOT        optional; the engine installation root (required for the export route)
 *   THIRDLIGHT_BLENDER            optional; the Blender executable for FBX imports (default: blender on PATH)
 *   THIRDLIGHT_TRUSTED_NETWORKS   optional; IPv4 ranges (a,b,…) whose requests need no token
 *   THIRDLIGHT_TRUSTED_PROXIES    optional; reverse proxies whose X-Forwarded-For names the client
 *   THIRDLIGHT_STUDIO_URL         optional; the address of Thirdlight Studio (without it, the editor's own setting)
 *   THIRDLIGHT_CROSS_ORIGIN_ISOLATION optional; `1` = COOP + COEP on the editor and preview origin (Play's simulation worker then shares memory)
 *   THIRDLIGHT_BACKEND_ID         optional; `tb-` + 32 hex
 *   THIRDLIGHT_FILE_WATCH         optional; `off` = do not watch project folders (every file check walks every asset file)
 *   THIRDLIGHT_HEADLESS           optional; `off` = never open a headless editor for MCP play
 *   THIRDLIGHT_BROWSER_LIBS       optional; an extracted library tree for Chromium (hosts without browser libraries)
 *   THIRDLIGHT_HEADLESS_IDLE_SECONDS optional; close an idle headless editor after this long (default 300)
 *   THIRDLIGHT_SHADER_LISTS       optional; `off` = do not keep the games' lists of shaders up to date by itself (nor with THIRDLIGHT_HEADLESS=off: it takes a browser)
 *   THIRDLIGHT_SHADER_LISTS_IDLE_SECONDS optional; how long a project was left alone before its list is looked at (default 60)
 *   THIRDLIGHT_QUEUE_TRACE        optional; a file a bench reads: who held the voxel worlds' queues (queue-trace.ts)
 */
import { parseBackendConfig, type BackendTokenEntry } from './config';
import { createBackend } from './backend';
import { startQueueTrace } from './queue-trace';

const env = process.env;
if (env.THIRDLIGHT_QUEUE_TRACE !== undefined && env.THIRDLIGHT_QUEUE_TRACE !== '') startQueueTrace(env.THIRDLIGHT_QUEUE_TRACE);

function fail(message: string): never {
  process.stderr.write(`thirdlight-backend: ${message}\n`);
  throw new Error(message);
}

function required(name: string): string {
  const v = env[name];
  if (typeof v !== 'string' || v.length === 0) fail(`environment variable ${name} is required`);
  return v;
}

const ownerToken = required('THIRDLIGHT_OWNER_TOKEN');
if (ownerToken.length < 16 || ownerToken.length > 256 || /\s/.test(ownerToken)) {
  fail('THIRDLIGHT_OWNER_TOKEN must be 16–256 characters with no whitespace');
}
if (env.THIRDLIGHT_TOKENS !== undefined) {
  fail('THIRDLIGHT_TOKENS is no longer read; set the single THIRDLIGHT_OWNER_TOKEN');
}
const tokens: BackendTokenEntry[] = [{ token: ownerToken, scope: 'admin' }];

const config = parseBackendConfig({
  dataRoot: required('THIRDLIGHT_DATA_ROOT'),
  backendId: env.THIRDLIGHT_BACKEND_ID,
  authoringOrigin: required('THIRDLIGHT_AUTHORING_ORIGIN'),
  previewOrigin: required('THIRDLIGHT_PREVIEW_ORIGIN'),
  authoringBind: required('THIRDLIGHT_AUTHORING_BIND'),
  previewBind: required('THIRDLIGHT_PREVIEW_BIND'),
  authoringOrigins: required('THIRDLIGHT_AUTHORING_ORIGINS').split(',').map((s) => s.trim()).filter((s) => s.length > 0),
  editorStaticDir: required('THIRDLIGHT_EDITOR_DIR'),
  previewStaticDir: required('THIRDLIGHT_PREVIEW_DIR'),
  exportRoot: env.THIRDLIGHT_EXPORT_ROOT,
  ...(env.THIRDLIGHT_BACKUP_ROOT !== undefined && env.THIRDLIGHT_BACKUP_ROOT !== '' ? { backups: { dir: env.THIRDLIGHT_BACKUP_ROOT, everyMinutes: Number(env.THIRDLIGHT_BACKUP_EVERY_MINUTES ?? 60) } } : {}),
  engineRoot: env.THIRDLIGHT_ENGINE_ROOT,
  desktopCacheRoot: env.THIRDLIGHT_DESKTOP_CACHE,
  blenderPath: env.THIRDLIGHT_BLENDER,
  trustedNetworks: env.THIRDLIGHT_TRUSTED_NETWORKS,
  trustedProxies: env.THIRDLIGHT_TRUSTED_PROXIES,
  ...(env.THIRDLIGHT_STUDIO_URL !== undefined && env.THIRDLIGHT_STUDIO_URL !== '' ? { studioUrl: env.THIRDLIGHT_STUDIO_URL } : {}),
  // COOP + COEP on the editor and the preview origin (SharedArrayBuffer for Play's simulation worker).
  ...(env.THIRDLIGHT_CROSS_ORIGIN_ISOLATION === '1' || env.THIRDLIGHT_CROSS_ORIGIN_ISOLATION === 'true' ? { crossOriginIsolation: true } : {}),
  ...(env.THIRDLIGHT_FILE_WATCH === 'off' ? { fileWatch: false } : {}),
  tokens,
  headless: {
    enabled: env.THIRDLIGHT_HEADLESS !== 'off',
    ...(env.THIRDLIGHT_BROWSER_LIBS !== undefined && env.THIRDLIGHT_BROWSER_LIBS !== '' ? { libs: env.THIRDLIGHT_BROWSER_LIBS } : {}),
    idleMs: Math.max(30, Number(env.THIRDLIGHT_HEADLESS_IDLE_SECONDS ?? 300) || 300) * 1000,
  },
  ...(env.THIRDLIGHT_SHADER_LISTS === 'off' || env.THIRDLIGHT_HEADLESS === 'off' ? {} : { shaderLists: { idleMs: Math.max(1, Number(env.THIRDLIGHT_SHADER_LISTS_IDLE_SECONDS ?? 60) || 60) * 1000 } }),
});
if (!config.ok) {
  fail(`backend config invalid: ${config.error.message}`);
}

const created = createBackend(config.config);
if (!created.ok) {
  fail(`startup failed: ${created.error.message} (missing: ${created.error.missing.join(', ')})`);
}
const backend = created.backend;
void backend.ready
  .then(() => {
    process.stderr.write(
      `thirdlight-backend: listening (authoring port ${backend.portAuthoring}, preview port ${backend.portPreview})\n`,
    );
  })
  .catch((err: Error) => {
    fail(`listen failed: ${err.message}`);
  });

// A fatal error's kind reaches the log before Node's default handling ends the
// process (the monitor changes nothing else). A V8 heap OOM never gets here:
// the wrapper logs that death from outside.
process.on('uncaughtExceptionMonitor', (err: unknown, origin: string) => {
  const kind = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  process.stderr.write(`thirdlight-backend: fatal ${origin}: ${kind}\n`);
});

let stopping = false;
const shutdown = (signal: NodeJS.Signals): void => {
  if (stopping) return;
  stopping = true;
  process.stderr.write(`thirdlight-backend: ${signal} received; closing\n`);
  // Close the listeners and release the projects, then leave: an operator
  // process must not linger on a stray handle after it has said "closed".
  setTimeout(() => {
    process.stderr.write('thirdlight-backend: close timed out; exiting\n');
    process.exit(1);
  }, 10_000);
  void backend.close().then(() => {
    process.stderr.write(`thirdlight-backend: closed (${signal})\n`);
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);