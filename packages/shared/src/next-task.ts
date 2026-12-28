/**
 * Going on in a later task: what a thread does in turns, with the messages
 * that come to it heard in between.
 */
let channel: MessageChannel | null = null;
const due: (() => void)[] = [];

/** Node's own: a port there hears what its messages post to it before any other port is heard. */
const immediate = (globalThis as { setImmediate?: (work: () => void) => unknown }).setImmediate;

/**
 * Runs `work` in a task of its own, behind the messages that have come to this thread by now, and at once then (a
 * timer waits some milliseconds more each time it is set from a timer). An error in it is the thread's, as in any task.
 */
export function nextTask(work: () => void): void {
  if (immediate !== undefined) {
    immediate(work);
    return;
  }
  if (channel === null) {
    channel = new MessageChannel();
    channel.port1.onmessage = () => due.shift()?.();
  }
  due.push(work);
  channel.port2.postMessage(null);
}
