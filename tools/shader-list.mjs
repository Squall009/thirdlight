#!/usr/bin/env node
/**
 * Writes the list of an exported game's shaders (its GPU programs), so that the game can compile every one of them in
 * its start menu (`ctx.app.compileShaders()`), and puts it into the export (`shaders.bin`, docs/manual/guides/desktop-export.md).
 *
 *   node tools/shader-list.mjs EXPORT [--anew] [--keep FOLDER]... [--level NAME]... [--at-once N] [--browser FILE]
 *   node tools/shader-list.mjs EXPORT --play PLAY.mjs [--check] [...]
 *
 * It goes through all materials, models, prefabs and effects the export has, and lets the engine draw one of each kind in
 * a room of their own, in each way it draws such a thing, on a graphics card that draws nothing (shader-list/survey.mjs):
 * no level is played, and what the engine asks the card to compile there is the list.
 *
 * EXPORT: a folder an export made, or the `resources/app/game` of an unpacked desktop build. A list that is there from
 * the same engine is added to: it says what it has the shaders of, so only what is new since then is shown, and nothing
 * is where there is nothing new. `--anew`: starts it afresh, without what the game no longer
 * has. `--keep`: also into this folder (the project's own: its next exports ship the list; another export of the same
 * build). `--level`: this quality level alone.
 * `--browser`: this Chromium instead of Playwright's own (or THIRDLIGHT_BROWSER in the environment).
 *
 * `--play`: plays the game instead, and adds what it meets. It also writes down how sharp the game's textures were needed
 * on a large screen (`textures.json`, beside the list and in the `--keep` folders): the page reads those ahead. With `--check` it writes nothing, and fails when anything is
 * met that the list lacks: something a script makes that no file of the game has. PLAY.mjs says how to see what there is:
 *   export const levels = ['low', 'medium', 'high'];          the quality levels to play at
 *   export const runs = { solo: async (game) => { ... } };    each played once at each level, in a page of its own;
 *                                                             `{ play, query }` with more of the address for this one
 *   export const query = 'renderer=webgpu';                   more of the page's address (optional)
 *   export const commands = true;                             the game's debug console is there, for `command` (optional)
 * `game`: `page` (Playwright's), `press(text)` waits for a button of that text (or that a RegExp
 * fits) and clicks it, `says(pattern, seconds)` waits until the page shows it, `wait(seconds)`, `command(line)` gives the
 * debug console a line (what a script takes with `ctx.debug.command`), `note(text)` says how far it is and how many
 * shaders were met, `level`.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { availableParallelism } from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

import { chromium } from 'playwright-core';

import { survey } from './shader-list/survey.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The list's file (packages/shared/src/shader-list-file.ts) and the page script whose build it belongs to. */
const [FILE, LEVELS, SCRIPT] = ['shaders.bin', 'textures.json', 'js/main.js'];
/** The page's size: a room's shaders are the same on any, a game's textures are as sharp as a large one shows them. */
const [ROOM_VIEW, GAME_VIEW] = [{ width: 640, height: 360 }, { width: 3840, height: 2160 }];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
const USAGE = 'usage: shader-list.mjs EXPORT [--anew] [--play PLAY.mjs [--check]] [--keep FOLDER]... [--level NAME]... [--at-once N] [--browser FILE]';

export const EMPTY = Object.freeze({ v: 1, texts: {}, layouts: {}, programs: [] });

/** Two lists as one: each program once, at the levels of both. */
export function merged(a, b) {
  const programs = new Map(a.programs.map((p) => [p.key, p]));
  for (const p of b.programs) programs.set(p.key, { ...p, levels: [...new Set([...(programs.get(p.key)?.levels ?? []), ...p.levels])].sort() });
  const seen = { ...a.seen, ...b.seen };
  return { v: 1, ...(Object.keys(seen).length > 0 ? { seen } : {}), texts: { ...a.texts, ...b.texts }, layouts: { ...a.layouts, ...b.layouts }, programs: [...programs.values()].sort((x, y) => (x.key < y.key ? -1 : 1)) };
}

