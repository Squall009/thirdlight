import { describe, expect, it } from 'vitest';

import { validateModelComponent } from './components';
import type { ModelErrorV2 } from './errors';

const problems = (springs: unknown): string[] => {
  const errors: ModelErrorV2[] = [];
  validateModelComponent({ asset: { assetId: 'hero' }, springs }, '/model', errors);
  return errors.map((e) => e.path);
};

describe('model.springs', () => {
  it('takes amounts from off to full, and more wind than blows', () => {
    expect(problems(undefined)).toEqual([]);
    expect(problems({ hair: 0, cloth: 1, body: 0.4, wind: 2 })).toEqual([]);
  });
  it('refuses what is out of range or unknown', () => {
    expect(problems({ hair: 1.2 })).toEqual(['/model/springs/hair']);
    expect(problems({ wind: -1, sail: 1 })).toEqual(['/model/springs/wind', '/model/springs/sail']);
    expect(problems(true)).toEqual(['/model/springs']);
  });
});
