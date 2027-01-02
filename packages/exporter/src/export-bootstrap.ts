/**
 * The export bundle bootstrap.
 *
 * Runs in the exported static page (`<script type="module">`, IIFE bundle — no
 * top-level `await`). It starts the game with the same game page as Play
 * (`game-host/game-page`: the one composition of runtime content into
 * `createGameHost`); only what an exported page reads and links differs.
 * There is no backend, no bridge, no token and no credential in the page.
 *
 * Load order (all relative; every file checked against the row that names it):
 *   1. `./manifest.json` — its `buildId` is re-derived before anything else
 *      loads, then the catalog's blocks and what the start scenes need
 *      (`openRuntimeContent`);
 *   2. `./scene.json` — the start scene, digest-verified against
 *      `manifest.sceneDigest`;
 *   3. `./network.json` (every export has one; no endpoints: an empty map and
 *      list): the servers' addresses and the endpoints whose address the player
 *      chooses, a deploy file the server's copy of may be edited (only `wss://`
 *      addresses are taken, typed ones included);
 *      `./shaders.bin` is another file beside the manifest: the GPU programs to
 *      compile ahead, read when a script asks for them; `./textures.json` as
 *      well: how sharp the textures were needed, read at the start;
 *   4. the game page: the start scenes' assets (each read once and re-hashed
 *      to its catalog row), the simulation, the renderer and the overlays; the
 *      rest of the catalog and the assets as the game asks for them.
 *
 * Every file is read by its manifest or catalog path relative to the page:
 * the bundle names no artifact itself, so its code is the same for any
 * project size. A model that fails to prepare is an on-page error and the
 * game plays on without it; a start that fails says why in a box with a button
 * that tries it again.
 *
 * Browser-only: DOM + WebGPU (without it the page says so and starts nothing).
 */
import { canQuitFromOrigin, classifySystem, JOIN_QUERY, SHADER_LIST_FILE, sha256HexAsync, TEXTURE_LEVELS_FILE } from '@thirdlight/shared';
import { NET_DEPLOY_FILE, parseNetDeployFile } from '@thirdlight/project-model';
import { createStartTimings, openRuntimeContent, shippedVoxelLight, shippedVoxelPorts, type HostDom, type HostDomNode } from '@thirdlight/game-host';
import { exportWebGpuCheck, showStartFailed, startGamePage, type GamePageManifest } from '@thirdlight/game-host/game-page';
import { SCRIPT_ERROR_PROBLEM, type RuntimeSnapshot, type SimulationModuleSpec } from '@thirdlight/runtime';
// The simulation module specs this manifest names (generated per export; nothing else is linked).
import { moduleSpecs } from 'thirdlight:export-modules';
import { desktopOnline, desktopWindow, exportContentReader } from './export-content-reader';

/** The simulation worker's bundle, next to this one (relative to the page). */
const EXPORT_SIM_WORKER_PATH = 'js/sim-worker.js';
/** The view's worker (`js/mesh-worker.js`, only in an export with assets, block layers or terrain; without it the page does its work). */
const EXPORT_MESH_WORKER_PATH = './js/mesh-worker.js';
/** The physics backend (`js/physics-3d.js`, only in the export of a game that needs physics). */
const EXPORT_PHYSICS_3D_PATH = './js/physics-3d.js';
/** The voxel worlds' workers (`js/voxel-worker.js`, only in an export whose scenes name a voxel world). */
const EXPORT_VOXEL_WORKER_PATH = './js/voxel-worker.js';
/** Three's Draco and Basis decoders next to index.html (shipped when a file needs them). */
const EXPORT_DECODER_BASE = './decoders/';

function hud(text: string, isError: boolean): void {
  const el = document.getElementById('hud');
  if (el !== null) {
    el.textContent = text;
    el.className = isError ? 'error' : '';
  }
}

/** The game does not start: the player is told why, and can try it again. */
function startFailed(reason: string, graphics: boolean): void {
  hud('', false);
  showStartFailed({ dom: document as unknown as HostDom, container: document.body as unknown as HostDomNode, reason, graphics, again: () => location.reload() });
}