/** What `made` has that `list` lacks, as `level: name`. */
export function lacking(list, made) {
  const has = new Map(list.programs.map((p) => [p.key, p.levels]));
  return made.programs.flatMap((p) => p.levels.filter((l) => !has.get(p.key)?.includes(l)).map((l) => `${l}: ${p.name}`)).sort();
}

/** The list in a folder, when it is of this engine. */
export function readList(file, engine) {
  if (!existsSync(file)) return EMPTY;
  try {
    const { engine: of, ...list } = JSON.parse(gunzipSync(readFileSync(file)).toString());
    return of === engine ? list : EMPTY;
  } catch {
    // Damaged: it is made anew.
    return EMPTY;
  }
}

export const engineOf = (folder) => createHash('sha256').update(readFileSync(join(folder, SCRIPT))).digest('hex');

/** The export at an address of its own, with what a page needs for shared memory. */
function serve(root, commands, instead = new Map()) {
  const server = createServer((req, res) => {
    const asked = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
    if (instead.has(asked)) return void res.writeHead(200, { 'content-type': TYPES[extname(asked)] ?? 'application/octet-stream', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' }).end(instead.get(asked));
    const file = join(root, normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html');
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' });
    // A release has no debug console: it is let in here only, and the file whose engine the list is of stays as it is.
    if (commands && file === join(root, SCRIPT)) return void res.end(readFileSync(file, 'utf8').replaceAll(/\.debug_console\s*===\s*1/g, '.debug_console!==1'));
    createReadStream(file).pipe(res);
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() })));
}

const wait = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

/** The levels of `a` and `b` as one: of each texture the sharper. */
export const sharper = (a, b) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].sort().map((id) => [id, Math.min(a[id] ?? Infinity, b[id] ?? Infinity)]));

/** The texture levels in a folder (none where there is no such file). */
export function readLevels(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8')).levels ?? {};
  } catch {
    return {};
  }
}

