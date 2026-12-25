import { describe, expect, it } from 'vitest';

import { EnvironmentLook, type EnvironmentLookDeps } from './environment-look';

describe('EnvironmentLook', () => {
  it('names the looks the game may go to: the project\'s, the presets, and those of the scenes that are there', () => {
    const fog = (color: string) => ({ fog: { mode: 'exp2' as const, color, density: 0.01 } });
    const looks: Record<string, ReturnType<typeof fog>> = { yard: fog('#111111'), cave: fog('#222222') };
    const deps = { sceneLooks: { start: null, look: (id: string) => looks[id] ?? null }, readBlend: () => null, renderer: () => null, lights: () => null, lightmaps: () => null, materials: null, defaultWind: null } as unknown as EnvironmentLookDeps;
    const look = new EnvironmentLook(deps, { ...fog('#444444'), presets: [{ presetId: 'night', name: 'Night', ...fog('#333333') }] }, []);
    const colours = (scenes: string[]) => [...look.toCome(scenes)].map((l) => l.fog?.color);
    expect(colours(['yard', 'hall'])).toEqual(['#444444', '#333333', '#111111', undefined]);
    expect(colours(['cave'])).toEqual(['#444444', '#333333', '#222222']);
    look.setValue(null);
    expect(colours(['cave'])).toEqual(['#222222']);
  });
});
