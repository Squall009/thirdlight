/**
 * How bright the player has the game's picture, laid over the finished one as the page shows it: the 3D picture of
 * every kind of game and of each part of a split screen, without the interface and without another shader. At 1
 * nothing is laid over it, and it costs nothing.
 *
 * It bends the middle (a gamma): what is dark gets lighter while black stays black and white stays white. A picture
 * that is only multiplied loses its bright parts.
 */
const ID = 'tl-brightness';

export interface PageBrightness {
  readonly set: (brightness: number) => void;
  dispose(): void;
}

export function pageBrightness(doc: Document): PageBrightness {
  let made: { readonly holder: HTMLElement; readonly sheet: CSSStyleSheet; readonly curves: readonly Element[] } | null = null;
  const make = (): NonNullable<typeof made> => {
    const holder = doc.createElement('div');
    holder.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    // (Parsed, so that its elements are SVG's.)
    holder.innerHTML = `<svg width="0" height="0" aria-hidden="true"><filter id="${ID}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feComponentTransfer><feFuncR type="gamma"/><feFuncG type="gamma"/><feFuncB type="gamma"/></feComponentTransfer></filter></svg>`;
    doc.body.appendChild(holder);
    const sheet = new CSSStyleSheet();
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
    return { holder, sheet, curves: [...holder.querySelectorAll('feFuncR,feFuncG,feFuncB')] };
  };
  let now = 1;
  return {
    set: (brightness) => {
      if (brightness === now || !(brightness > 0)) return;
      now = brightness;
      made ??= make();
      for (const curve of made.curves) curve.setAttribute('exponent', String(1 / brightness));
      made.sheet.replaceSync(brightness === 1 ? '' : `canvas{filter:url(#${ID})}`);
    },
    dispose: () => {
      if (made === null) return;
      const { holder, sheet } = made;
      holder.remove();
      doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((s) => s !== sheet);
      made = null;
    },
  };
}
