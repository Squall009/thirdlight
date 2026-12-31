/**
 * The desktop shell's entry in Electron's main process: wiring only. Every rule it applies is in the pure modules
 * beside it (serve, switches, policy, shell-config, captures); this file hands Electron's events to them, in the order
 * Electron requires (names, paths, switches and the scheme before `ready`).
 */
import { readFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { app, BrowserWindow, contentTracing, dialog, Menu, protocol, session, utilityProcess } from 'electron';
import { allowDevice, allowNavigation, allowPermission, deniedUrlPatterns, GAME_HOST, GAME_SCHEME, GAME_SCHEME_PRIVILEGES, gameUrlFor, graphicsGoneAction, PAGE_GONE_MESSAGE, pageGoneAction, shellKeyAction, STEAM_PADS_VARIABLE, WINDOW_OPEN_ANSWER } from './policy';
import { installCaptureSaves } from './captures';
import { cardMemoryBytes } from './card-memory';
import { startCpuProfiles, type CpuProfiles } from './cpu-profile';
import { GameWindow, WINDOW_SIZE } from './game-window';
import { Hosting, type HostProcess } from './hosting';
import { lanAddresses, lookOnLan } from './lan';
import { traceOnce } from './trace';
import { nodeServeFs, serveRequest } from './serve';
import { parseShellConfig, shellUserDataDir, type ShellConfig } from './shell-config';
import { FLAG_GPU_FALLBACK, FLAG_SMALL_SHADER_STORE, graphicsLauncher, planSwitches } from './switches';

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

/** The system's memory in bytes (null: Node cannot say). */
function systemMemory(): number | null {
  try {
    return totalmem();
  } catch {
    return null;
  }
}

/** What Chromium launches its graphics process by, from the program's own folder (null: as it does by itself). */
function launcherHere(): string | null {
  const launcher = graphicsLauncher(process.platform, process.execPath);
  if (launcher === null || process.platform !== 'win32') return launcher;
  try {
    process.chdir(dirname(process.execPath));
    return launcher;
  } catch {
    return null;
  }
}

/** The game's server beside the window, in a process of its own. */
function serverProcess(): HostProcess {
  const server = utilityProcess.fork(join(app.getAppPath(), 'server', 'server.mjs'), ['--hosted'], { stdio: 'ignore', serviceName: 'game server' });
  return {
    tell: (order) => server.postMessage(order),
    listen: (report, gone) => void server.on('message', report).on('exit', gone),
    kill: () => void server.kill(),
  };
}

function start(cfg: ShellConfig): void {
  // Asked first: the operating system answers while Electron starts.
  const card = cardMemoryBytes();
  // Only a debug build says anything, and only to stdout: no log file.
  const log = cfg.debug ? (line: string): void => void process.stdout.write(`[shell] ${line}\n`) : (): void => undefined;
  app.setName(cfg.name);
  app.setPath('userData', shellUserDataDir(app.getPath('appData'), cfg.projectId));
  const plan = planSwitches(process.platform, readText(join(dirname(process.execPath), 'flags.txt')), (name) => app.commandLine.hasSwitch(name), (name) => app.commandLine.getSwitchValue(name), launcherHere(), systemMemory());
  for (const s of plan.append) app.commandLine.appendSwitch(s.name, s.value);
  for (const line of plan.problems) log(line);
  log(`switches: ${plan.append.map((s) => (s.value === undefined ? `--${s.name}` : `--${s.name}=${s.value}`)).join(' ') || 'none'}`);
  // After two crashes of the graphics process Chromium refuses a page 3D graphics for minutes, to keep one bad site from
  // the others. The game is the only page here, and it starts its graphics again by itself.
  app.disableDomainBlockingFor3DAPIs();
  let graphicsGone = 0;
  app.on('child-process-gone', (_e, { type, reason, exitCode }) => {
    if (type !== 'GPU' || reason === 'clean-exit') return;
    const action = graphicsGoneAction(++graphicsGone, performance.now(), plan.gpuFallback, reason === 'launch-failed', plan.shaderStore);
    log(`the graphics process is gone (${reason}, exit code ${exitCode}): ${action}`);
    if (action === 'none') return;
    app.relaunch({ args: [...process.argv.slice(1), `--${action === 'fallback' ? FLAG_GPU_FALLBACK : FLAG_SMALL_SHADER_STORE}`] });
    app.exit(0);
  });
  protocol.registerSchemesAsPrivileged([{ scheme: GAME_SCHEME, privileges: { ...GAME_SCHEME_PRIVILEGES } }]);

  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  let win: BrowserWindow | null = null;
  app.on('second-instance', () => {
    if (win === null) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  // Steam's "Exit game" sends SIGTERM: quit properly so the saves are flushed.
  process.on('SIGTERM', () => app.quit());
  process.on('SIGINT', () => app.quit());
  app.on('before-quit', () => session.defaultSession.flushStorageData());
  const { online } = cfg;
  const hosting = online === null ? null : new Hosting({ start: serverProcess, look: (changed) => lookOnLan(online.port, cfg.projectId, changed), addresses: lanAddresses, name: cfg.name, saves: join(app.getPath('userData'), 'server-saves'), log });
  let left = hosting === null;
  app.on('before-quit', (e) => {
    if (left) return;
    // A server the player hosts keeps its game first.
    e.preventDefault();
    left = true;
    void hosting!.end().then(() => app.quit());
  });
  app.on('window-all-closed', () => app.quit());
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (d) => {
      if (!allowNavigation(d.url)) d.preventDefault();
    });
    contents.on('will-redirect', (d) => {
      if (!allowNavigation(d.url)) d.preventDefault();
    });
    contents.on('will-attach-webview', (e) => e.preventDefault());
    contents.setWindowOpenHandler(() => ({ ...WINDOW_OPEN_ANSWER }));
  });

  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    const ses = session.defaultSession;
    const root = join(app.getAppPath(), 'game');
    const fs = nodeServeFs();
    const kept = new GameWindow(app.getPath('userData'), log);
    protocol.handle(GAME_SCHEME, (req) => serveRequest(req, { window: (query) => kept.ask(query), root, fs, host: GAME_HOST, allowEval: cfg.allowEval, ...(hosting !== null ? { online: (query) => hosting.ask(query) } : {}) }));
    ses.setPermissionRequestHandler((_wc, permission, done) => done(allowPermission(permission)));
    ses.setPermissionCheckHandler((_wc, permission) => allowPermission(permission));
    ses.setDevicePermissionHandler((details) => allowDevice(details, process.env[STEAM_PADS_VARIABLE]));
    ses.webRequest.onBeforeRequest({ urls: deniedUrlPatterns(online !== null) }, (_details, done) => done({ cancel: true }));
    // Only with --tl-capture: the page's capture downloads go into the captures folder; other downloads as before.
    // A saved capture ends the current CPU profile, if any.
    let profiles: CpuProfiles | null = null;
    installCaptureSaves(ses, plan.capture, app.getPath('userData'), log, (name) => void profiles?.captured(name));
    const w = new BrowserWindow({
      title: cfg.name,
      fullscreen: kept.full,
      width: WINDOW_SIZE.width,
      height: WINDOW_SIZE.height,
      backgroundColor: '#0e1015',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
    });
    win = w;
    kept.attach(w);
    w.webContents.on('before-input-event', (e, input) => {
      const action = shellKeyAction(input, cfg.debug);
      if (action === null) return;
      e.preventDefault();
      if (action === 'toggle-fullscreen') kept.set(!kept.full);
      else w.webContents.openDevTools();
    });
    let restartedAt: number | null = null;
    w.webContents.on('render-process-gone', (_e, { reason, exitCode }) => {
      const now = performance.now();
      const action = pageGoneAction(reason, restartedAt === null ? null : now - restartedAt);
      log(`the page's process is gone (${reason}, exit code ${exitCode}): ${action}`);
      if (action === 'restart') {
        restartedAt = now;
        w.webContents.reload();
      } else if (action === 'quit') {
        dialog.showErrorBox(cfg.name, PAGE_GONE_MESSAGE);
        app.quit();
      }
    });
    const flush = (): void => ses.flushStorageData();
    w.on('blur', flush);
    w.on('hide', flush);
    if (plan.cpuProfile && !plan.gpuInfo) {
      // The game window's page only; ended (with a log line) when DevTools opens, the window closes or the app quits.
      const p = startCpuProfiles(w.webContents.debugger, app.getPath('userData'), log, plan.cpuProfile === 'repeat');
      profiles = p;
      w.webContents.on('devtools-opened', () => p.end('DevTools opened'));
      w.on('closed', () => p.end('window closed'));
      app.on('before-quit', () => p.end('quitting'));
    }
    if (plan.trace !== null && !plan.gpuInfo) {
      const seconds = plan.trace;
      let traced = false;
      w.webContents.on('did-finish-load', () => {
        if (traced) return;
        traced = true;
        void traceOnce(contentTracing, seconds, app.getPath('userData'), log);
      });
    }
    void card.then((cardBytes) => {
      if (w.isDestroyed()) return;
      const url = plan.gpuInfo ? 'chrome://gpu' : gameUrlFor(systemMemory(), plan.capture, plan.page, cardBytes);
      log(`loading ${url} (${cfg.projectId} r${cfg.revision}, build ${cfg.buildId})`);
      void w.loadURL(url);
    });
  });
}

const parsed = parseShellConfig(readText(join(app.getAppPath(), 'app.json')));
if (parsed.ok) start(parsed.value);
else {
  // The one line a non-debug build prints: without its app.json the build is broken, not the game.
  process.stderr.write(`[shell] ${parsed.message}\n`);
  app.exit(1);
}
