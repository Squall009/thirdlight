/**
 * What a game's scripts log and what goes wrong in it, as lines of the
 * server's log. The runtime keeps the last of them with how often each came;
 * a line that comes again and again is written once a minute, with how many
 * times it came since.
 */
import type { DiagnosticErrorEntry, Runtime } from '@thirdlight/runtime';

const AGAIN_MS = 60_000;
/** The view's warnings: nobody looks at a server's. */
const CAMERA = 'thirdlight.runtime:camera';

export class GameLines {
  private errors = 0;
  private readonly written = new Map<string, { at: number; count: number }>();

  constructor(private readonly runtime: Runtime, private readonly write: (line: string) => void) {}

  /** Write what came since the last call. */
  read(now: number): void {
    const { errorCount } = this.runtime.diagnosticsHead!();
    if (errorCount === this.errors) return;
    this.errors = errorCount;
    const got = this.runtime.getDiagnostics();
    if (!got.ok) return;
    for (const e of got.diagnostics.errors) {
      if (e.moduleId === CAMERA) continue;
      const key = `${e.code}|${e.reason ?? ''}|${e.moduleId ?? ''}|${e.message}`;
      const count = e.count ?? 1;
      const before = this.written.get(key);
      // A line the runtime dropped meanwhile starts its count again.
      const fresh = before === undefined || count < before.count ? count : count - before.count;
      if (fresh === 0 || (before !== undefined && now - before.at < AGAIN_MS)) continue;
      this.written.set(key, { at: now, count });
      this.write(`${lineOf(e)}${fresh > 1 ? ` (${fresh} times)` : ''}`);
    }
    if (this.written.size > 1000) for (const [key, w] of this.written) if (now - w.at > AGAIN_MS) this.written.delete(key);
  }
}

function lineOf(e: DiagnosticErrorEntry): string {
  const from = e.moduleId?.replace(/^[^:]*:/, '') ?? '';
  if (e.code === 'behavior_log') return `${from}${e.reason === 'info' ? '' : ` ${e.reason}`}: ${e.message}`;
  return `error${from === '' ? '' : ` in ${from}`}: ${e.message}`;
}
