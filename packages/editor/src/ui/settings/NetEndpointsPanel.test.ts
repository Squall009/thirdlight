/**
 * The network endpoints panel's edits, as the whole list the one
 * `setNetEndpoints` command sends: "Player chooses" sets or clears
 * `address: 'player'` and keeps the addresses (then the default); an empty
 * default of a player-chosen endpoint is removed, a fixed endpoint's address
 * is kept as typed (the backend says why an empty one is refused).
 */
import { describe, expect, it } from 'vitest';

import type { ModelErrorV2, NetEndpoint } from '@thirdlight/project-model';
import { validateNetEndpoints } from '@thirdlight/project-model/net-endpoints';

import { editedEndpoints, withPlayerChooses } from './NetEndpointsPanel';

const valid = (list: NetEndpoint[]): boolean => {
  const errors: ModelErrorV2[] = [];
  validateNetEndpoints(list, '', errors);
  return errors.length === 0;
};

describe('network endpoint edits', () => {
  const LIST: NetEndpoint[] = [{ id: 'chat', url: 'wss://chat.example/s' }, { id: 'realm', url: 'wss://realm.example/s', playUrl: 'ws://localhost:9001/' }];

  it('"Player chooses" sets and clears the address field on its row only, keeping the addresses', () => {
    const on = withPlayerChooses(LIST, 1, true);
    expect(on).toEqual([LIST[0], { ...LIST[1], address: 'player' }]);
    expect(valid(on)).toBe(true);
    const off = withPlayerChooses(on, 1, false);
    expect(off).toEqual(LIST);
    expect('address' in off[1]!).toBe(false);
  });

  it('a player-chosen endpoint\'s emptied default is removed (still valid); a fixed one\'s emptied address is refused by the model', () => {
    const on = withPlayerChooses(LIST, 1, true);
    const noDefault = editedEndpoints(editedEndpoints(on, 1, 'url', '  '), 1, 'playUrl', '');
    expect(noDefault[1]).toEqual({ id: 'realm', address: 'player' });
    expect(valid(noDefault)).toBe(true);
    const fixed = editedEndpoints(LIST, 0, 'url', '');
    expect(fixed[0]).toEqual({ id: 'chat', url: '' });
    expect(valid(fixed)).toBe(false);
  });
});