/** A declared artifact, by its manifest or catalog path, next to index.html. */
const readArtifact = exportContentReader(document.baseURI);

/**
 * The network endpoints' addresses and player-chosen ids from the deploy file beside index.html (null: none it takes).
 * What it refuses, or a missing file, is said on the console; the game starts without those endpoints.
 */
async function deployedNet(): Promise<{ addresses: Record<string, string>; player: string[] } | null> {
  let text: string;
  try {
    text = new TextDecoder().decode(await readArtifact(NET_DEPLOY_FILE));
  } catch {
    console.error(`[thirdlight] ${NET_DEPLOY_FILE} is missing beside index.html: the game starts without network endpoints`);
    return null;
  }
  const read = parseNetDeployFile(text);
  for (const line of read.problems) console.warn(`[thirdlight] ${line}`);
  return Object.keys(read.endpoints).length > 0 || read.player.length > 0 ? { addresses: read.endpoints, player: read.player } : null;
}

async function main(): Promise<void> {
  // The page's word for a script that never came: this one did.
  document.getElementById('late')?.remove();
  const canvas = document.getElementById('game');
  if (canvas === null || !(canvas instanceof HTMLCanvasElement)) {
    hud('export error: the page has no canvas#game', true);
    return;
  }
  const timings = createStartTimings();
  (window as unknown as { __tlStartTimings?: () => unknown }).__tlStartTimings = () => timings.report();
  try {
    // The game draws only with WebGPU: without it the page says so, with the browser's reason, and starts nothing.
    timings.begin('webgpuCheck');
    const noWebGpu = await exportWebGpuCheck((navigator as unknown as { gpu?: Parameters<typeof exportWebGpuCheck>[0] }).gpu, globalThis.isSecureContext === true);
    timings.end('webgpuCheck');
    if (noWebGpu !== null) {
      startFailed(noWebGpu, true);
      return;
    }
    const io = { read: readArtifact, sha256Hex: sha256HexAsync };
    timings.begin('manifest');
    const manifestDoc = JSON.parse(new TextDecoder().decode(await readArtifact('manifest.json'))) as unknown;
    const content = await openRuntimeContent<GamePageManifest>(manifestDoc, io);
    timings.end('manifest');
    const manifest = content.manifest;
    // The start scene (digest-verified against manifest.sceneDigest).
    timings.begin('scene');
    const sceneBytes = new Uint8Array(await readArtifact('scene.json'));
    if ((await sha256HexAsync(sceneBytes)) !== manifest.sceneDigest) throw new Error('the scene document digest does not match manifest.sceneDigest');
    const scene = JSON.parse(new TextDecoder().decode(sceneBytes)) as unknown;
    timings.end('scene');
    // The voxel worlds the build ships: their region files are content files read whole (no backend, no ranges).
    const voxelWorlds = (manifest as unknown as { voxelWorlds?: Parameters<typeof shippedVoxelPorts>[0]['worlds'] }).voxelWorlds ?? [];
    const voxelWorkerUrl = new URL(EXPORT_VOXEL_WORKER_PATH, document.baseURI).href;
    timings.begin('net');
    const net = await deployedNet();
    timings.end('net');
    // The desktop program around the page, when there is one, hosts games and finds them; a server's own page leads to its game.
    const desktop = canQuitFromOrigin(location.origin, false);
    const join = new URLSearchParams(location.search).get(JOIN_QUERY);
    const snapshot = { snapshotId: manifest.snapshotId, projectId: manifest.projectId, revision: manifest.revision, scene, ...(manifest.tags !== undefined ? { tags: manifest.tags } : {}) } as unknown as RuntimeSnapshot;
    const game = await startGamePage({
      content,
      snapshot,
      timings,
      shaderList: () => readArtifact(SHADER_LIST_FILE),
      textureLevels: () => readArtifact(TEXTURE_LEVELS_FILE),
      read: readArtifact,
      scriptUrl: (path) => new URL(path, document.baseURI).href,
      // A streamed audio file plays from its path next to index.html.
      assetUrl: (path) => new URL(path, document.baseURI).href,
      workerUrl: new URL(EXPORT_SIM_WORKER_PATH, document.baseURI).href,
      readWorker: () => readArtifact(EXPORT_SIM_WORKER_PATH),
      meshWorkerUrl: new URL(EXPORT_MESH_WORKER_PATH, document.baseURI).href,
      filesRoot: new URL('./', document.baseURI).href,
      physics3dUrl: new URL(EXPORT_PHYSICS_3D_PATH, location.href).href,
      // The simulation worker reads the worlds' files under the page's folder; the page's own simulation through this page's reader.
      ...(voxelWorlds.length > 0 ? { voxels: { root: new URL('./', document.baseURI).href, worlds: voxelWorlds, ports: () => shippedVoxelPorts({ worlds: voxelWorlds, io, workerUrl: voxelWorkerUrl }), light: shippedVoxelLight({ worlds: voxelWorlds, io }), plants: { whole: async (world: string) => voxelWorlds.find((w) => w.world === world)?.plants ?? [] } } } : {}),
      decoderBase: EXPORT_DECODER_BASE,
      // The player's browser and system families (ctx.system), read once here; only the two names go on.
      system: classifySystem(navigator.userAgent, navigator.maxTouchPoints),
      // True only on the desktop shell's origin outside Play.
      canQuit: desktop,
      ...(desktop ? { desktopWindow: desktopWindow(document.baseURI) } : {}),
      online: { name: document.title, ...(desktop ? { desktop: desktopOnline(document.baseURI) } : {}), ...(join !== null ? { join } : {}) },
      // An export's rules for a typed address: wss:// only.
      ...(net !== null ? { net } : {}),
      moduleSpecs: moduleSpecs as readonly SimulationModuleSpec[],
      canvas,
      container: (document.getElementById('hud-root') ?? document.body) as unknown as HostDomNode,
      // This game's saves in the player's browser (Play uses its own namespace).
      saveNamespace: `thirdlight:${String(manifest.projectId ?? 'game')}`,
      // The debug console only when the project turns debug_console on (absent/0: a release game has none).
      debugConsole: (manifest.settings as unknown as Record<string, unknown>)['debug_console'] === 1,
      // A running game's problems go to the console (an export has no Problems list): each different script
      // error once per run (copies on many objects are one), as an error; the rest (a deprecated call, a busy voice) warnings.
      onProblem: (code, message) => (code.startsWith(SCRIPT_ERROR_PROBLEM) ? console.error : console.warn)(`[thirdlight] ${message}`),
      restart: () => location.reload(),
      onModelsFailed: (code) => hud(`export error: the model prepare hard-failed (${code}); the game continues without the failed model`, true),
    });
    timings.end('ready');
    const host = game.host;
    // Where the simulation runs (worker or this thread, and how transforms come back), for tooling and tests.
    (window as unknown as { __thirdlightThreading?: unknown }).__thirdlightThreading = game.threading;
    // What the page had the GPU compile, for the tool that records a game's list of it (tools/shader-list.mjs).
    (window as unknown as { __thirdlightShaders?: () => unknown }).__thirdlightShaders = () => (game.adapter?.shaderList === undefined ? null : { ...game.adapter.shaderList(), compiled: game.adapter.shadersCompiled?.() });
    // The static export's own observation (there is no relay): its step, play state and the character's position; read by tooling and tests.
    (window as unknown as { __thirdlightObserve?: () => unknown }).__thirdlightObserve = () => {
      const res = host.observe();
      return res.ok ? res.observation : null;
    };
    const res = host.observe();
    // The debug line names the build and the play state only (no game rules). It sits where a game's own HUD
    // usually goes, so a release game (no debug console) clears it; an error shown while starting stays.
    const debugLine = res.ok && (manifest.settings as unknown as Record<string, unknown>)['debug_console'] === 1;
    if (debugLine) hud(`${manifest.snapshotId} · build ${manifest.buildId.slice(0, 12)} · ${res.observation.state}`, false);
    else if (document.getElementById('hud')?.className !== 'error') hud('', false);
    window.addEventListener('pagehide', () => game.dispose(), { once: true });
  } catch (e) {
    console.error(e);
    startFailed(e instanceof Error ? e.message : String(e), false);
  }
}

void main();
