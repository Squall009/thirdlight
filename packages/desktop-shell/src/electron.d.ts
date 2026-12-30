/**
 * The Electron calls the desktop shell makes, and only those.
 *
 * Copied by hand from Electron 45.8.2's `electron.d.ts` (the release asset, SHA-256
 * a5d2e8ee8538632f00bfccca67c7d2454f2da9804352f6ac690e22c9f1db8151, listed in the release's SHASUMS256.txt), because
 * the `electron` npm package downloads binaries when installed and is not used here. The pinned release is
 * `packages/backend/src/desktop/electron-pin.json`; tools/check-deps.mjs fails when the version above is not the pin's.
 * Each member keeps the release's signature, narrowed to the overloads the shell calls.
 */
declare module 'electron' {
  type Event<Params extends object = {}> = {
    preventDefault: () => void;
    readonly defaultPrevented: boolean;
  } & Params;

  interface Privileges {
    standard?: boolean;
    secure?: boolean;
    bypassCSP?: boolean;
    allowServiceWorkers?: boolean;
    supportFetchAPI?: boolean;
    corsEnabled?: boolean;
    stream?: boolean;
    codeCache?: boolean;
  }

  interface CustomScheme {
    scheme: string;
    privileges?: Privileges;
  }

  interface Protocol {
    handle(scheme: string, handler: (request: Request) => Response | Promise<Response>): void;
    registerSchemesAsPrivileged(customSchemes: CustomScheme[]): void;
  }

  class CommandLine {
    appendSwitch(the_switch: string, value?: string): void;
    getSwitchValue(the_switch: string): string;
    hasSwitch(the_switch: string): boolean;
  }

  interface Details {
    type: 'Utility' | 'Zygote' | 'Sandbox helper' | 'GPU' | 'Pepper Plugin' | 'Pepper Plugin Broker' | 'Unknown';
    reason: 'clean-exit' | 'abnormal-exit' | 'killed' | 'crashed' | 'oom' | 'launch-failed' | 'integrity-failure' | 'memory-eviction';
    exitCode: number;
    systemErrorCode?: number;
    serviceName?: string;
    name?: string;
  }

  interface RelaunchOptions {
    args?: string[];
    execPath?: string;
  }

  interface App {
    readonly commandLine: CommandLine;
    disableDomainBlockingFor3DAPIs(): void;
    exit(exitCode?: number): void;
    getAppPath(): string;
    getPath(name: 'home' | 'appData' | 'userData' | 'sessionData' | 'temp' | 'exe'): string;
    quit(): void;
    relaunch(options?: RelaunchOptions): void;
    requestSingleInstanceLock(additionalData?: Record<any, any>): boolean;
    setName(name: string): void;
    setPath(name: string, path: string): void;
    whenReady(): Promise<void>;
    on(event: 'before-quit', listener: (event: Event) => void): this;
    on(event: 'child-process-gone', listener: (event: Event, details: Details) => void): this;
    on(event: 'second-instance', listener: (event: Event, argv: string[], workingDirectory: string, additionalData: unknown) => void): this;
    on(event: 'web-contents-created', listener: (event: Event, webContents: WebContents) => void): this;
    on(event: 'window-all-closed', listener: () => void): this;
  }

  interface Input {
    type: string;
    key: string;
    code: string;
    isAutoRepeat: boolean;
    shift: boolean;
    control: boolean;
    alt: boolean;
    meta: boolean;
  }

  interface WebContentsWillNavigateEventParams {
    url: string;
    isSameDocument: boolean;
    isMainFrame: boolean;
  }

  interface WebContentsWillRedirectEventParams {
    url: string;
    isSameDocument: boolean;
    isMainFrame: boolean;
  }

  interface HandlerDetails {
    url: string;
    frameName: string;
  }

  interface WindowOpenHandlerResponse {
    action: 'allow' | 'deny';
  }

  interface WebPreferences {
    backgroundThrottling?: boolean;
    contextIsolation?: boolean;
    nodeIntegration?: boolean;
    sandbox?: boolean;
    webSecurity?: boolean;
  }

  class Debugger {
    attach(protocolVersion?: string): void;
    detach(): void;
    isAttached(): boolean;
    sendCommand(method: string, commandParams?: any, sessionId?: string): Promise<any>;
    on(event: 'detach', listener: (event: Event, reason: string) => void): this;
  }

  interface TraceConfig {
    excluded_categories?: string[];
    included_categories?: string[];
  }

