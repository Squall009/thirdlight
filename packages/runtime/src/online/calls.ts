/**
 * What a script asks of the game while others play in it, and on which
 * machine that happens.
 *
 * A script runs where its object is decided: one on a networked object on a
 * single machine, one on an object that is not networked on every machine,
 * each doing its part. From that follows where its calls are made:
 *
 * - What is an **object's** (its health, its materials) is changed where that
 *   object is decided. A script that runs on one machine asks that machine; of
 *   one that runs everywhere the copy there does it. An object that is not
 *   networked is changed here at once, and on the server, which tells the
 *   others (`Replica.touch`).
 * - What is the **game's** (its counters, its scenes, its saves) is the
 *   server's to change, asked for in the same way.
 * - What happens in the **world** (a signal, a sound at a place) happens here
 *   at once, and the others are told when no script of theirs does the same.
 * - What is on the **screen** (the interface, the camera, the music) stays on
 *   the machine it is asked on. What an object of the server's asks for is on
 *   everybody's, and on that of who joins later when it stays so. A player's
 *   **gamepad** is at their machine: what a script has it do is done there.
 *
 * A script on an object that is not networked does the same everywhere only
 * as long as it sees the same. What a player presses is seen on their machine
 * and on the server: what the server's copy of a script does after it read
 * such a thing is told to everybody but that player's machine.
 *
 * What is one player's on the screen (`player.ui`, `player.camera`; the
 * interface and the camera of a script the server runs on what they drive) is
 * asked for at their machine, where others may play beside them.
 *
 * A call travels as its name and its arguments, and whoever hears it makes it
 * in their own game. The number of something a call started (a sound) is each
 * machine's own: the others keep theirs beside it.
 */
import { isPlainObject } from '@thirdlight/shared';

import type { BehaviorSpawnControl } from '../types';
import { padRequestOf, type PadRequest } from '../pad-output';
import type { PrimitiveEventRecord } from '../types-behavior';
import { hitRefused } from '../voxel-damage';
import { EVENT, type OnlineGame } from './game';
import { MACHINES_MAX, serialOf } from './numbers';
import type { OnlineObjects } from './objects';
import { EVERYBODY, SERVER, type Replica, type SharedMap } from './replica';
import type { OnlineWorlds, WorldEdit } from './worlds';

type Args = unknown[];
type Fn = (...args: Args) => unknown;
type Api = Readonly<Record<string, unknown>>;

interface Rule {
  /**
   * Whose what it changes is. `character`: a player character's, the one such
   * a call means when it names none; `edit`: a voxel world's, for the server
   * to put in order (`OnlineWorlds`); `sound`: the world's at a place, else the screen's;
   * `machine`: the machine's of whoever the script heard, else this one's.
   */
  readonly of: 'object' | 'character' | 'game' | 'world' | 'screen' | 'edit' | 'sound' | 'machine';
  /** The argument that names the object, or (`within`) the options object whose field of this name does. */
  readonly arg: number;
  readonly within?: string;
  /** What comes of it is followed here too, wherever it is done: it answers with a number to ask by. */
  readonly followed?: true;
  /** What it answers when another machine does it. */
  readonly answer: unknown;
  /** The part of the object it changes. */
  readonly part?: string;
  /** Every machine makes it on an object that is not networked: what comes of it is more than a value (an animator goes on from there). */
  readonly each?: true;
  /** The server does it for every character: it asks their machines itself. */
  readonly served?: true;
  /** It starts something that has a number, or its first argument is the number of such a thing: the kind of thing. */
  readonly makes?: string;
  readonly takes?: string;
  /** What it sets on the screen or in the world, when it stays set; `merged`: the argument that only names what changes. */
  readonly stays?: (args: Args) => string;
  readonly merged?: number;
}

const object = (part?: string, more: Partial<Rule> = {}): Rule => ({ of: 'object', arg: 0, answer: true, ...(part !== undefined ? { part } : {}), ...more });
const character = (arg: number, more: Partial<Rule> = {}): Rule => ({ of: 'character', arg, answer: true, ...more });
const game = (answer: unknown = true): Rule => ({ of: 'game', arg: -1, answer });
const world = (more: Partial<Rule> = {}): Rule => ({ of: 'world', arg: -1, answer: true, ...more });
const screen = (more: Partial<Rule> = {}): Rule => ({ of: 'screen', arg: -1, answer: true, ...more });
const stays = (key: string, args = 0, more: Partial<Rule> = {}): Rule => screen({ stays: (a) => [key, ...a.slice(0, args)].join('/'), ...more });
const edit: Rule = { of: 'edit', arg: -1, answer: true };
const animator = object('animator', { each: true });
const sprite = object('sprite', { each: true });
const place = object('place');
const walker = object('walker', { each: true });
const senses = object('senses', { each: true });

