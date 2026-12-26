import { describe, expect, it } from 'vitest';

import { desktopOnlineQuery, readDesktopOnlineQuery, type DesktopOnlineAsk } from './desktop-online';

describe('what a desktop page asks about playing with others', () => {
  it('reads what was written, whatever is in it', () => {
    const asks: DesktopOnlineAsk[] = [{}, { stop: true }, { look: 'sha256:ab/c+d' }, { look: '' }, { host: {} }, { host: { name: 'Ann & Bob = "us"', password: '100%?#+ ä', options: { rounds: 3 } } }];
    for (const ask of asks) expect(readDesktopOnlineQuery(`?${desktopOnlineQuery(ask)}`)).toEqual(ask);
  });

  it('takes no settings that are not an object', () => {
    for (const bad of ['host=', 'host=%7B', 'host=null', 'host=[]', 'host=3']) expect(readDesktopOnlineQuery(bad), bad).toBeNull();
  });
});