/** What the page keeps of its textures' levels in the browser (game-host's shader-lists.ts). In the page. */
const keptLevels = () => new Promise((done) => {
  const open = indexedDB.open('thirdlight-shaders', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('lists');
  open.onerror = () => done({});
  open.onsuccess = () => {
    const lists = open.result.transaction('lists').objectStore('lists');
    const keys = lists.getAllKeys();
    keys.onsuccess = () => {
      const key = keys.result.find((k) => String(k).endsWith('|textures'));
      if (key === undefined) return done({});
      const had = lists.get(key);
      had.onsuccess = () => done(had.result ?? {});
    };
  };
});

/** Plays one run at one level; answers what the page had the card compile, and how sharp its textures were needed. */
async function record(browser, url, query, level, name, play, viewport) {
  const began = Date.now();
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  try {
    await page.addInitScript({ path: join(HERE, 'shader-list', 'no-gpu.js') });
    await page.goto(`${url}?${query}&quality=${level}`);
    await play({
      page, level, wait,
      note: async (what) => console.log(`  ${level}, ${name}, ${Math.round((Date.now() - began) / 1000)} s: ${what}, ${await page.evaluate(() => window.__thirdlightShaders?.().made.programs.length ?? 0)} shaders`),
      // The page is busy for seconds at a time while it loads: Playwright's own click waits for quiet frames there.
      press: async (text, seconds = 300) => {
        const press = ([t, source]) => { const b = [...document.querySelectorAll('button')].find((e) => (source === null ? e.innerText.trim() === t : new RegExp(source).test(e.innerText))); b?.click(); return b !== undefined; };
        for (const end = Date.now() + seconds * 1000; ; await wait(0.3)) {
          if (await page.evaluate(press, [String(text), text instanceof RegExp ? text.source : null])) return;
          if (Date.now() > end) throw new Error(`no button "${text}" in ${seconds} s`);
        }
      },
      command: async (line) => {
        await page.keyboard.press('Backquote');
        await wait(0.2);
        await page.keyboard.type(line);
        await page.keyboard.press('Enter');
        await page.keyboard.press('Backquote');
      },
      says: async (pattern, seconds = 300) => {
        for (const end = Date.now() + seconds * 1000; ; await wait(0.3)) {
          if (pattern.test(await page.evaluate(() => document.body.innerText))) return;
          if (Date.now() > end) throw new Error(`the page did not say ${pattern} in ${seconds} s`);
        }
      },
    });
    const list = await page.evaluate(() => window.__thirdlightShaders?.() ?? null);
    if (list === null) throw new Error('the page has no list of its shaders: it did not start, or its engine is older than this tool');
    return { made: list.made, sharp: await page.evaluate(keptLevels) };
  } catch (e) {
    throw new Error(`${name} at ${level}: ${e instanceof Error ? e.message : String(e)}${errors.length > 0 ? `\n  the page: ${errors.slice(-3).join('\n  ')}` : ''}`);
  } finally {
    await context.close();
  }
}

/** Seconds without another shader after which a room has shown all it has, and the most it is given. */
const [QUIET_SECONDS, MOST_SECONDS] = [10, 240];

/** Waits until a page has asked for all its shaders. */
async function settled({ page, note }) {
  let [seen, since] = [0, Date.now()];
  for (const end = since + MOST_SECONDS * 1000; Date.now() < end; await wait(0.5)) {
    const n = await page.evaluate(() => window.__thirdlightShaders?.()?.made.programs.length ?? 0);
    if (n !== seen) [seen, since] = [n, Date.now()];
    else if (seen > 0 && Date.now() - since > QUIET_SECONDS * 1000) return note('all shown');
    else if (seen === 0 && await page.evaluate(() => /could not start/.test(document.body.innerText))) throw new Error('the room did not start');
  }
  throw new Error(`still more shaders after ${MOST_SECONDS} s`);
}

/** What to play when nobody says: at each quality level the rooms with what `list` has not seen of the export yet. */
function surveyed(folder, list) {
  const at = (level) => {
    const { rooms, light, kinds, said, levels } = survey(folder, list.seen?.[level]);
    return { levels, said, seen: { light, kinds }, runs: rooms.map(({ name, query, files }) => ({ name, play: settled, query: `renderer=webgpu&dynamicResolution=off&${query}`, files })) };
  };
  return { levels: at().levels, at };
}

/** What a game's own file says to play, at each quality level. */
const played = ({ levels, runs, query = 'renderer=webgpu', commands = false }) => ({
  levels, commands,
  at: () => ({ runs: Object.entries(runs).map(([name, run]) => (typeof run === 'function' ? { name, play: run, query } : { name, play: run.play, query: `${query}&${run.query}`, files: run.files })) }),
});

async function main(args) {
  const [plays, keeps, only, check, atOnce, browsers, folders] = [[], [], [], args.includes('--check'), [], [], []];
  const anew = args.includes('--anew');
  const into = { '--play': plays, '--keep': keeps, '--level': only, '--at-once': atOnce, '--browser': browsers };
  for (let i = 0; i < args.length; i += 1) if (into[args[i]] !== undefined) into[args[i]].push(args[(i += 1)]);
    else if (args[i] !== '--check' && args[i] !== '--anew') folders.push(args[i]);
  if (folders.length !== 1 || plays.length > 1 || (check && plays.length === 0) || [...plays, ...keeps].includes(undefined)) throw new Error(USAGE);
  const folder = resolve(folders[0]);
  if (!existsSync(join(folder, SCRIPT))) throw new Error(`${folder} is no exported game: it has no ${SCRIPT}`);
  const engine = engineOf(folder);
  const had = anew ? EMPTY : readList(join(folder, FILE), engine);
  const { levels, at, commands = false } = plays.length === 0 ? surveyed(folder, had) : played(await import(pathToFileURL(resolve(plays[0])).href));
  let list = had;
  let sharp = readLevels(join(folder, LEVELS));
  const missed = new Set();
  const failed = [];
  // After each run, so that what one saw is kept when a later one is stopped.
  const write = () => {
    const bytes = gzipSync(JSON.stringify({ engine, ...list }), { level: 9 });
    for (const to of [folder, ...keeps.map((k) => resolve(k))].map((f) => join(f, FILE))) if (!existsSync(to) || !readFileSync(to).equals(bytes)) writeFileSync(to, bytes);
    if (plays.length > 0) for (const to of [folder, ...keeps.map((k) => resolve(k))]) writeFileSync(join(to, LEVELS), `${JSON.stringify({ v: 1, levels: sharp }, null, 1)}\n`);
    return bytes.length;
  };
  const toDo = new Map();
  const waiting = levels.filter((l) => only.length === 0 || only.includes(l)).flatMap((level) => {
    const { runs, seen, said } = at(level);
    if (said !== undefined) console.log(`${level}: ${said}`);
    if (seen !== undefined && runs.length > 0) toDo.set(level, { seen, left: runs.length });
    return runs.map((run) => ({ level, ...run }));
  });
  if (waiting.length === 0) {
    console.log(`the list has all of them (${had.programs.length})`);
    if (keeps.length > 0) write();
    return;
  }
  const executablePath = browsers[0] ?? process.env.THIRDLIGHT_BROWSER;
  // A page a few cores: the game's simulation, its workers and its own thread.
  const lanes = Number(atOnce[0]) || Math.max(1, Math.floor(availableParallelism() / 4));
  const lane = async () => {
    for (let run = waiting.shift(); run !== undefined; run = waiting.shift()) {
      // Each its own browser: pages of one share the thread its timers and pictures run on.
      let [browser, site] = [undefined, undefined];
      try {
        site = await serve(folder, commands, run.files);
        browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
        const { made, sharp: needed } = await record(browser, site.url, run.query, run.level, run.name, run.play, plays.length > 0 ? GAME_VIEW : ROOM_VIEW);
        sharp = sharper(sharp, needed);
        for (const m of lacking(had, made)) missed.add(m);
        const more = lacking(list, made);
        list = merged(list, made);
        // Said only once all of a level's rooms were seen: one that failed is shown again the next time.
        const level = toDo.get(run.level);
        if (level !== undefined && --level.left === 0) list = { ...list, seen: { ...list.seen, [run.level]: level.seen } };
        if (!check) write();
        console.log(`${run.level}, ${run.name}: ${made.programs.length} shaders, ${more.length} of them new here${more.length > 0 && more.length <= 30 ? `\n  ${more.join('\n  ')}` : ''}`);
      } catch (e) {
        // What Playwright adds below its first line is a picture of what it said.
        failed.push(e.message);
        console.error(e.message.split('\n')[0]);
      } finally {
        await browser?.close();
        site?.close();
      }
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));
  if (check) {
    console.log(missed.size === 0 ? `the list has all of them (${had.programs.length})` : `the list lacks ${missed.size}:\n  ${[...missed].join('\n  ')}`);
    if (missed.size > 0) process.exitCode = 1;
  } else if (list.programs.length === 0) {
    console.error('no shader was recorded: the lists that are there stay as they were');
    process.exitCode = 1;
  } else {
    console.log(`${list.programs.length} shaders written (${(write() / 1e6).toFixed(1)} MB): ${levels.map((l) => `${l} ${list.programs.filter((p) => p.levels.includes(l)).length}`).join(', ')}`);
  }
  // What was recorded is kept, but a run that did not get to its end saw less than there is.
  if (failed.length > 0) process.exitCode = 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