/** Every call that changes something others see, by the name it has for a script. */
const RULES: Readonly<Record<string, Readonly<Record<string, Rule>>>> = {
  signals: { emit: world() },
  messages: { send: object(undefined, { arg: 3 }) },
  health: { damage: object('health'), heal: object('health') },
  patrol: { setActive: object('patrol'), turn: object('patrol') },
  walker: { go: walker, stop: walker, face: walker, avoid: walker },
  senses: { tell: senses, forget: senses, look: senses, noise: world(), crouch: object('seenAs'), visible: object('seenAs') },
  hitbox: { setActive: object('hitbox') },
  collectible: { restore: object('collected') },
  look: { set: object('look'), clear: object('look') },
  materials: { set: object('materials'), reset: object('materials'), setData: object('materials') },
  parts: { set: object('fields'), clear: object('fields') },
  entity: { set: object('fields', { answer: Object.freeze({ ok: true, field: '', code: '', message: '' }) }) },
  sockets: { attach: object('attached'), detach: object('attached') },
  body: { push: place, setVelocity: place, place, setActive: place, blast: world() },
  animator: { set: animator, trigger: animator, play: animator, setLookTarget: animator, setLookPoint: animator, setLookWeight: animator, setSpeed: animator, setMorph: animator },
  sprite: { play: sprite, queue: sprite, stop: { ...sprite, answer: undefined }, show: sprite, setSpeed: sprite, setDirection: sprite, face: sprite, setSheet: sprite },
  character: {
    impulse: character(1), letGo: character(0), place: character(2, { served: true }), stop: character(0, { followed: true }), turn: character(1),
    walkTo: character(1, { within: 'entityId', followed: true }),
    setEnabled: character(1), setStance: character(1), setPlane: character(0),
  },
  lifecycle: { respawn: character(1, { served: true }), setSpawn: game(), restart: game() },
  game: { add: game(), setVisible: object('shown', { answer: undefined }) },
  save: { set: game(), remove: game(undefined) },
  saves: { write: game(), save: game(), load: game(), delete: game() },
  scenes: { load: game(undefined), unload: game(undefined), reload: game(undefined), setActive: game(undefined) },
  shell: { nextScene: game() },
  players: { drive: game() },
  spawner: { destroy: game() },
  environment: { set: stays('environment'), blend: stays('environment'), setWind: stays('wind') },
  effects: { play: world({ makes: 'effect' }), stop: world({ takes: 'effect' }), setParams: world({ takes: 'effect' }) },
  decals: { spawn: world({ makes: 'decal' }), remove: world({ takes: 'decal' }) },
  timeline: {
    play: world({ makes: 'timeline' }), pause: world({ takes: 'timeline' }), resume: world({ takes: 'timeline' }), stop: world({ takes: 'timeline' }),
    skip: world({ takes: 'timeline' }), seek: world({ takes: 'timeline' }),
  },
  audio: {
    play: { of: 'sound', arg: -1, answer: 0, makes: 'sound' }, stinger: screen({ makes: 'sound' }), stopAll: screen(),
    stop: world({ takes: 'sound' }), fade: world({ takes: 'sound' }), setVolume: world({ takes: 'sound' }), setPitch: world({ takes: 'sound' }), setLoop: world({ takes: 'sound' }),
    music: stays('music'), releaseMusic: stays('music'), duck: stays('duck'), unduck: stays('duck'), setBusVolume: stays('bus', 1),
  },
  ui: { set: stays('ui', 1), clear: stays('ui', 1), show: stays('shown', 1), hide: stays('shown', 1), setText: screen({ stays: (a) => `text/${String(a[0])}/${String(a[1])}/${String(a[3] ?? '')}` }), play: screen(), focus: screen() },
  camera: {
    activate: stays('camera', 1), deactivate: stays('camera', 1), setPriority: stays('priority', 1), setTarget: stays('target', 1), set: stays('camera.set', 1, { merged: 1 }),
    setSeeThrough: stays('seeThrough', 0, { merged: 0 }), turn: screen(), shake: screen(), kick: screen(),
  },
  // (A gamepad's trigger stays as it was set, the rest passes.)
  pads: { play: screen({ answer: undefined }), hold: screen({ answer: undefined, stays: (a) => `trigger/${(a[0] as Extract<PadRequest, { op: 'trigger' }>).side}` }) },
  modes: { switch: stays('mode') },
  dialogue: { start: screen(), stop: screen(), advance: screen(), choose: screen(), resume: screen(), set: game() },
  // (`write`: what a hit left, as the server tells it; no script makes one.)
  voxel: { set: edit, dig: edit, paint: edit, damage: edit, write: edit, restore: edit },
  app: { quit: { of: 'machine', arg: -1, answer: Object.freeze({ ok: true }) } },
};
/** What each player at a machine has for themselves on its screen. */
const OWN_APIS = ['ui', 'camera'] as const;
type OwnApi = (typeof OWN_APIS)[number];
const isOwnApi = (api: string): api is OwnApi => (OWN_APIS as readonly string[]).includes(api);
const ruleOf = (api: string, method: string): Rule | undefined => (Object.hasOwn(RULES, api) && Object.hasOwn(RULES[api]!, method) ? RULES[api]![method] : undefined);

/** The part of an object a component's fields belong to. */
const partOf = (component: unknown): string => {
  if (component === 'transform') return 'place';
  if (component === 'materialParams') return 'materials';
  return component === 'object' ? 'shown' : 'fields';
};

/** A call on its way to the others. */
interface Told {
  /** Its name and arguments (`u`: which of them are undefined). */
  readonly c: string;
  readonly a: Args;
  readonly u?: readonly number[];
  /** The object that asked for it, where the call has an owner. */
  readonly o?: string;
  /** The player at that machine whose own it is. */
  readonly p?: number;
  /** It happens for everybody; `h`: the number of what it started there. Without it the machine is asked to do it where it belongs (`n`: how often that was passed on). */
  readonly w?: 1;
  readonly h?: number;
  readonly n?: number;
}

/** A call at hand: `make` makes it in this machine's game. */
interface Call {
  readonly api: string;
  readonly method: string;
  readonly args: Args;
  readonly owner?: string;
  readonly make: () => unknown;
}

