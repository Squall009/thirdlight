/**
 * Where the images of the projected decals' materials are: on layers of the build's decal pages (every set's pages in
 * one texture array), or, in a view without them, of an array this view draws the materials' own textures into
 * (`decal-view-pages.ts`).
 *
 * On the build's pages a material finds its place by itself, beside those there are: the first bullet hole of a match
 * costs nothing but its own row. This view's own pages are laid out for all of them at once.
 */
import type * as THREE from 'three/webgpu';

import { createDecalViewPages, DECAL_VIEW_PAGE_SIZE, type DecalViewPages } from './decal-view-pages';
import type { DecalSource } from './material-library';

/** Where a source's images are: each set's layer (−1: no image), the rectangle, the read's longest footprint. */
export interface DecalImagePlace {
  readonly layers: readonly [number, number, number];
  readonly rect: readonly [number, number, number, number];
  readonly footprint: number;
}

export class DecalImagePlaces {
  /** By source (null: its images are on another array than the one bound: what reads them is not drawn). */
  private readonly places = new Map<DecalSource, DecalImagePlace | null>();
  private view: DecalViewPages | null = null;
  /** The array they are on (null: none has an image), and the pages' side. */
  pages: THREE.Texture | null = null;
  side = 1;

  /** Where `s`'s images are (undefined: not placed yet). */
  of(s: DecalSource): DecalImagePlace | null | undefined {
    return this.places.get(s);
  }

  /** The same, placed beside the others if need be (undefined: only {@link layOut} can place it). */
  take(s: DecalSource): DecalImagePlace | null | undefined {
    const known = this.places.get(s);
    if (known !== undefined || this.view !== null) return known;
    const place = this.onPages(s);
    if (place === null) return undefined;
    this.places.set(s, place);
    return place;
  }

  /** `s` is read no more, or its images are others now. */
  forget(s: DecalSource): void {
    this.places.delete(s);
  }

  /** Place all of `sources` anew. */
  layOut(renderer: THREE.Renderer, sources: ReadonlySet<DecalSource>): void {
    const { places } = this;
    places.clear();
    this.pages = null;
    this.side = 1;
    let paged = false;
    let plain = true;
    for (const { images } of sources) {
      for (const i of [images.albedo, images.normal, images.orm]) paged ||= i !== null && i.layer !== null;
      plain &&= images.albedo === null && images.normal === null && images.orm === null && images.emissive === null;
    }
    if (paged || plain) {
      for (const s of sources) places.set(s, this.onPages(s));
      this.view?.dispose();
      this.view = null;
      return;
    }
    this.view ??= createDecalViewPages();
    const layersOf = this.view.update(renderer, sources as Set<DecalSource>);
    const h = 0.5 / DECAL_VIEW_PAGE_SIZE;
    for (const s of sources) places.set(s, { layers: layersOf.get(s) ?? [-1, -1, -1], rect: [h, h, 1 - h, 1 - h], footprint: 1e9 });
    this.pages = this.view.array;
    this.side = DECAL_VIEW_PAGE_SIZE;
  }

  /** Whether this view's own pages went with the graphics device they were drawn on. */
  lostOn(renderer: THREE.Renderer): boolean {
    return this.view?.drawnOn(renderer) === false;
  }

  /** What this view's own pages take. */
  bytes(): number {
    return this.view?.bytes() ?? 0;
  }

  dispose(): void {
    this.view?.dispose();
    this.view = null;
    this.places.clear();
  }

  /** `s` on the build's pages: one array holds every set's (project-model `decalPageArrays`; null: an image of its is on another, or on none). */
  private onPages(s: DecalSource): DecalImagePlace | null {
    let { pages } = this;
    const layers: [number, number, number] = [-1, -1, -1];
    const { images, place } = s;
    for (const [k, image] of [images.albedo, images.normal, images.orm].entries()) {
      if (image === null) continue;
      if (image.layer === null) return null;
      pages ??= image.texture;
      if (pages !== image.texture) return null;
      layers[k] = image.layer;
    }
    this.pages = pages;
    this.side = Math.max(this.side, place.size[0]);
    return { layers, rect: place.rect, footprint: place.mip === null ? 1e9 : 2 ** place.mip };
  }
}
