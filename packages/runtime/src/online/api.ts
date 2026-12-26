/** `ctx.online`: what a script reads and asks of online play. */
import type { BehaviorOnline, OnlineGameFound, OnlineHosted, OnlineHostOptions, OnlineOptionValue } from '../types-online';
import type { JoinOptions, OnlineView } from './setup';

/** What the script's side reaches (a game that is never played online has none of it). */
export interface OnlineApiHost {
  view(): OnlineView;
  /** The game's options as they are now. */
  options(): Readonly<Record<string, unknown>>;
  join(to: JoinOptions): string | null;
  leave(): void;
  readonly canHost: boolean;
  /** Start a server beside this game and join it (false: it cannot). */
  host(options: OnlineHostOptions): boolean;
  hosted(): OnlineHosted | null;
  find(on: boolean): boolean;
  games(): readonly OnlineGameFound[];
  showTo(slot: number): boolean;
}

const ALONE: OnlineView = Object.freeze({ state: 'alone', server: null, ping: null, ended: null, said: null });
const NONE: readonly OnlineGameFound[] = Object.freeze([]);

/** `ctx.online` (`o` null: this game is played on one machine only). */
export function onlineApi(o: OnlineApiHost | null): BehaviorOnline {
  const view = (): OnlineView => o?.view() ?? ALONE;
  return Object.freeze({
    get state() { return view().state; },
    get server() { return view().server; },
    get ping() { return view().ping; },
    get ended() { return view().ended; },
    option: (id: string): OnlineOptionValue | null => {
      const options = o?.options() ?? {};
      return Object.hasOwn(options, String(id)) ? (options[id] as OnlineOptionValue) : null;
    },
    join: (address: string, options?: { readonly password?: string; readonly name?: string }): boolean => {
      if (o === null || typeof address !== 'string') return false;
      return o.join({ address: address.trim(), ...(typeof options?.password === 'string' ? { password: options.password } : {}), ...(typeof options?.name === 'string' ? { names: [options.name] } : {}) }) === null;
    },
    leave: () => o?.leave(),
    canHost: o?.canHost ?? false,
    host: (options: OnlineHostOptions = {}): boolean => o?.host(options) ?? false,
    get hosted() { return o?.hosted() ?? null; },
    find: (on: boolean): boolean => o?.find(on === true) ?? false,
    get games() { return o?.games() ?? NONE; },
    showTo: (slot: number): boolean => o?.showTo(slot) ?? true,
  });
}