/**
 * The other machines whose own copy of a script does the same as this one's (null: every one of them does, it runs
 * everywhere alike).
 */
type Alike = readonly number[] | null;
const NOBODY_ELSE: Alike = Object.freeze([]);
/** No machine: that of a player who is not there, or not any more. */
const NOWHERE = -1;

/** What a player's machine answers a script that puts a save in place of a world's changes. */
const SERVER_RESTORES = Object.freeze({ ok: false, reason: 'invalid', message: 'in an online game the server restores the world, and everybody gets it from there' });
/** What a player's machine answers a hit on a voxel world: the server makes it. */
const SERVER_HITS = Object.freeze({ ok: true, edit: 0, cells: 0, damaged: 0, broken: 0 });
/** Who asked for a change passes it on at most this often: objects change hands while it is on its way. */
const PASSED_MAX = 3;
/** Numbers of what other machines started, and of what was started here for them, kept at most. */
const NUMBERS_MAX = 4096;
/** Steps a value a script of this machine wrote on an object that is not networked stands before the server's: what is told is a moment old, and the script may be at it every step. */
const OWN_WRITE_STEPS = 60;
/** Who writes what another machine's script asked for. */
const WRITER = 'a script on another machine';

export interface CallsHost {
  readonly game: OnlineGame;
  readonly objects: OnlineObjects;
  /** The table of the game played together (null: this machine plays alone). */
  table(): Replica | null;
  /** A script's calls as they are made in this machine's game. */
  fields(): PropertyDescriptorMap;
  /** A player leaves the game played together: whether they were in it. */
  sendAway(slot: number): boolean;
  readonly worlds: OnlineWorlds;
  /** The machine a player is at (undefined: nobody has that number), and on a server every player's machine. */
  machineOf(slot: number): number | undefined;
  machines(): ReadonlySet<number>;
}

export class OnlineCalls {
  /** What the server's objects put on everybody's screen, by what it sets. */
  private readonly standing = new Map<string, unknown>();
  /** The object whose script runs now (null: none). */
  private acting: string | null = null;
  /** On a server: the machines of the players it read the input of. */
  private readonly reads = new Set<number>();
  /** The one player it speaks to, and their machine (null: whoever it is for anyway). */
  private only: { readonly machine: number; readonly slot: number } | null = null;
  /** What was started here and told (`kind:number` → the one machine told, or those of the others that have their own), and what others started (`machine:kind:number` → the number here). */
  private readonly told = new Map<string, number | readonly number[]>();
  private readonly theirs = new Map<string, number>();
  /** The step a script of this machine last wrote a part of an object that is not networked (`part:id`). */
  private readonly wrote = new Map<string, number>();
  /** The wrapped controls, by the engine's own. */
  private readonly wrapped = new WeakMap<object, unknown>();

  constructor(private readonly host: CallsHost) {}

  /** A run begins with nothing asked. */
  newRun(): void {
    this.standing.clear();
    this.told.clear();
    this.theirs.clear();
    this.wrote.clear();
  }

  // ---- What scripts get ---------------------------------------------------------

  /** A step context's members, with every call that others must see made where it belongs. */
  around(fields: PropertyDescriptorMap): PropertyDescriptorMap {
    const out: PropertyDescriptorMap = { ...fields };
    const put = (name: string, value: unknown): void => void (out[name] = { value, enumerable: true });
    for (const api of Object.keys(RULES)) {
      const raw = fields[api]?.value as Api | undefined;
      if (typeof raw === 'object' && raw !== null && api !== 'spawner') put(api, this.control(api, raw));
    }
    const callerIs = fields['callerIs']?.value as ((id: string | null) => void) | undefined;
    put('callerIs', (id: string | null): void => {
      this.acting = id;
      this.only = null;
      if (this.reads.size > 0) this.reads.clear();
      callerIs?.(id);
    });
    put('leftElsewhere', (id: string): boolean => {
      const table = this.host.table();
      return table !== null && this.host.objects.leftElsewhere(table, id);
    });
    const audioOwned = fields['audioOwned']?.value as ((id: string) => Api) | undefined;
    if (audioOwned !== undefined) put('audioOwned', (id: string) => this.control('audio', audioOwned(id), [], id));
    const animators = fields['animators']?.value as { of(id: string): Api | null; sprite(id: string): Api | null } | undefined;
    if (animators !== undefined) put('animators', { of: (id: string) => this.handle('animator', id, animators.of(id)), sprite: (id: string) => this.handle('sprite', id, animators.sprite(id)) });
    const entities = fields['entities']?.value as { handle(writer: string, ref: unknown): Api | null } | undefined;
    if (entities !== undefined) put('entities', { handle: (writer: string, ref: unknown) => this.handle('entity', ref, entities.handle(writer, ref)) });
    const voxels = fields['voxels']?.value as Api | undefined;
    if (voxels !== undefined) put('voxels', withMembers(voxels, this.changing(voxels)));
    const spawner = fields['spawner']?.value as BehaviorSpawnControl | undefined;
    const spawnerOwned = fields['spawnerOwned']?.value as ((id: string) => BehaviorSpawnControl) | undefined;
    if (spawner !== undefined) put('spawner', this.spawner(spawner));
    if (spawnerOwned !== undefined) put('spawnerOwned', (id: string) => this.spawner(spawnerOwned(id), id));
    const parts = out['parts']?.value as Api | undefined;
    if (parts !== undefined) put('parts', withMembers(parts, { setMany: (batch: unknown) => this.setMany(parts, batch) }));
    for (const api of ['ui', 'dialogue']) {
      const raw = out[api]?.value as (Api & Parameters<OnlineCalls['noticing']>[0]) | undefined;
      if (raw !== undefined) put(api, withMembers(raw, this.noticing(raw)));
    }
    const players = out['players']?.value as Api | undefined;
    if (players !== undefined) put('players', withMembers(players, { leave: (slot: unknown) => (this.host.table() === null ? (players['leave'] as Fn)(slot) : typeof slot === 'number' && this.host.sendAway(slot)), join: (options: unknown) => (this.host.table() === null ? (players['join'] as Fn)(options) : 0) }));
    return out;
  }

