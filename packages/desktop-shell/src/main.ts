/**
 * The desktop shell's entry in Electron's main process: wiring only. Every rule it applies is in the pure modules
 * beside it (serve, switches, policy, shell-config, captures); this file hands Electron's events to them, in the order
 * Electron requires (names, paths, switches and the scheme before `ready`).
 */
import { readFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { app, BrowserWindow, contentTracing, Menu, protocol, session } from 'electron';
import { allowNavigation, allowPermission, DENIED_URL_PATTERNS, denyRequest, GAME_HOST, GAME_SCHEME, GAME_SCHEME_PRIVILEGES, gameUrlFor, shellKeyAction, WINDOW_OPEN_ANSWER } from './policy';
import { installCaptureSaves } from './captures';
import { startCpuProfiles, type CpuProfiles } from './cpu-profile';
import { traceOnce } from './trace';
import { nodeServeFs, serveRequest } from './serve';
import { parseShellConfig, shellUserDataDir, type ShellConfig } from './shell-config';
import { planSwitches } from './switches';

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

function start(cfg: ShellConfig): void {
  // Only a debug build says anything, and only to stdout: no log file.
  const log = cfg.debug ? (line: string): void => void process.stdout.write(`[shell] ${line}\n`) : (): void => undefined;
  app.setName(cfg.name);
  app.setPath('userData', shellUserDataDir(app.getPath('appData'), cfg.projectId));
  const plan = planSwitches(process.platform, readText(join(dirname(process.execPath), 'flags.txt')), (name) => app.commandLine.hasSwitch(name), (name) => app.commandLine.getSwitchValue(name));
  for (const s of plan.append) app.commandLine.appendSwitch(s.name, s.value);
  for (const line of plan.problems) log(line);
  log(`switches: ${plan.append.map((s) => (s.value === undefined ? `--${s.name}` : `--${s.name}=${s.value}`)).join(' ') || 'none'}`);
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
    protocol.handle(GAME_SCHEME, (req) => serveRequest(req, { root, fs, host: GAME_HOST, allowEval: cfg.allowEval }));
    ses.setPermissionRequestHandler((_wc, permission, done) => done(allowPermission(permission)));
    ses.setPermissionCheckHandler((_wc, permission) => allowPermission(permission));
    ses.webRequest.onBeforeRequest({ urls: [...DENIED_URL_PATTERNS] }, (details, done) => done({ cancel: denyRequest(details.url) }));
    // Only with --tl-capture: the page's capture downloads go into the captures folder; other downloads as before.
    // With --tl-cpu-profile too, each capture saved ends a CPU profile of the page written beside it.
    let profiles: CpuProfiles | null = null;
    installCaptureSaves(ses, plan.capture, app.getPath('userData'), log, (name) => void profiles?.captured(name));
    const w = new BrowserWindow({
      title: cfg.name,
      fullscreen: true,
      backgroundColor: '#0e1015',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
    });
    win = w;
    w.webContents.on('before-input-event', (e, input) => {
      const action = shellKeyAction(input, cfg.debug);
      if (action === null) return;
      e.preventDefault();
      if (action === 'toggle-fullscreen') w.setFullScreen(!w.isFullScreen());
      else w.webContents.openDevTools();
    });
    const flush = (): void => ses.flushStorageData();
    w.on('blur', flush);
    w.on('hide', flush);
    if (plan.cpuProfile && !plan.gpuInfo) {
      // The game window's page only; ended (with a log line) when DevTools opens, the window closes or the app quits.
      const p = startCpuProfiles(w.webContents.debugger, app.getPath('userData'), log);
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
    const url = plan.gpuInfo ? 'chrome://gpu' : gameUrlFor(systemMemory(), plan.capture, plan.page);
    log(`loading ${url} (${cfg.projectId} r${cfg.revision}, build ${cfg.buildId})`);
    void w.loadURL(url);
  });
}

const parsed = parseShellConfig(readText(join(app.getAppPath(), 'app.json')));
if (parsed.ok) start(parsed.value);
else {
  // The one line a non-debug build prints: without its app.json the build is broken, not the game.
  process.stderr.write(`[shell] ${parsed.message}\n`);
  app.exit(1);
}
