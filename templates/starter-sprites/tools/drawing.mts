/** Pictures drawn texel by texel: letters on a grid, each a colour of the picture's own. */
export type Rgba = readonly [number, number, number, number];

export const hex = (colour: string): Rgba => [Number.parseInt(colour.slice(1, 3), 16), Number.parseInt(colour.slice(3, 5), 16), Number.parseInt(colour.slice(5, 7), 16), 255];

/** Nothing is drawn where a stamp has this. */
const CLEAR = '.';

export class Drawing {
  readonly cells: string[];
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.cells = new Array<string>(w * h).fill(CLEAR);
  }
  at(x: number, y: number): string {
    return x < 0 || y < 0 || x >= this.w || y >= this.h ? CLEAR : this.cells[y * this.w + x]!;
  }
  set(x: number, y: number, letter: string): void {
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.cells[y * this.w + x] = letter;
  }
  /** Rows of letters laid over what is there. */
  stamp(rows: readonly string[], x: number, y: number): void {
    rows.forEach((row, j) => [...row].forEach((c, i) => c !== CLEAR && this.set(x + i, y + j, c)));
  }
  /** Into a page of `pageW` texels a row. */
  draw(page: Uint8Array, pageW: number, x: number, y: number, colours: Readonly<Record<string, Rgba>>): void {
    for (let j = 0; j < this.h; j += 1) {
      for (let i = 0; i < this.w; i += 1) {
        const c = this.at(i, j);
        if (c === CLEAR) continue;
        const colour = colours[c];
        if (colour === undefined) throw new Error(`no colour for the letter "${c}"`);
        page.set(colour, ((y + j) * pageW + x + i) * 4);
      }
    }
  }
}