  /** The voxel worlds by name, and what changes the first one of them. */
  private changing(voxels: Api): Record<string, Fn> {
    const world = (name: unknown): Api | null => this.handle('voxel', name, (voxels['world'] as Fn)(name) as Api | null);
    const first = Object.keys(RULES['voxel']!).map((method): [string, Fn] => [method, (...args) => ((world((voxels['worlds'] as () => readonly string[])()[0]) ?? voxels)[method] as Fn)(...args)]);
    return { world, ...Object.fromEntries(first) };
  }

  private handle(api: string, name: unknown, raw: Api | null): Api | null {
    return raw === null ? null : this.control(api, raw, [name]);
  }

  /** A control with its calls routed (`first`: the arguments its calls get in front, `owner`: the object it is for). */
  private control(api: string, raw: Api, first: Args = [], owner?: string): Api {
    const known = this.wrapped.get(raw);
    if (known !== undefined) return known as Api;
    const members: Record<string, Fn> = {};
    for (const [method, rule] of Object.entries(RULES[api]!)) {
      const fn = raw[method] as Fn | undefined;
      if (typeof fn !== 'function') continue;
      members[method] = (...args: Args) => {
        const table = this.host.table();
        if (table === null) return fn.apply(raw, args);
        return this.route(table, rule, { api, method, args: [...first, ...args], ...(owner !== undefined ? { owner } : {}), make: () => fn.apply(raw, args) }, this.alike(table), 0);
      };
    }
    const made = withMembers(raw, members);
    this.wrapped.set(raw, made);
    return made;
  }

  /** Parts for many at once: those another machine decides are asked for one by one. */
  private setMany(parts: Api, batch: unknown): unknown {
    const raw = this.host.fields()['parts']!.value as Api;
    const table = this.host.table();
    if (table === null || !Array.isArray(batch)) return (raw['setMany'] as Fn)(batch);
    let n = 0;
    for (const b of batch as { entityId: unknown; slot: unknown; assetId: unknown }[]) if ((b.assetId === null ? (parts['clear'] as Fn)(b.entityId, b.slot) : (parts['set'] as Fn)(b.entityId, b.slot, b.assetId)) === true) n += 1;
    return n;
  }

  // ---- Where a call is made ----------------------------------------------------------

  /** The script that runs now runs on this machine only: its object is networked. */
  private alone(table: Replica): boolean {
    return this.acting !== null && this.host.objects.ownerOf(table, this.acting) !== null;
  }

  /** Where else the script that runs now does the same. */
  private alike(table: Replica): Alike {
    if (this.alone(table)) return NOBODY_ELSE;
    return this.reads.size === 0 ? null : [...this.reads];
  }

  /** What the script that runs now puts on the screen from here on is for this player's machine (0: for whoever it is for anyway); false: they are not here, and it is for nobody. */
  showTo(slot: number): boolean {
    const machine = slot === 0 || this.host.table() === null ? null : this.host.machineOf(slot);
    this.only = machine === null ? null : { machine: machine ?? NOWHERE, slot };
    return machine !== undefined;
  }

  /** `player.ui` or `player.camera`, whichever machine they are at (`raw`: as it is in this machine's game). */
  ownOf<T extends object>(api: OwnApi, slot: number, raw: T): T {
    const known = this.wrapped.get(raw);
    if (known !== undefined) return known as T;
    const members: Record<string, Fn> = {};
    for (const [method, rule] of Object.entries(RULES[api]!)) {
      const fn = (raw as Api)[method] as Fn | undefined;
      if (typeof fn !== 'function') continue;
      members[method] = (...args: Args) => {
        const table = this.host.table();
        const make = (): unknown => fn.apply(raw, args);
        return table === null ? make() : this.forPlayer(table, rule, { api, method, args, make }, this.alike(table), slot);
      };
    }
    const made = withMembers(raw as Api, members) as T;
    this.wrapped.set(raw, made);
    return made;
  }

  /** The script that runs now, on a server, found these players using an action or saw what they clicked. */
  read(slots: readonly number[]): void {
    if (this.host.table()?.machine !== SERVER) return;
    // Who left right after it was heard all the same.
    for (const slot of slots) this.reads.add(this.host.machineOf(slot) ?? NOWHERE);
  }

  /** The machines whose screens what the script that runs now starts is on: everybody's; of a script that runs everywhere, those of whoever it heard. */
  audience(): ReadonlySet<number> {
    const table = this.host.table();
    const those = this.only !== null ? [this.only.machine] : table !== null && !this.alone(table) && this.reads.size > 0 ? [...this.reads] : null;
    return those === null ? this.host.machines() : new Set(those.filter((machine) => machine !== NOWHERE));
  }

