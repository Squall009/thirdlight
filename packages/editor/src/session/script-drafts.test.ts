/** A code tab's edits: what they started from, a version published elsewhere meanwhile, and how they are kept. */
import { describe, expect, it } from 'vitest';

import { draftsOf } from './declaration-draft';
import {
  LIBRARY_FORM,
  SCRIPT_FORM,
  libraryDraftOf,
  libraryEdited,
  libraryOnto,
  libraryReplaces,
  librarySaved,
  propertiesEdit,
  propertiesOf,
  scriptDraftOf,
  scriptEdited,
  scriptOnto,
  scriptPublished,
  scriptReplaces,
  type ScriptDraft,
} from './script-drafts';
import { ENTRY_PATH, setFileText, type ScriptContainer, type ScriptFile } from './script-sources';

const file = (path: string, text: string): ScriptFile => ({ path, text });
const container = (files: ScriptFile[], ownedTransforms: string[] = []): ScriptContainer => ({ graphVersion: 1, entryPath: ENTRY_PATH, requiredModules: ['@thirdlight/runtime'], ownedTransforms, files });
const TWO = container([file(ENTRY_PATH, 'entry 1'), file('src/util.ts', 'util 1')]);
const typed = (d: ScriptDraft, path: string, text: string): ScriptDraft => ({ ...d, container: setFileText(d.container, path, text) });
const textIn = (files: readonly ScriptFile[], path: string): string | undefined => files.find((f) => f.path === path)?.text;
const published = { behaviorId: 'mover', displayName: 'Mover', declaration: { properties: [{ key: 'speed', label: 'Speed', type: 'number' as const, default: 1 }] } };
/** The properties form as it opens. */
const FORM = { displayName: 'Mover', drafts: draftsOf(published.declaration) };

describe('a script edited here and published elsewhere meanwhile', () => {
  const mine = typed(scriptDraftOf(TWO, 'one'), ENTRY_PATH, 'entry mine');

  it('keeps the edited file and takes the other one’s new text, with nothing replaced', () => {
    const d = scriptOnto(mine, container([file(ENTRY_PATH, 'entry 1'), file('src/util.ts', 'util 2')]), 'two');
    expect(textIn(d.container.files, ENTRY_PATH)).toBe('entry mine');
    expect(textIn(d.container.files, 'src/util.ts')).toBe('util 2');
    expect(d.baseDigest).toBe('two');
    expect(scriptReplaces(d)).toEqual([]);
  });

  it('names a file both changed, until the edit is taken back', () => {
    const d = scriptOnto(mine, container([file(ENTRY_PATH, 'entry theirs'), file('src/util.ts', 'util 1')]), 'two');
    expect(textIn(d.container.files, ENTRY_PATH)).toBe('entry mine');
    expect(scriptReplaces(d)).toEqual([ENTRY_PATH]);
    // A later publish that leaves that file alone does not make it safe to replace.
    const later = scriptOnto(d, container([file(ENTRY_PATH, 'entry theirs'), file('src/util.ts', 'util 3')]), 'three');
    expect(scriptReplaces(later)).toEqual([ENTRY_PATH]);
    expect(scriptReplaces(typed(later, ENTRY_PATH, 'entry theirs'))).toEqual([]);
  });

  it('is no longer edited when the same change was published', () => {
    const d = scriptOnto(mine, container([file(ENTRY_PATH, 'entry mine'), file('src/util.ts', 'util 1')]), 'two');
    expect(scriptEdited(d)).toBe(false);
    expect(scriptReplaces(d)).toEqual([]);
  });

  it('keeps files added and removed here, and the objects it moves', () => {
    const d = { ...mine, container: container([file(ENTRY_PATH, 'entry 1'), file('src/new.ts', 'new')], ['@self']) };
    const onto = scriptOnto(d, container([file(ENTRY_PATH, 'entry 2'), file('src/util.ts', 'util 1'), file('src/third.ts', 'third')]), 'two');
    expect(onto.container.files.map((f) => f.path)).toEqual([ENTRY_PATH, 'src/new.ts', 'src/third.ts']);
    expect(textIn(onto.container.files, ENTRY_PATH)).toBe('entry 2');
    expect(onto.container.ownedTransforms).toEqual(['@self']);
  });

  it('shows the entry when the open file is gone', () => {
    const d = scriptOnto({ ...mine, openPath: 'src/util.ts' }, container([file(ENTRY_PATH, 'entry 1')]), 'two');
    expect(d.openPath).toBe(ENTRY_PATH);
  });
});

