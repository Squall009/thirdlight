/**
 * The shooter starter template: a training course played in the first
 * person, with a rifle, a pistol and a knife.
 *
 * What a new project gets comes from two places:
 * - `thirdlight/` and `assets/` (the project as a new one starts, in the current storage and schema versions; change it
 *   by opening a project made from the template and copying its files back): the first camera, the lights and the
 *   character (the 2D starter's file, `assets/Character.glb` links to it);
 * - `setup/pack.json` (a pack of asset files, scripts and ordinary commands, run once the project exists): everything
 *   else. `build-assets.mts` makes the files, `setup/scripts/` and `setup/libraries/` are the game's rules.
 *
 * This script writes the setup. Re-running it gives the same bytes.
 *
 * Run (from the repository root), after `build-assets.mts`:
 *   npx esbuild templates/starter-shooter/tools/build-template.mts --bundle --platform=node --format=esm \
 *     --external:ktx2-encoder --outfile=node_modules/.cache/tl-starter-shooter-setup.mjs \
 *     && node node_modules/.cache/tl-starter-shooter-setup.mjs
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { type Command } from './commands.mts';
import { depot } from './depot.mts';
import { EFFECTS } from './effects.mts';
import { guardPieces } from './guard.mts';
import { kit } from './kit.mts';
import { level } from './level.mts';
import { animators, loadout } from './loadout.mts';
import { HOLE, LOOK, MATERIALS, WEARS } from './look.mts';
import { CONTROLS, player } from './player.mts';
import { SCREEN } from './screen.mts';
import { sounds } from './sounds.mts';
import { things } from './things.mts';

// Bundled elsewhere, so the folders come from the working directory (the repo root).
const ROOT = resolve('templates', 'starter-shooter');
const TEMPLATE = 'starter-shooter';

type Kind = 'texture' | 'model' | 'audio';
interface PackAsset { assetId: string; kind: Kind; displayName: string; file: string; sha256: string; bytes: number; materials?: Record<string, string> }

/** What the files are called in the editor; a picture's id says it is one where a material has its name. */
const NAMES: Readonly<Record<string, string>> = {
  'concrete-picture': 'Concrete', 'concrete-normal': 'Concrete (normal map)', 'gravel-picture': 'Gravel', 'gravel-normal': 'Gravel (normal map)', 'wood-picture': 'Wood', 'wood-normal': 'Wood (normal map)',
  'canvas-picture': 'Canvas', 'canvas-normal': 'Canvas (normal map)', 'bullet-hole-picture': 'Bullet hole', 'bullet-hole-normal': 'Bullet hole (normal map)', paintwork: 'Paintwork', 'muzzle-flash-picture': 'Muzzle flash', dust: 'Dust', glow: 'Glow', 'hurt-edges': 'Red edges',
  rifle: 'Rifle', pistol: 'Pistol', knife: 'Knife', 'rifle-carried': 'Rifle (carried)', 'pistol-carried': 'Pistol (carried)', 'knife-carried': 'Knife (carried)', figure: 'Movements with a weapon', ground: 'Ground',
};
const PICTURES = ['concrete', 'gravel', 'wood', 'canvas', 'bullet-hole', 'muzzle-flash'];

/** The material slots a model file has. */
function slotsOf(glb: Uint8Array): string[] {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true)))) as { materials?: { name: string }[] };
  return (json.materials ?? []).map((m) => m.name);
}

function assets(names: Readonly<Record<string, string>>): PackAsset[] {
  const folder = join(ROOT, 'setup', 'assets');
  return readdirSync(folder).sort().map((file) => {
    const bytes = readFileSync(join(folder, file));
    const base = file.slice(0, file.lastIndexOf('.'));
    const kind: Kind = file.endsWith('.ktx2') || file.endsWith('.png') ? 'texture' : file.endsWith('.glb') ? 'model' : 'audio';
    const assetId = kind === 'texture' && PICTURES.includes(base) ? `${base}-picture` : base;
    const displayName = names[assetId];
    if (displayName === undefined) throw new Error(`${file} has no name`);
    const worn = kind === 'model' ? Object.fromEntries(slotsOf(bytes).filter((s) => WEARS[s] !== undefined).map((s) => [s, WEARS[s]!])) : {};
    return { assetId, kind, displayName, file, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.byteLength, ...(Object.keys(worn).length > 0 ? { materials: worn } : {}) };
  });
}

const sources = (kind: 'scripts' | 'libraries'): { id: string; files: string[] }[] => {
  const folder = join(ROOT, 'setup', kind);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).sort().map((id) => ({ id, files: readdirSync(join(folder, id, 'src')).sort().map((f) => `src/${f}`) }));
};
/** The scripts that move their own object. */
const MOVE_THEMSELVES = ['target', 'sentry', 'dummy'];
/** What objects are told apart by: what they are made of (sparks, dust, sounds), and who the player and the guards are. */
const TAGS = ['player', 'guard', 'wood', 'metal', 'soft'];
/** The shots, what they hit, steps and the guns' own sounds, all at once. */
const VOICES = 32;
const title = (id: string): string => `${id[0]!.toUpperCase()}${id.slice(1).replaceAll('-', ' ')}`;

async function main(): Promise<void> {
  const pieces = { ...(await kit()), ...(await guardPieces()) };
  const listed = assets({ ...NAMES, ...Object.fromEntries([...Object.entries(pieces), ...Object.entries(sounds())].map(([id, p]) => [id, p.name])) });
  const commands: Command[] = [
    CONTROLS, { op: 'setSettings', args: { settings: { audio_voices: VOICES } } }, { op: 'setTags', args: { tags: TAGS.map((name) => ({ name })) } },
    ...MATERIALS, HOLE, ...LOOK, ...EFFECTS, ...SCREEN, ...animators(ROOT), ...level(pieces), ...player(), ...loadout(ROOT), ...things(pieces), ...depot(ROOT, pieces),
  ];
  const pack = {
    format: 1,
    packId: TEMPLATE,
    name: 'Shooter starter setup',
    description: 'What the shooter starter makes by commands once a project exists: the surfaces, the course with its targets and guards, the weapons with their movements, the effects and sounds, the controls, the screen and the scripts with the rules.',
    folder: 'assets/shooter',
    assets: listed,
    libraries: sources('libraries').map(({ id, files }) => ({ libraryId: id, name: title(id), files })),
    scripts: sources('scripts').map(({ id, files }) => ({ behaviorId: id, displayName: title(id), files, ...(MOVE_THEMSELVES.includes(id) ? { ownedTransforms: ['@self'] } : {}) })),
    commands,
  };
  writeFileSync(join(ROOT, 'setup', 'pack.json'), `${JSON.stringify(pack, null, 1)}\n`);
  console.log(`setup: ${listed.length} files (${listed.reduce((n, a) => n + a.bytes, 0)} B), ${pack.scripts.length} scripts, ${commands.length} commands`);
}

await main();