  /** A script has a player's gamepad do something (`player` null: that of whoever it speaks to, else of the first player at each machine it is for): their machine does it. */
  pad(asked: PadRequest): void {
    const { game } = this.host;
    const request = { ...asked, player: asked.player ?? this.only?.slot ?? null };
    const make = (): void => game.pads.push(request);
    const table = this.host.table();
    if (table === null) return make();
    const api = 'pads';
    const method = request.op === 'trigger' ? 'hold' : 'play';
    const call: Call = { api, method, args: [request], make };
    const alike = this.alike(table);
    if (request.player === null) return void this.route(table, ruleOf(api, method)!, call, alike, 0);
    const machine = this.host.machineOf(request.player);
    if (machine === table.machine) make();
    else if (machine !== undefined && alike?.includes(machine) === false) table.tell(EVENT.call, { ...pack(call), w: 1 }, machine);
  }

  /** What a script reads of what players at other machines did. */
  private noticed<T extends { readonly player: number }>(events: readonly T[]): readonly T[] {
    if (events.length > 0) this.read(events.map((e) => e.player));
    return events;
  }

  /** The step's events of an interface or a conversation, and the one a script asks for. */
  private noticing<T extends { readonly player: number }>(raw: { events(): readonly T[]; event(...args: never[]): T | null }): Record<string, unknown> {
    return {
      events: () => this.noticed(raw.events()),
      event: (...args: never[]) => {
        const e = raw.event(...args);
        return e === null ? null : this.noticed([e])[0];
      },
    };
  }

  private route(table: Replica, rule: Rule, call: Call, alike: Alike, passed: number): unknown {
    const server = table.machine === SERVER;
    let { of } = rule;
    if (of === 'sound') {
      const at = call.args[1] as { entityId?: unknown; position?: unknown } | undefined;
      of = at?.entityId !== undefined || at?.position !== undefined ? 'world' : 'screen';
    }
    if (of === 'object' || of === 'character') {
      const id = this.subject(rule, call.args);
      if (id !== null) return this.onObject(table, rule, call, alike, passed, id);
      if (of === 'character') return call.make();
      of = 'world';
    }
    if (passed === 0 && isOwnApi(call.api)) {
      // The player it speaks to; of a script the server runs on what a player drives, that player.
      const slot = this.only?.slot ?? (server ? this.host.game.players.calling() : undefined);
      if (typeof slot === 'number') return this.forPlayer(table, rule, call, alike, slot);
    }
    if (this.only !== null && passed === 0 && (of === 'world' || of === 'screen')) return this.forOne(table, rule, call, alike, this.only.machine);
    if (of === 'machine') {
      if (!server || this.reads.size === 0) return call.make();
      // A player's wish at their machine ends the game there, not the server.
      if (alike?.length === 0) for (const machine of this.reads) if (machine !== NOWHERE) table.tell(EVENT.call, { ...pack(call), w: 1 }, machine);
      return rule.answer;
    }
    if (of === 'edit') return this.edit(table, call, alike, passed);
    if (of === 'game') {
      if (server) return call.make();
      if (alike !== null) this.ask(table, SERVER, call, passed);
      return rule.answer;
    }
    const made = call.make();
    if (made === false || made === 0) return made;
    if (rule.takes !== undefined && typeof call.args[0] === 'number') {
      // Who was told of its start is told how it goes on, whatever made the script do it.
      const theirs = this.told.get(`${rule.takes}:${call.args[0]}`);
      if (typeof theirs === 'number') table.tell(EVENT.call, { ...pack(call), w: 1 }, theirs);
      else if (theirs !== undefined) this.others(table, call, theirs);
    } else if (alike === null) return made;
    else if (of === 'world' || (server && alike.length === 0)) {
      if (rule.stays !== undefined) this.stand(rule, call);
      else {
        this.others(table, call, alike, typeof made === 'number' ? made : undefined);
        if (rule.makes !== undefined) keep<number | readonly number[]>(this.told, `${rule.makes}:${String(made)}`, alike);
      }
    }
    return made;
  }

  /** A call for one machine's screen: made there, and on a server, whose own screen nobody sees, for its number. */
  private forOne(table: Replica, rule: Rule, call: Call, alike: Alike, machine: number): unknown {
    if (machine === table.machine) return call.make();
    const made = machine !== NOWHERE && table.machine === SERVER ? call.make() : rule.makes !== undefined ? 0 : rule.answer;
    if (machine === NOWHERE || made === false || alike === null || alike.includes(machine)) return made;
    const number = typeof made === 'number' && made > 0 ? made : undefined;
    table.tell(EVENT.call, { ...pack(call), w: 1, ...(number !== undefined ? { h: number } : {}) }, machine);
    if (rule.makes !== undefined && number !== undefined) keep<number | readonly number[]>(this.told, `${rule.makes}:${number}`, machine);
    return made;
  }

  /** A call for what is one player's own on the screen: made at their machine, for them alone. What they are shown is known here too, for scripts that ask. */
  private forPlayer(table: Replica, rule: Rule, call: Call, alike: Alike, slot: number): unknown {
    const machine = this.host.machineOf(slot);
    const make = (): unknown => this.make(call.api, call.method, call.args, undefined, slot);
    if (machine === undefined || machine === table.machine) return make();
    const made = call.api === 'ui' ? make() : rule.answer;
    if (made !== false && alike !== null && !alike.includes(machine)) table.tell(EVENT.call, { ...pack(call), w: 1, p: slot }, machine);
    return made;
  }

