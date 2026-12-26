/**
 * The page's commands to the simulation worker's runtime (pause, scene
 * requests, queued input entries, …), applied as they arrive.
 */
import type { Runtime } from '@thirdlight/runtime';
import { applyOnlineAsk } from './online-wire';
import type { SimCommand } from './sim-protocol';

type CommandResult = { ok: true } | { ok: false; error: { code: string; message: string } };

/** What became of something asked for (`problem`: why it was refused). */
function answer(problem: string | null): CommandResult {
  return problem === null ? { ok: true } : { ok: false, error: { code: 'game_command_invalid', message: problem } };
}

const NO_PLAYERS = 'this runtime has no players';

/** Apply one command; a refusal says why (the worker reports it to the page). */
export function applySimCommand(rt: Runtime, c: SimCommand): CommandResult {
  let r: CommandResult = { ok: true };
  switch (c.op) {
    case 'setPaused':
      rt.setPaused?.(c.paused);
      break;
    case 'requestScene':
      r = rt.requestScene?.(c.sceneOp, c.sceneId) ?? { ok: false, error: { code: 'scene_invalid', message: 'this runtime has no scene set' } };
      break;
    case 'requestArrival':
      r = rt.requestArrival?.(c.sceneId, c.to) ?? { ok: false, error: { code: 'scene_invalid', message: 'this runtime has no scene set' } };
      break;
    case 'setCameraViewport':
      rt.setCameraViewport?.(c.width, c.height, c.view);
      break;
    case 'setUiView':
      rt.setUiView?.(c.width, c.height, c.pixelRatio, c.player);
      break;
    case 'setStats':
      rt.setStats?.(c.stats);
      break;
    case 'setFrameRateCap':
      rt.setFrameRateCap?.(c.fps);
      break;
    case 'splineData':
      rt.addSplineData?.(c.items);
      break;
    case 'debugCommand':
      r = rt.queueDebugCommand?.(c.call) ?? { ok: false, error: { code: 'game_command_invalid', message: 'this runtime has no debug commands' } };
      break;
    case 'saveEvent':
      r = rt.queueSaveEvent?.(c.event) ?? { ok: false, error: { code: 'game_command_invalid', message: 'this runtime has no project saves' } };
      break;
    case 'assetAnswer':
      r = rt.queueAssetAnswer?.(c.answer) ?? { ok: false, error: { code: 'game_command_invalid', message: 'this runtime has no asset handles' } };
      break;
    case 'requestSave':
      r = rt.requestSave?.(c.slot, c.meta) ?? { ok: false, error: { code: 'game_command_invalid', message: 'this runtime has no project saves' } };
      break;
    case 'uiEvent':
      r = rt.queueUiEvent?.(c.event) ?? { ok: false, error: { code: 'game_command_invalid', message: 'this runtime has no project UI' } };
      break;
    case 'dialogueInput':
      r = rt.queueDialogueInput?.(c.input) ?? { ok: false, error: { code: 'game_command_invalid', message: 'this runtime has no conversations' } };
      break;
    case 'playerEntry':
      r = answer(rt.players === undefined ? NO_PLAYERS : rt.players.queue(c.entry));
      break;
    case 'playerJoin':
      r = answer(rt.players === undefined ? NO_PLAYERS : rt.players.join(c.name));
      break;
    case 'online':
      r = answer(applyOnlineAsk(rt, c.what));
      break;
    case 'stop':
      rt.stop();
      break;
  }
  return r;
}
