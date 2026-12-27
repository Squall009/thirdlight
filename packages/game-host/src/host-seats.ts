/**
 * Where each player at this machine has their part of the page: what of the game's UI is theirs alone lies there.
 *
 * Where each of them has a picture of their own it is that picture's part, from the moment the picture is seen (it keeps
 * its place while one shot shows for everybody). Where one picture is everybody's (a shared view, or a renderer that
 * draws only one) the parts are those the project's screen settings give that many players, without a line between them.
 *
 * What is seen of a player's picture may be more than their part, or lie elsewhere: everybody's one picture, or the half
 * that the turning line of a screen that joins gives them.
 */
import { DEFAULT_VIEW_ID, screenPartPx, screenPartsOf, type ResolvedPlayerScreen } from '@thirdlight/project-model';
import type { GameView, PlayerView, Runtime } from '@thirdlight/runtime';

import { roomOfBox, type AnchorRoom } from './anchor-room';
import { r4 } from './audio-space';
import type { GameHostObservation, HostRenderAdapter, PicturePart } from './host-types';
import type { UiSeat } from './player-ui-layers';
import type { UiHitTarget } from './ui-hit';

interface PageSize {
  readonly width: number;
  readonly height: number;
}

function seatsOf(views: readonly GameView[], here: readonly number[], pictures: readonly PicturePart[] | null, screen: ResolvedPlayerScreen, page: PageSize): readonly UiSeat[] {
  if (here.length === 0) return [{ slot: null, view: DEFAULT_VIEW_ID, part: { left: 0, top: 0, ...page } }];
  if (pictures === null) {
    const seen = here.length > 1 ? { seen: roomOfBox(0, 0, page.width, page.height) } : {};
    return screenPartsOf(screen, here.length).map((p, i) => ({ slot: here[i]!, view: DEFAULT_VIEW_ID, part: screenPartPx(p, page.width, page.height, 0), ...seen }));
  }
  const first = pictures[0] === undefined ? null : seenOf(pictures[0]);
  return pictures.flatMap((p, i) => {
    const slot = views.find((v) => v.id === p.view)?.slot ?? null;
    const seen = i === 0 || p.shown === null ? first : seenOf(p);
    return slot === null ? [] : [{ slot, view: p.view, part: p.part, ...(seen !== null ? { seen } : {}) }];
  });
}

/** What is seen of a picture (null: its player's part, or nothing). */
function seenOf({ part, shown, cut }: PicturePart): AnchorRoom | null {
  if (cut !== undefined) return { middle: [cut.window.left + cut.window.width / 2, cut.window.top + cut.window.height / 2], outline: cut.outline };
  if (shown === null || JSON.stringify(shown) === JSON.stringify(part)) return null;
  return roomOfBox(shown.left, shown.top, shown.width, shown.height);
}

/**
 * Where on the page the pointer is measured: in the first player's picture, whose the mouse is ([x, y, w, h] in
 * fractions of the page; null: that is the whole page). The UI's places are fractions of the page.
 */
export type PointerArea = readonly [number, number, number, number] | null;

export function pointerAreaOf(pictures: readonly PicturePart[] | null, page: PageSize): PointerArea {
  const first = pictures !== null && pictures.length > 1 ? pictures[0]! : null;
  const p = first?.cut?.window ?? first?.shown ?? null;
  if (p === null || (p.left === 0 && p.top === 0 && p.width === page.width && p.height === page.height)) return null;
  return [p.left / page.width, p.top / page.height, p.width / page.width, p.height / page.height];
}

/** UI targets as the pointer is measured. */
export function asPointed(targets: readonly UiHitTarget[], area: PointerArea): readonly UiHitTarget[] {
  if (area === null) return targets;
  const [ax, ay, aw, ah] = area;
  return targets.map(({ key, rect: [x, y, w, h] }) => ({ key, rect: [(x - ax) / aw, (y - ay) / ah, w / aw, h / ah] }));
}

/** A place of the pointer in fractions of the page. */
export function pointedAt(x: number, y: number, area: PointerArea): readonly [number, number] {
  return area === null ? [x, y] : [area[0] + x * area[2], area[1] + y * area[3]];
}

/**
 * What the cameras show, as an observation has it: the resolved camera, while the game has virtual cameras, and the
 * pictures of a split screen: whose each is, where on the page (none while one shot shows for everybody and covers it),
 * and what its camera shows.
 */
export function camerasObservation(rt: Runtime, pictures: readonly PicturePart[] | null, page: PageSize): Pick<GameHostObservation, 'camera' | 'views'> {
  const first = rt.cameraView?.() ?? null;
  const camera = first === null ? {} : { camera: first };
  if (pictures === null || pictures.length < 2) return camera;
  const seats = rt.players?.views() ?? [];
  return {
    ...camera,
    views: pictures.map(({ view, shown }) => {
      const camera = rt.cameraView?.(view) ?? null;
      return {
        view,
        player: seats.find((v) => v.id === view)?.slot ?? null,
        ...(shown !== null ? { rect: [r4(shown.left / page.width), r4(shown.top / page.height), r4(shown.width / page.width), r4(shown.height / page.height)] as const } : {}),
        ...(camera !== null ? { camera } : {}),
      };
    }),
  };
}

/** The players' parts of the page, in their order (the same list until one of them changes). */
export function createHostSeats(o: { readonly runtime: () => Runtime | null; readonly adapter: () => HostRenderAdapter | null; readonly screen: ResolvedPlayerScreen; readonly page: () => PageSize }): () => readonly UiSeat[] {
  let from: { views: readonly GameView[]; everybody: readonly PlayerView[]; pictures: readonly PicturePart[] | null; width: number; height: number } | null = null;
  let seats: readonly UiSeat[] = [];
  let key = '';
  return () => {
    const players = o.runtime()?.players;
    if (players === undefined) return seats;
    const [views, everybody, pictures, { width, height }] = [players.views(), players.view(), o.adapter()?.pictureParts?.() ?? null, o.page()];
    if (from !== null && from.views === views && from.everybody === everybody && from.pictures === pictures && from.width === width && from.height === height) return seats;
    from = { views, everybody, pictures, width, height };
    const here = everybody.filter((p) => p.local).map((p) => p.slot);
    const next = seatsOf(views, here, pictures, o.screen, { width, height });
    const nextKey = JSON.stringify(next);
    if (nextKey !== key) [seats, key] = [next, nextKey];
    return seats;
  };
}