  /**
   * A voxel world is changed: here at once, and on every machine in the order the server makes the changes. A hit takes
   * from what is there, so made here and once more when it is told it would take twice: the server alone makes it, and
   * tells the cells as it left them.
   */
  private edit(table: Replica, call: Call, alike: Alike, passed: number): unknown {
    const server = table.machine === SERVER;
    const { worlds } = this.host;
    const hits = call.method === 'damage';
    const tell = (answer: unknown): unknown => {
      if (!isPlainObject(answer) || answer['ok'] !== true || answer['cells'] === 0) return answer;
      if (!hits) table.tell(EVENT.call, { ...pack(call), w: 1 }, EVERYBODY);
      else for (const left of worlds.hit(String(call.args[0]), answer['edit'] as number)) table.tell(EVENT.call, { c: 'voxel.write', a: [call.args[0], left.region, left.cells], w: 1 }, EVERYBODY);
      return answer;
    };
    // Only the server tells what a hit left.
    if (call.method === 'write') return false;
    if (call.method === 'restore') {
      if (!server || passed > 0) return SERVER_RESTORES;
      const made = call.make();
      if (isPlainObject(made) && made['ok'] === true) worlds.anew(call.args[0] as string);
      return made;
    }
    // What a player's machine asks for waits where its cells are not loaded here; a script is told so, and asks again.
    if (passed > 0) return void worlds.edit(editOf(call), tell);
    if (server) return tell(call.make());
    if (hits) {
      const wrong = hitRefused(call.args[1], call.args[2]);
      if (wrong === null && alike !== null) this.ask(table, SERVER, call, passed);
      return wrong ?? SERVER_HITS;
    }
    const made = call.make();
    if (alike !== null && isPlainObject(made) && made['ok'] === true && made['cells'] !== 0) this.ask(table, SERVER, call, passed);
    return made;
  }

  /** The object a call is about (null: it names none). */
  private subject(rule: Rule, args: Args): string | null {
    const named = args[rule.arg];
    const id = rule.within === undefined ? named : isPlainObject(named) ? named[rule.within] : undefined;
    if (typeof id === 'string' && id !== '') return id;
    return rule.of === 'character' ? this.host.game.chars.controllers.meant ?? null : null;
  }

  private onObject(table: Replica, rule: Rule, call: Call, alike: Alike, passed: number, id: string): unknown {
    const server = table.machine === SERVER;
    const owner = table.ownerOf(id);
    if (owner === table.machine || (owner !== null && server && rule.served === true)) return call.make();
    if (owner !== null) {
      if (alike?.includes(owner) === false) {
        call.args[rule.arg] = rule.within === undefined ? id : { ...(call.args[rule.arg] as object | undefined), [rule.within]: id };
        this.ask(table, rule.served === true ? SERVER : owner, call, passed);
      }
      return rule.followed === true ? call.make() : rule.answer;
    }
    const made = call.make();
    if (made === false || (isPlainObject(made) && made['ok'] === false)) return made;
    const part = call.api === 'entity' ? partOf(call.args[1]) : rule.part;
    if (part === undefined || rule.each === true) {
      if (alike !== null) this.others(table, call, alike);
      if (part !== undefined) this.touch(table, id, part, true);
    } else if (server) this.touch(table, id, part, false);
    else {
      keep(this.wrote, `${part}:${id}`, this.host.game.sim.stepIndex);
      if (alike !== null) this.ask(table, SERVER, call, passed);
    }
    return made;
  }

  private touch(table: Replica, id: string, part: string, quiet: boolean): void {
    const o = table.machine === SERVER ? this.host.objects.known(table, id) : null;
    if (o !== null) table.touch(o, part, quiet);
  }

  /** A conversation at this machine set a variable: the server keeps them. */
  variableSet(name: string, value: unknown): void {
    const table = this.host.table();
    if (table !== null && table.machine !== SERVER) table.tell(EVENT.call, { c: 'dialogue.set', a: [name, value] }, SERVER);
  }

  /** A timeline, which every machine plays, keys a part of an object. */
  keyed(id: string, part: string): void {
    const table = this.host.table();
    if (table !== null && table.ownerOf(id) === null) this.touch(table, id, part, true);
  }

  /** Whether a script of this machine is at a part of an object that is not networked: what the server says of it waits. */
  busy(id: string, part: string): boolean {
    const at = this.wrote.get(`${part}:${id}`);
    return at !== undefined && this.host.game.sim.stepIndex - at < OWN_WRITE_STEPS;
  }

  /** Something the server's object set for everybody stays set. */
  private stand(rule: Rule, call: Call): void {
    const key = rule.stays!(call.args);
    const args = [...call.args];
    const before = this.standing.get(key) as Told | undefined;
    if (rule.merged !== undefined && before !== undefined) args[rule.merged] = { ...(before.a[rule.merged] as object), ...(args[rule.merged] as object) };
    // A value of the interface replaces what was set inside it.
    if (key.startsWith('ui/')) for (const k of this.standing.keys()) if (k.startsWith(`${key}.`)) this.standing.delete(k);
    // Who comes later hears them in the order they were set.
    this.standing.delete(key);
    this.standing.set(key, pack({ ...call, args }));
  }

  // ---- The others ------------------------------------------------------------------------

  private ask(table: Replica, machine: number, call: Call, passed: number): void {
    if (passed < PASSED_MAX) table.tell(EVENT.call, { ...pack(call), ...(passed > 0 ? { n: passed } : {}) }, machine);
  }

