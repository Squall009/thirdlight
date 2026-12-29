/**
 * What a world's open regions, walk graph and stamp channel read of its
 * stream, kept current from its events: one wiring for a running game's
 * world and the editor's Scene view, each adding what only it keeps (a
 * game's collision ring and change feed, the view's slice scheduling).
 */
import type { OpenRegionStitch } from './open-region-stitch';
import type { PropLightChannel } from './prop-channel';
import { DERIVED_PART } from './record';
import type { StreamEvent } from './voxel-streamer';
import type { WalkGraph } from './walk-graph';

/**
 * A stream event passed to the stamp channel, the open regions and the walk
 * graph (each may be absent). True when it touched them: a chunk loaded or
 * left, what one walks in or is enclosed by there changed (not how it is
 * drawn alone), or an edit swapped in.
 */
export function followStream(e: StreamEvent, channel: PropLightChannel | null, regions: OpenRegionStitch | null, walk: WalkGraph | null): boolean {
  if (e.type === 'loaded') channel?.loaded(e.cx, e.cy, e.cz);
  else if (e.type === 'unloaded') {
    regions?.touch(e.cx, e.cy, e.cz);
    walk?.touch(e.cx, e.cy, e.cz);
    channel?.unloaded(e.cx, e.cy, e.cz);
  } else if (e.type === 'chunk') {
    if ((e.changed & DERIVED_PART.nav) === 0) return false;
    regions?.touch(e.cx, e.cy, e.cz);
    walk?.touch(e.cx, e.cy, e.cz);
  } else if (e.type === 'swap') walk?.editSwapped(e.report.groups);
  else return false;
  return true;
}

/** A structure grid's stamp landed or left: the world's chunks under it are stitched and walked again (`walk` read then). */
export function followStamps(channel: PropLightChannel, regions: OpenRegionStitch, walk: () => WalkGraph | null): void {
  channel.listen((cx, cy, cz, classes) => {
    if (!classes) return;
    regions.touch(cx, cy, cz);
    walk()?.touchStamp(cx, cy, cz);
  });
}
