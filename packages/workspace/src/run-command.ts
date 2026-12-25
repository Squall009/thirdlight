/**
 * The command entry of the workspace service: the steps every mutation goes
 * through before its project's pipeline (`command-v4.ts`): the request is a
 * JSON value, the project is open, a retry is answered from its record, a
 * paused project refuses.
 */
import { admitRequest, type CommandError, type MutationResult } from '@thirdlight/commands';
import { deepFreezeExceptViews } from '@thirdlight/shared';

import { pasteByValues, runCommandV4 } from './command-v4';
import { requestDigest } from './digest';
import { envelopeInvalidRequest, externalChangeUnreadable, externalChangeUnresolved, projectNotFound, projectUnavailable, requestIdReused, workspaceClosed } from './errors';
import { canonicalIssue, envelopeProjectId, envelopeRequestId, failRequest, invalidRequestFor } from './request-envelope';
import { ensureSession, pendingInfo, type Core, type ProjectSession } from './session';

export function createCommandRunner(core: Core) {
  /**
   * Public `runCommand`: the result may alias
   * authoritative state — the fresh ack shares its `change`/`history`
   * containers with the durable record and the history entries, and a
   * replayed ack shares the persisted record's nested objects — so the
   * returned value is deep-frozen at the boundary. The single mutation
   * path stays `runCommand` itself; the freeze only removes every OTHER
   * path a caller could take through a returned reference.
   */
  function runCommand(request: unknown): MutationResult {
    const r = admittedAt(request);
    // Steps 4–9 — a v4 project (one file per scene).
    return deepFreezeExceptViews(r.answer ?? runCommandV4(core, r.session, request, r.digest));
  }

  /**
   * As `runCommand`, for a request `answerNow` let through before the host
   * worked for it: it runs at the revision the project has now, whatever was
   * edited while the host worked. Its record keeps the request as sent, so
   * the same request sent again is still a retry.
   */
  function runPreparedCommand(request: unknown): MutationResult {
    const r = admittedAt(request);
    return deepFreezeExceptViews(r.answer ?? runCommandV4(core, r.session, { ...(request as object), expectedRevision: r.session.revision }, r.digest));
  }

  /**
   * The answer a request has without running it: a retry's recorded result,
   * a paused or unavailable project, a stale revision, bad arguments. Null:
   * it is to be run. A host asks before it starts minutes of work for it.
   */
  function answerNow(request: unknown): MutationResult | null {
    const r = admittedAt(request);
    if (r.answer !== null) return deepFreezeExceptViews(r.answer);
    const admitted = admitRequest({ revision: r.session.revision }, request);
    return admitted.ok ? null : admitted.result;
  }

  /** Steps 0–3: the open project a request is for, or its answer without running it. */
  function admittedAt(request: unknown): { answer: null; session: ProjectSession; digest: string } | { answer: MutationResult } {
    const refused = (error: CommandError): { answer: MutationResult } => ({ answer: failRequest(request, error) });
    // Step 0 — canonicalizability gate: the request
    // must be a JSON value under the digest's canonical rules (the same
    // canonical-bytes semantics the model's serialization
    // relies on: plain objects/arrays, finite numbers, strings, booleans,
    // null; no undefined/BigInt/Symbol/function, no exotic objects such as
    // Date, no cycles). Non-canonicalizable requests fail here with a
    // structured validation error BEFORE project resolution, deduplication
    // and any record construction or write: a `null` digest in a record
    // would poison the envelope (its own loader rejects it with
    // `retry_records_invalid` at reopen).
    const issue = canonicalIssue(request);
    if (issue !== null) {
      return refused(
        envelopeInvalidRequest(
          issue.path,
          issue.value,
          issue.expected,
          issue.message,
          'request values must be JSON values: the digest\'s canonical bytes must exist (drop the offending field or replace it with a JSON value)',
        ),
      );
    }
    // Step 1 — resolve the project. The request envelope's projectId is the
    // only addressing; a syntactically invalid ID cannot exist
    // inside the root, so it is an envelope-level schema failure.
    const pid = envelopeProjectId(request);
    if (pid === null) return refused(invalidRequestFor(request));
    const o = ensureSession(core, pid);
    if (o.kind === 'not-found') return refused(projectNotFound(pid));
    if (o.kind === 'unavailable') {
      return refused(projectUnavailable(o.reason, o.holder, o.errors ?? []));
    }
    if (o.kind === 'released') return refused(workspaceClosed());
    const s = o.session;

    // Step 2 — deduplication BEFORE any revision check (a retried request carries its ORIGINAL expectedRevision, which is
    // stale by definition after the original application).
    const rid = envelopeRequestId(request);
    const D = requestDigest(request);
    // Step 0's gate guarantees the canonical bytes exist, so the
    // digest is non-null. A null here would mean the gate was bypassed:
    // fail closed — a null digest must never reach a record.
    if (D === null) {
      return refused(
        envelopeInvalidRequest(
          '',
          undefined,
          'SHA-256 hex digest of the canonical request bytes',
          'the request digest must be computable: the request must be a JSON value (the canonicalizability gate)',
        ),
      );
    }
    if (rid !== null && s.recordMap.has(rid)) {
      const rec = s.recordMap.get(rid)!;
      if (rec.digest === D) {
        // Identical retry: replay the recorded result (a pure read of the
        // record map — served even while writes are paused).
        // No revision is consumed, no state changes, no write.
        return { answer: { ...(rec.result as object), duplicated: true } as MutationResult };
      }
      // Same requestId, different content (or a non-canonicalizable value).
      return refused(requestIdReused(s.revision));
    }

    // Step 3 — pause check.
    if (s.pendingChange !== null) {
      if (s.pendingChange.snapshotState === 'unreadable') {
        // The on-disk bytes are unknown (a non-ENOENT read failure
        // paused the project): the same error stands for every
        // mutation while the state is unreadable.
        return refused(externalChangeUnreadable(pid));
      }
      // A readable pending state (a durable or failed snapshot): the
      // payload carries the real `snapshotState` (the snapshot failure is
      // reported, not swallowed).
      return refused(externalChangeUnresolved({
        ...pendingInfo(s.pendingChange),
        snapshotState: s.pendingChange.snapshotState,
      }));
    }
    if (s.v4 === null || s.v4 === undefined) {
      return refused(projectUnavailable(s.blocked?.reason ?? 'envelope_invalid', null, s.blocked?.errors ?? []));
    }
    return { answer: null, session: s, digest: D };
  }

  /** The service's `pasteByValues`. A project no command can run on gives the arguments back: the command says why. */
  function pasteOfValues(projectId: string, args: Record<string, unknown>): ReturnType<typeof pasteByValues> {
    const o = ensureSession(core, projectId);
    return o.kind === 'open' && o.session.v4 ? pasteByValues(o.session, args) : { ok: true, args };
  }

  return { runCommand, runPreparedCommand, answerNow, pasteOfValues };
}