  interface ContentTracing {
    startRecording(options: TraceConfig): Promise<void>;
    stopRecording(resultFilePath?: string): Promise<string>;
  }

  interface RenderProcessGoneDetails {
    exitCode: number;
    reason: 'clean-exit' | 'abnormal-exit' | 'killed' | 'crashed' | 'oom' | 'launch-failed' | 'integrity-failure' | 'memory-eviction';
  }

  class WebContents {
    readonly debugger: Debugger;
    openDevTools(): void;
    reload(): void;
    on(event: 'devtools-opened', listener: () => void): this;
    on(event: 'did-finish-load', listener: () => void): this;
    setWindowOpenHandler(handler: (details: HandlerDetails) => WindowOpenHandlerResponse): void;
    on(event: 'before-input-event', listener: (event: Event, input: Input) => void): this;
    on(event: 'render-process-gone', listener: (event: Event, details: RenderProcessGoneDetails) => void): this;
    on(event: 'will-attach-webview', listener: (event: Event, webPreferences: WebPreferences, params: Record<string, string>) => void): this;
    on(event: 'will-navigate', listener: (details: Event<WebContentsWillNavigateEventParams>) => void): this;
    on(event: 'will-redirect', listener: (details: Event<WebContentsWillRedirectEventParams>) => void): this;
  }

  interface BrowserWindowConstructorOptions {
    backgroundColor?: string;
    fullscreen?: boolean;
    height?: number;
    show?: boolean;
    title?: string;
    webPreferences?: WebPreferences;
    width?: number;
  }

  class BrowserWindow {
    constructor(options?: BrowserWindowConstructorOptions);
    webContents: WebContents;
    focus(): void;
    isDestroyed(): boolean;
    isFullScreen(): boolean;
    isMinimized(): boolean;
    loadURL(url: string): Promise<void>;
    restore(): void;
    setFullScreen(flag: boolean): void;
    on(event: 'blur', listener: () => void): this;
    on(event: 'hide', listener: () => void): this;
    on(event: 'closed', listener: () => void): this;
    on(event: 'enter-full-screen', listener: () => void): this;
    on(event: 'leave-full-screen', listener: () => void): this;
  }

  interface Dialog {
    showErrorBox(title: string, content: string): void;
  }

  class Menu {
    static setApplicationMenu(menu: Menu | null): void;
  }

  interface OnBeforeRequestListenerDetails {
    id: number;
    url: string;
    method: string;
  }

  interface CallbackResponse {
    cancel?: boolean;
    redirectURL?: string;
  }

  interface WebRequestFilter {
    urls: string[];
  }

  class WebRequest {
    onBeforeRequest(filter: WebRequestFilter, listener: ((details: OnBeforeRequestListenerDetails, callback: (response: CallbackResponse) => void) => void) | null): void;
  }

  interface ForkOptions {
    stdio?: Array<'pipe' | 'ignore' | 'inherit'> | string;
    serviceName?: string;
  }

  class UtilityProcess {
    static fork(modulePath: string, args?: string[], options?: ForkOptions): UtilityProcess;
    on(event: 'exit', listener: (code: number) => void): this;
    on(event: 'message', listener: (message: any) => void): this;
    kill(): boolean;
    postMessage(message: any): void;
  }

  type PermissionName = string;

  class DownloadItem {
    getFilename(): string;
    getURL(): string;
    setSavePath(path: string): void;
    once(event: 'done', listener: (event: Event, state: 'completed' | 'cancelled' | 'interrupted') => void): this;
  }

  class Session {
    static defaultSession: Session;
    readonly webRequest: WebRequest;
    flushStorageData(): void;
    on(event: 'will-download', listener: (event: Event, item: DownloadItem, webContents: WebContents) => void): this;
    setDevicePermissionHandler(handler: ((details: { readonly deviceType: string; readonly origin: string; readonly device: { readonly vendorId?: number; readonly productId?: number } }) => boolean) | null): void;
    setPermissionCheckHandler(handler: ((webContents: WebContents | null, permission: PermissionName, requestingOrigin: string) => boolean) | null): void;
    setPermissionRequestHandler(handler: ((webContents: WebContents, permission: PermissionName, callback: (permissionGranted: boolean) => void) => void) | null): void;
  }

  const app: App;
  const contentTracing: ContentTracing;
  const dialog: Dialog;
  const protocol: Protocol;
  const session: typeof Session;
  const utilityProcess: typeof UtilityProcess;
}
