/** What the project picker says of a project that does not open. */
import { describe, expect, it } from 'vitest';

import { refusal } from './project-refusal';

describe('a project that does not open, in the project picker', () => {
  const backups = { last: '2026-12-25T14:00:00.000Z' };

  it('one a newer version saved is not called damaged: nothing is to be put right in its files', () => {
    const p = { code: 'scene_invalid', problem: 'component is not in the registry', unknown: '"climbable"' };
    expect(refusal(p).label).toBe('needs a newer version');
    expect(refusal(p).why).toBe('It holds something this version of Thirdlight does not know: "climbable". A newer version probably saved it last. Nothing in the project was changed. Open it with that version.');
    expect(refusal({ ...p, backups }).why).toMatch(/Open it with that version, or go on here with a copy from its backups, one made before that\.$/);
    // A format is told by another code; the words are the same.
    expect(refusal({ code: 'storage_version_unsupported', problem: 'x', unknown: 'storage format 6', note: 'n' }).label).toBe('needs a newer version');
  });

  it('a damaged file is named, with what to do about it', () => {
    const p = { code: 'envelope_invalid', problem: 'content.json: not strict JSON at line 3.', note: 'n' };
    expect(refusal(p)).toEqual({ label: 'damaged file', why: 'content.json: not strict JSON at line 3. Nothing in the project was changed. Put back a good copy of this file, or correct it, then reload this page.' });
    expect(refusal({ ...p, backups }).why).toMatch(/reload this page; or go on with a copy of the project from its backups\.$/);
  });

  it('anything else says its code, and what the server noted', () => {
    expect(refusal({ code: 'migration_resume_required', note: 'delete the directory' })).toEqual({ label: 'not loadable (migration_resume_required)', why: 'delete the directory' });
    expect(refusal({ code: 'folder_unavailable', note: 'the folder is not there' })).toEqual({ label: 'folder unavailable', why: 'the folder is not there' });
    expect(refusal({})).toEqual({ label: 'not loadable (unknown)', why: null });
  });
});