describe('publishing a script', () => {
  it('leaves what was typed while it was on its way', () => {
    const sent = typed(scriptDraftOf(TWO, 'one'), ENTRY_PATH, 'entry 2');
    expect(scriptEdited(scriptPublished(sent, sent, 'two'))).toBe(false);
    const typedOn = scriptPublished(typed(sent, ENTRY_PATH, 'entry 3'), sent, 'two');
    expect(scriptEdited(typedOn)).toBe(true);
    expect(typedOn.baseDigest).toBe('two');
    expect(scriptReplaces(typedOn)).toEqual([]);
  });

  it('takes the properties form’s edits with it, and keeps newer ones', () => {
    const sent: ScriptDraft = { ...scriptDraftOf(TWO, 'one'), properties: { ...FORM, displayName: 'Runner' } };
    expect(scriptEdited(sent)).toBe(true);
    expect(scriptPublished(sent, sent, 'two').properties).toBeUndefined();
    expect(scriptPublished({ ...sent, properties: { ...FORM, displayName: 'Walker' } }, sent, 'two').properties?.displayName).toBe('Walker');
  });
});

describe('the properties form beside the code', () => {
  const draft = scriptDraftOf(TWO, 'one');

  it('is an edit only while it differs from what is published', () => {
    expect(propertiesEdit(FORM, published)).toBeUndefined();
    const renamed = { ...FORM, displayName: 'Runner' };
    expect(propertiesEdit(renamed, published)).toBe(renamed);
    const faster = { ...FORM, drafts: [{ ...FORM.drafts[0]!, default: '2' }] };
    expect(propertiesEdit(faster, published)).toBe(faster);
  });

  it('is published with the code; without edits the script keeps its name and properties', () => {
    expect(propertiesOf(draft, published)).toEqual({ ok: true, displayName: 'Mover', declaration: published.declaration });
    const faster = { displayName: ' Runner ', drafts: [{ ...FORM.drafts[0]!, default: '2' }] };
    expect(propertiesOf({ ...draft, properties: faster }, published)).toEqual({ ok: true, displayName: 'Runner', declaration: { properties: [{ key: 'speed', label: 'Speed', type: 'number', default: 2 }] } });
    expect(propertiesOf({ ...draft, properties: { ...FORM, displayName: ' ' } }, published)).toMatchObject({ displayName: 'mover' });
  });

  it('says what is wrong with a property instead of publishing it', () => {
    const wrong = { ...FORM, drafts: [{ ...FORM.drafts[0]!, key: 'not a key' }] };
    expect(propertiesOf({ ...draft, properties: wrong }, published)).toMatchObject({ ok: false, message: expect.stringContaining('property 1: ') });
  });
});

describe('a library edited here and saved elsewhere meanwhile', () => {
  const stored = [file(ENTRY_PATH, 'entry 1'), file('src/table.json', '{}')];
  const mine = { ...libraryDraftOf(stored), files: [file(ENTRY_PATH, 'entry mine'), file('src/table.json', '{}')] };

  it('takes the other files as they are stored and names what both changed', () => {
    const other = libraryOnto(mine, [file(ENTRY_PATH, 'entry 1'), file('src/table.json', '{"a":1}')]);
    expect(textIn(other.files, 'src/table.json')).toBe('{"a":1}');
    expect(textIn(other.files, ENTRY_PATH)).toBe('entry mine');
    expect(libraryReplaces(other)).toEqual([]);
    const both = libraryOnto(mine, [file(ENTRY_PATH, 'entry theirs'), file('src/table.json', '{}')]);
    expect(textIn(both.files, ENTRY_PATH)).toBe('entry mine');
    expect(libraryReplaces(both)).toEqual([ENTRY_PATH]);
    expect(libraryEdited(librarySaved(both, both))).toBe(false);
  });
});

describe('kept edits', () => {
  const script = { ...typed(scriptDraftOf(TWO, 'one'), ENTRY_PATH, 'entry mine'), openPath: 'src/util.ts', replaces: [ENTRY_PATH] };
  const library = { ...libraryDraftOf([file(ENTRY_PATH, 'entry 1')]), files: [file(ENTRY_PATH, 'entry mine')] };
  const kept = (d: unknown): unknown => JSON.parse(JSON.stringify(d));

  it('come back as they were', () => {
    expect(SCRIPT_FORM.read(kept(script))).toEqual(script);
    expect(SCRIPT_FORM.read(kept({ ...script, baseDigest: null, properties: FORM }))).toEqual({ ...script, baseDigest: null, properties: FORM });
    expect(LIBRARY_FORM.read(kept(library))).toEqual(library);
  });

  it('that are not a draft are none, and a damaged form costs only the form', () => {
    for (const raw of [null, 1, {}, { ...script, container: { files: [] } }, { ...script, baseDigest: 4 }, { ...script, openPath: undefined }]) expect(SCRIPT_FORM.read(kept(raw))).toBeNull();
    for (const raw of [null, {}, { ...library, files: [{ path: 1, text: '' }] }, { ...library, replaces: 'all' }]) expect(LIBRARY_FORM.read(kept(raw))).toBeNull();
    expect(SCRIPT_FORM.read(kept({ ...script, properties: { displayName: 'Mover', drafts: 'none' } }))).toEqual(script);
  });
});
