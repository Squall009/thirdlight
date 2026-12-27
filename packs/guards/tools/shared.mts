/**
 * The pictures and sounds the pack has of those the shooter starter's scripts
 * make, and what each is called here. Both are made there in one go, as each
 * noise is told by its place among the others; the starter keeps the rest.
 */

/** A picture by its name there: its file and its asset here. */
export const PICTURES: Readonly<Record<string, readonly [file: string, assetId: string, name: string]>> = {
  paintwork: ['paintwork', 'guard-paintwork', 'Paintwork'],
  'bullet-hole': ['hole', 'guard-hole-picture', 'Bullet hole'],
  dust: ['dust', 'guard-dust-picture', 'Dust'],
  glow: ['glow', 'guard-glow', 'Glow'],
};

/** A sound by its name there: its file here, and its asset with `guard-` before that. */
export const SOUNDS: Readonly<Record<string, string>> = {
  'rifle-shot': 'shot', dry: 'dry', 'magazine-out': 'magazine-out', 'magazine-in': 'magazine-in', swoosh: 'swing', 'strike-blunt': 'strike',
  'hit-stone-1': 'chip-1', 'hit-stone-2': 'chip-2', 'step-1': 'step-1', 'step-2': 'step-2', 'step-3': 'step-3', 'step-4': 'step-4', hurt: 'hurt',
  'guard-up': 'up', 'guard-alarm': 'alarm', 'guard-word-1': 'word-1', 'guard-word-2': 'word-2', 'guard-word-3': 'word-3', 'guard-hit': 'hit', 'guard-down': 'down',
};
