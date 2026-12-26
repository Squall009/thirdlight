/**
 * The window a dedicated server runs in: its log, and the line its owner is
 * typing below it. Started by a service or with its input from a file there is
 * nobody to type, and the log goes out as plain lines.
 */
import { clearLine, createInterface, cursorTo, type Interface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

const two = (n: number): string => String(n).padStart(2, '0');
/** A moment in the machine's own time, as a log has it. */
export const stampOf = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;

/** Text for a terminal: names and scripts' lines come from others, and a terminal obeys what is between control characters. */
const plain = (line: string): string => line.replace(/\r?\n/g, '\n    ').replace(/[^\P{Cc}\n\t]/gu, '?');

export class Terminal {
  /** Somebody sits at it. */
  readonly attended: boolean;
  private readonly lines: Interface;

  /** `typed`: a line was typed; `stop`: whoever sits there wants it to end. */
  constructor(input: Readable & { readonly isTTY?: boolean }, private readonly output: Writable & { readonly isTTY?: boolean }, typed: (line: string) => void, stop: () => void, private readonly now: () => Date = () => new Date()) {
    this.attended = input.isTTY === true && output.isTTY === true;
    this.lines = createInterface({ input, ...(this.attended ? { output, terminal: true } : { terminal: false }), prompt: '> ' });
    this.lines.on('line', typed);
    this.lines.on('SIGINT', stop);
  }

  /** A line of the log, with the time. */
  log(line: string): void {
    this.write(`[${stampOf(this.now())}] ${plain(line)}`);
  }

  /** What whoever typed gets for an answer. */
  answer(lines: readonly string[]): void {
    for (const line of lines) this.write(plain(line));
    this.ready();
  }

  /** Ask for the next line. */
  ready(): void {
    if (this.attended) this.lines.prompt(true);
  }

  /** What was said last is out, and nothing is read any more. */
  close(): Promise<void> {
    this.lines.close();
    if (this.attended) this.output.write('\n');
    return new Promise((resolve) => void this.output.write('', () => resolve()));
  }

  private write(line: string): void {
    if (!this.attended) return void this.output.write(`${line}\n`);
    // Above what is being typed.
    clearLine(this.output, 0);
    cursorTo(this.output, 0);
    this.output.write(`${line}\n`);
    this.lines.prompt(true);
  }
}