  /** The others make a call too, but for those (`alike`) whose own script did. */
  private others(table: Replica, call: Call, alike: readonly number[], number?: number): void {
    const told: Told = { ...pack(call), w: 1, ...(number !== undefined ? { h: number } : {}) };
    if (alike.length === 0) table.tell(EVENT.call, told, EVERYBODY);
    else for (const machine of this.host.machines()) if (!alike.includes(machine)) table.tell(EVENT.call, told, machine);
  }

  /** A call of another machine's script. */
  heard(value: unknown, from: number): void {
    const table = this.host.table();
    const call = this.unpack(value);
    if (table === null || call === null) return;
    const rule = ruleOf(call.api, call.method)!;
    const { w, h, n } = value as Told;
    try {
      if (w !== 1) return void this.route(table, rule, call, NOBODY_ELSE, (typeof n === 'number' ? n : 0) + 1);
      if (rule.of === 'edit') return void this.host.worlds.edit(editOf(call));
      if (rule.takes !== undefined && typeof call.args[0] === 'number') {
        const here = this.theirs.get(`${from}:${rule.takes}:${call.args[0]}`);
        if (here === undefined) return;
        call.args[0] = here;
      }
      const made = call.make();
      if (rule.makes !== undefined && typeof h === 'number' && typeof made === 'number') keep(this.theirs, `${from}:${rule.makes}:${h}`, made);
      const id = rule.of === 'object' ? this.subject(rule, call.args) : null;
      if (id !== null && rule.part !== undefined) this.touch(table, id, rule.part, true);
    } catch {
      // A call its script got wrong is reported where that script runs.
    }
  }

  private unpack(value: unknown): Call | null {
    const v = value as Partial<Told> | null;
    if (!isPlainObject(v) || typeof v.c !== 'string' || !Array.isArray(v.a)) return null;
    const dot = v.c.indexOf('.');
    const api = v.c.slice(0, dot);
    const method = v.c.slice(dot + 1);
    if (ruleOf(api, method) === undefined) return null;
    const args = v.a.map((x, i) => (Array.isArray(v.u) && v.u.includes(i) ? undefined : (x as unknown)));
    const owner = typeof v.o === 'string' ? v.o : undefined;
    const player = typeof v.p === 'number' ? v.p : undefined;
    return { api, method, args, ...(owner !== undefined ? { owner } : {}), make: () => this.make(api, method, args, owner, player) };
  }

  /** A call in this machine's own game (`player`: for what is theirs). */
  private make(api: string, method: string, args: Args, owner?: string, player?: number): unknown {
    const fields = this.host.fields();
    const [first, ...rest] = args;
    const on = (target: unknown, given: Args): unknown => {
      const fn = (target as Api | null | undefined)?.[method];
      return typeof fn === 'function' ? (fn as Fn).apply(target, given) : false;
    };
    if (player !== undefined && isOwnApi(api)) return on((api === 'ui' ? this.host.game.ui : this.host.game.views).controlOf(player), args);
    if (api === 'animator') return on((fields['animators']?.value as { of(id: unknown): unknown } | undefined)?.of(first), rest);
    if (api === 'sprite') return on((fields['animators']?.value as { sprite(id: unknown): unknown } | undefined)?.sprite(first), rest);
    if (api === 'entity') return on((fields['entities']?.value as { handle(writer: string, id: unknown): unknown } | undefined)?.handle(WRITER, first), rest);
    if (api === 'voxel' && method === 'write') return this.host.worlds.write(String(first), rest[1]);
    if (api === 'voxel') return on((fields['voxels']?.value as { world(name: unknown): unknown } | undefined)?.world(first), rest);
    if (api === 'pads') {
      const request = padRequestOf(first);
      return request === null ? false : this.host.game.pads.push(request);
    }
    if (api === 'audio' && owner !== undefined) return on((fields['audioOwned']?.value as ((id: string) => unknown) | undefined)?.(owner), args);
    return on(fields[api]?.value, args);
  }

  /** What stays set on everybody's screen, as the table tells it. */
  get map(): SharedMap {
    return {
      name: 'standing',
      values: () => this.standing,
      apply: (_key, value) => {
        const call = this.unpack(value);
        try {
          call?.make();
        } catch {
          // A call its script got wrong is reported where that script runs.
        }
      },
    };
  }

  // ---- Copies ---------------------------------------------------------------------------------

  private spawner(raw: BehaviorSpawnControl, origin?: string): BehaviorSpawnControl {
    const known = this.wrapped.get(raw);
    if (known !== undefined) return known as BehaviorSpawnControl;
    const made: BehaviorSpawnControl = Object.freeze({
      spawn: (prefabId: string, options: Parameters<BehaviorSpawnControl['spawn']>[1]): string | null => {
        const table = this.host.table();
        const sharing = table === null || table.machine === SERVER ? null : this.host.objects.sharingOf(prefabId);
        const alone = table !== null && this.alone(table);
        // One that is every machine's own is made here; so is one for the player whose object asks.
        if (table === null || sharing === null || (alone && sharing.by === 'player')) return raw.spawn(prefabId, options);
        // The server makes it: with the ids a script got here, or because its own copy of the script asks for one.
        const ids = this.host.game.entities.spawnRequests.promised(prefabId, options);
        if (ids !== null && alone) table.tell(EVENT.spawn, { p: prefabId, o: options, i: ids, ...(origin !== undefined ? { f: origin } : {}) }, SERVER);
        return ids?.[0] ?? null;
      },
      destroy: (id: string): boolean => {
        const table = this.host.table();
        const { entities } = this.host.game;
        const owner = table === null || typeof id !== 'string' ? null : table.ownerOf(id);
        if (table === null || table.machine === SERVER || owner === table.machine) return raw.destroy(id);
        if (owner === null) {
          const promised = typeof id === 'string' && entities.spawnRequests.isPromised(id);
          const gone = promised || raw.destroy(id);
          if (gone && this.alone(table) && (promised || table.knows(id))) this.askDestroy(table, id);
          return gone;
        }
        // An object of a scene is refused as ever.
        if (!entities.spawned.has(id)) return raw.destroy(id);
        if (this.alone(table)) this.askDestroy(table, id);
        return true;
      },
    });
    this.wrapped.set(raw, made);
    return made;
  }

