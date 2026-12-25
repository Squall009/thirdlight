import { describe, expect, it } from 'vitest';

import { copyNames } from './index';

describe('copyNames', () => {
  it('names a copy after its original, then counts on', () => {
    expect(copyNames(['Crate'], ['Crate'], 128)).toEqual(['Crate copy']);
    expect(copyNames(['Crate'], ['Crate', 'Crate copy'], 128)).toEqual(['Crate copy 2']);
    expect(copyNames(['Crate'], ['Crate', 'Crate copy', 'Crate copy 2'], 128)).toEqual(['Crate copy 3']);
  });

  it('counts on from the first name when a copy is copied', () => {
    expect(copyNames(['Crate copy'], ['Crate', 'Crate copy'], 128)).toEqual(['Crate copy 2']);
    expect(copyNames(['Crate copy 7'], ['Crate copy 7'], 128)).toEqual(['Crate copy']);
  });

  it('keeps a name nothing has', () => {
    expect(copyNames(['Crate', 'Lamp'], ['Crate'], 128)).toEqual(['Crate copy', 'Lamp']);
  });

  it('gives things that share a name one new name, and different ones never the same', () => {
    expect(copyNames(['Tree', 'Tree', 'Tree copy'], ['Tree', 'Tree copy'], 128)).toEqual(['Tree copy 2', 'Tree copy 2', 'Tree copy 3']);
  });

  it('cuts a long name to fit, never through a character', () => {
    expect(copyNames(['abcdefghij'], ['abcdefghij'], 10)).toEqual(['abcde copy']);
    expect(copyNames(['abcd😀fghij'], ['abcd😀fghij'], 10)).toEqual(['abcd copy']);
    expect(copyNames([' copy'], [' copy'], 128)).toEqual([' copy copy']);
  });
});
