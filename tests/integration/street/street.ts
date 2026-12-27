/**
 * What the plays of the street starter's street have in common: the game,
 * made as a user makes the project, a play by a player that sees where it is
 * and presses what a person would, and looks at what is in the street.
 */
import { startHarness, type Harness } from '../m22-worker/harness';
import { type Any, type Game } from '../shooter/kit';
import { type Doing, type Player, type Press, type Vec3 } from '../shooter/player';

/** Steps a second. */
export const RATE = 120;
/** What the animator shows of people who are at something (and not on their way, frightened or at home). */
export const AT_IT: readonly string[] = ['Talks', 'Listens', 'Waits', 'Looks', 'Sits', 'Works', 'Shops', 'Sweeps', 'Lights'];

/** How far apart two places are on the ground (m). */
export const apart = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);
export const nearestTo = (p: Player, list: readonly Any[], at: Vec3): Any => [...list].sort((a, b) => apart(p.where(a.id), at) - apart(p.where(b.id), at))[0];
export const stateOf = (p: Player, id: string): string => p.rt.animators.poseOf(id)?.state ?? '';

/** The street's objects by what they have, what they are called and what their script is. */
export const having = (game: Game, component: string): Any[] => game.objects.filter((e) => e.components[component] !== undefined);
export const named = (game: Game, name: string): Any[] => game.objects.filter((e) => e.name === name);
export const scripted = (game: Game, script: string): Any[] => game.objects.filter((e) => e.components.behavior?.behaviorId === script);

/** What the player does, with a look at everything after each step. */
export function* watched(doing: Doing, look: () => void): Doing {
  for (const press of doing) {
    yield press;
    look();
  }
}

/** Some objects, and where they were when it was made. */
export class Things {
  private readonly from: ReadonlyMap<string, Vec3>;

  constructor(private readonly p: Player, private readonly list: readonly Any[]) {
    this.from = new Map(list.map((e) => [e.id, p.where(e.id)]));
  }

  /** How far from there each is now, the furthest first. */
  get now(): number[] {
    return this.list.map((e) => apart(this.p.where(e.id), this.from.get(e.id)!)).sort((a, b) => b - a);
  }

  /** The furthest from there each gets while the player does something. */
  *furthest(doing: Doing): Generator<Press, number[], void> {
    const most = new Map<string, number>();
    yield* watched(doing, () => this.list.forEach((e) => most.set(e.id, Math.max(most.get(e.id) ?? 0, apart(this.p.where(e.id), this.from.get(e.id)!)))));
    return [...most.values()].sort((a, b) => b - a);
  }
}

/** The state of the world after every second of play, as digests. */
export type Seconds = readonly { readonly stepIndex: number; readonly digest: string }[];
export interface Played {
  /** What the game says went wrong: a place that nobody gets to would be told here too. */
  readonly errors: Any;
  readonly sounds: string[];
  readonly seconds: Seconds;
}
/** Ticks a game a step at a time as long as `on` says so, and notes its state every second. */
async function ticked(h: Harness, on: () => boolean): Promise<Seconds> {
  const seconds: Any[] = [];
  for (let step = 1; on(); step += 1) {
    await h.tick(10 + step / RATE);
    if (step % RATE === 0) seconds.push((await h.access.runDigests())!.now);
  }
  return seconds;
}
/** Plays what a player does on the page's side, to its end (`longest`: the seconds of play it may take). */
export async function plays(game: Game, player: Player, longest: number): Promise<Played> {
  const page = await startHarness('single', { ...game.config, wrapPhysics: (port) => (player.port = port), input: player });
  player.rt = page.rt;
  const seconds = await ticked(page, () => {
    if (player.failed !== null) throw player.failed;
    if (player.frames.length > longest * RATE) throw new Error(`not through after ${longest} s, at ${player.at.join(', ')}`);
    return !player.done;
  });
  const diagnostics = page.rt.getDiagnostics();
  const played = { errors: diagnostics.ok ? diagnostics.diagnostics.errors : [diagnostics], sounds: [...new Set(page.sounds)].sort(), seconds };
  await page.dispose();
  return played;
}
/** What was pressed, played by the simulation in its worker for as many seconds. */
export async function inWorker(game: Game, player: Player, { length }: Seconds): Promise<Seconds> {
  const worker = await startHarness('worker', { ...game.config, replay: player.frames });
  let steps = 0;
  const seconds = await ticked(worker, () => (steps += 1) <= length * RATE);
  await worker.dispose();
  return seconds;
}
/** The sounds that were played and are in no file of the build. */
export const without = (game: Game, sounds: readonly string[]): string[] => sounds.filter((id) => game.config.snapshot.audioDurations[id] === undefined);