  private askDestroy(table: Replica, id: string): void {
    this.ask(table, SERVER, { api: 'spawner', method: 'destroy', args: [id], make: () => false }, 0);
  }

  /** A player's machine asks for a copy, with the ids its script was given. */
  spawnAsked(value: unknown, from: number): void {
    const v = value as { p?: unknown; o?: unknown; i?: unknown; f?: unknown } | null;
    if (typeof v?.p !== 'string' || !Array.isArray(v.i) || !v.i.every((id) => typeof id === 'string' && serialOf(id) % MACHINES_MAX === from)) return;
    try {
      this.host.game.entities.spawnRequests.keep(v.p, v.o as Parameters<BehaviorSpawnControl['spawn']>[1], v.i as string[], typeof v.f === 'string' ? v.f : undefined);
    } catch {
      // What its script got wrong is reported there.
    }
  }

  // ---- What the gameplay parts tell ---------------------------------------------------------------

  /** An object sent a signal: the others hear it when it is told of here only. */
  signaled(signal: string, from: string): void {
    const table = this.host.table();
    if (table !== null && table.ownerOf(from) === table.machine) table.tell(EVENT.call, { c: 'signals.emit', a: [signal], w: 1 }, EVERYBODY);
  }

  /** Something decided here throws a character (m/s): the machine that moves it makes it go. */
  thrown(id: string, velocity: readonly [number, number, number]): void {
    const table = this.host.table();
    const owner = table?.ownerOf(id) ?? null;
    if (table !== null && owner !== null && owner !== table.machine) table.tell(EVENT.call, { c: 'character.impulse', a: [velocity.map((v) => Math.round(v * 100) / 100), id] }, owner);
  }

  /** Something happened to an object that is decided here. */
  noted(e: PrimitiveEventRecord): void {
    const table = this.host.table();
    if (table !== null && table.ownerOf(e.entity) === table.machine) table.tell(EVENT.note, e, EVERYBODY);
  }

  /**
   * A hitbox hit an object with health: whether that is another machine's to
   * count. A player's own hits are counted as their machine saw them, every
   * other one by whoever decides the one that was hit.
   */
  hitElsewhere(id: string, amount: number, source: string): boolean {
    const table = this.host.table();
    const hit = table?.ownerOf(id) ?? null;
    if (table === null || hit === null) return false;
    const by = table.ownerOf(source);
    const judge = by === null || by === SERVER ? hit : by;
    if (judge !== table.machine) return true;
    if (hit === table.machine) return false;
    table.tell(EVENT.call, { c: 'health.damage', a: [id, amount, source] }, hit);
    return true;
  }
}

/** An API object with some of its members replaced; the others stay as they are, read when they are asked for. */
function withMembers(raw: Api, members: Readonly<Record<string, unknown>>): Api {
  const out: PropertyDescriptorMap = {};
  for (let p: object | null = raw; p !== null && p !== Object.prototype; p = Object.getPrototypeOf(p) as object | null) {
    for (const k of Object.getOwnPropertyNames(p)) {
      if (k === 'constructor' || Object.hasOwn(out, k)) continue;
      const d = Object.getOwnPropertyDescriptor(p, k)!;
      if (Object.hasOwn(members, k)) out[k] = { value: members[k], enumerable: d.enumerable === true };
      else if (typeof d.value === 'function') out[k] = { value: (d.value as Fn).bind(raw), enumerable: d.enumerable === true };
      else out[k] = { get: () => raw[k], enumerable: d.enumerable === true };
    }
  }
  return Object.freeze(Object.defineProperties({}, out)) as Api;
}

/** A call as it travels: plain data. */
function pack(call: Call): Told {
  const undefinedAt = call.args.flatMap((x, i) => (x === undefined ? [i] : []));
  const args = call.args.map((x) => (ArrayBuffer.isView(x) ? Array.from(x as unknown as ArrayLike<number>) : x));
  return { c: `${call.api}.${call.method}`, a: args, ...(undefinedAt.length > 0 ? { u: undefinedAt } : {}), ...(call.owner !== undefined ? { o: call.owner } : {}) };
}

/** The change of a voxel world a call makes. */
const editOf = ({ args, make }: Call): WorldEdit => ({ world: String(args[0]), region: args[1] as WorldEdit['region'], make });

/** Remember something, and forget what is oldest when there is too much of it. */
function keep<T>(to: Map<string, T>, key: string, value: T): void {
  to.delete(key);
  to.set(key, value);
  if (to.size > NUMBERS_MAX) for (const oldest of to.keys()) {
    to.delete(oldest);
    break;
  }
}
