import { and, eq, inArray } from 'drizzle-orm';
import { appendEvent, tables, writeTransaction, type Executor } from '@projectbrain/db';
import {
  ActorSchema,
  canonicalJson,
  formatRef,
  parseInput,
  PbError,
  ProposeDecisionInput,
  ProposeMemoryInput,
  ProposeRuleInput,
  type ApprovalTarget,
  type ProposalResult, msg } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import { DISCOVERY_KEY } from './discovery/detectors.js';
import { deniedReason } from './discovery/secrets.js';
import { DEFAULT_DISCOVERY_OPTIONS } from './discovery/run.js';
import { getLifecycleRow } from './memory-store.js';
import { rec, recordLanguageOf, renderRecord, type RecordText } from './record-language.js';
import { nowIso, sha256, toPosix } from './util.js';
import { approvalView } from './views.js';

function memoryTitle(kind: string, ref: string, summary: string): RecordText {
  if (kind === 'fact') return rec('Fact {ref}: {summary}', { ref, summary });
  if (kind === 'assumption') return rec('Assumption {ref}: {summary}', { ref, summary });
  return rec('Observation {ref}: {summary}', { ref, summary });
}

/**
 * Proposals never activate anything. Each one is stored as `proposed` + `unverified` and gets
 * a pending approval request that only a human can resolve (see ../trusted).
 */

export function requestApproval(
  tx: Executor,
  projectId: number,
  target: { type: ApprovalTarget; id: number },
  action: 'activate' | 'supersede',
  summary: string,
  actor: string,
  now: string,
) {
  const row = tx
    .insert(tables.approvalRequests)
    .values({
      projectId,
      targetType: target.type,
      targetId: target.id,
      action,
      summary,
      status: 'pending',
      requestedBy: actor,
      createdAt: now,
    })
    .returning()
    .get();
  appendEvent(
    tx,
    projectId,
    {
      type: 'approval.requested',
      actor,
      payload: { ref: formatRef('approval', row.id), target: formatRef(target.type, target.id), action },
    },
    now,
  );
  return row;
}

function oneLine(text: string, max = 100): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function proposeDecision(ctx: ProjectContext, input: unknown, actorInput: string): ProposalResult {
  const data = parseInput(ProposeDecisionInput, input);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    if (data.supersedes !== undefined) {
      const old = getLifecycleRow(tx, 'decision', ctx.projectId, data.supersedes);
      if (old.lifecycleStatus !== 'active' && old.lifecycleStatus !== 'stale') {
        throw new PbError('INVALID_STATE', msg('{ref} is {status}; only an active decision can be superseded', { ref: formatRef('decision', old.id), status: old.lifecycleStatus }));
      }
    }
    const row = tx
      .insert(tables.decisions)
      .values({
        projectId: ctx.projectId,
        title: data.title,
        decision: data.decision,
        context: data.context ?? null,
        consequences: data.consequences ?? null,
        lifecycleStatus: 'proposed',
        verificationStatus: 'unverified',
        supersedesId: data.supersedes ?? null,
        proposedBy: actor,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const ref = formatRef('decision', row.id);
    appendEvent(tx, ctx.projectId, { type: 'decision.proposed', actor, payload: { ref, title: row.title } }, now);
    const supersede = data.supersedes !== undefined;
    const approval = requestApproval(
      tx,
      ctx.projectId,
      { type: 'decision', id: row.id },
      supersede ? 'supersede' : 'activate',
      renderRecord(
        recordLanguageOf(tx, ctx.projectId),
        supersede
          ? rec('Decision {ref}: {title} (supersedes {old})', { ref, title: oneLine(row.title), old: formatRef('decision', data.supersedes!) })
          : rec('Decision {ref}: {title}', { ref, title: oneLine(row.title) }),
      ),
      actor,
      now,
    );
    return { target: ref, approval: approvalView(approval) };
  });
}

export function proposeRule(ctx: ProjectContext, input: unknown, actorInput: string): ProposalResult {
  const data = parseInput(ProposeRuleInput, input);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const row = tx
      .insert(tables.rules)
      .values({
        projectId: ctx.projectId,
        text: data.text,
        severity: data.severity,
        scope: data.scope ?? null,
        lifecycleStatus: 'proposed',
        verificationStatus: 'unverified',
        proposedBy: actor,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const ref = formatRef('rule', row.id);
    appendEvent(tx, ctx.projectId, { type: 'rule.proposed', actor, payload: { ref, severity: row.severity } }, now);
    const approval = requestApproval(
      tx,
      ctx.projectId,
      { type: 'rule', id: row.id },
      'activate',
      renderRecord(
        recordLanguageOf(tx, ctx.projectId),
        row.severity === 'mandatory' ? rec('Mandatory rule {ref}: {text}', { ref, text: oneLine(row.text) }) : rec('Advisory rule {ref}: {text}', { ref, text: oneLine(row.text) }),
      ),
      actor,
      now,
    );
    return { target: ref, approval: approvalView(approval) };
  });
}

export function proposeMemory(ctx: ProjectContext, input: unknown, actorInput: string): ProposalResult {
  const data = parseInput(ProposeMemoryInput, input);
  const actor = parseInput(ActorSchema, actorInput);

  // Read and hash the backing source before the write transaction, through the safe reader.
  let source: { path: string; sha256: string; size: number } | undefined;
  if (data.sourcePath !== undefined) {
    const path = toPosix(data.sourcePath);
    if (path === '' || deniedReason(path) !== null) {
      throw new PbError('SECRET_ACCESS', msg('"{path}" matches the secret deny list and cannot back a memory entry', { path: data.sourcePath }));
    }
    const st = ctx.reader.stat(path);
    if (st === null || st.kind !== 'file') throw new PbError('VALIDATION', msg('source "{path}" is not a file in this repository', { path }));
    if (st.size > DEFAULT_DISCOVERY_OPTIONS.maxFileBytes) {
      throw new PbError('VALIDATION', msg('source "{path}" is larger than {bytes} bytes', { path, bytes: DEFAULT_DISCOVERY_OPTIONS.maxFileBytes }));
    }
    const buf = ctx.reader.read(path);
    source = { path, sha256: sha256(buf), size: buf.length };
  }

  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const me = tables.memoryEntries;
    // A stale entry with this key is replaced once a person approves the new one.
    let replacement: string | null = null;
    if (data.key !== undefined) {
      const used = (id: number) => new PbError('VALIDATION', msg('key "{key}" is already used by {ref}', { key: data.key!, ref: formatRef('memory', id) }));
      const holder = tx
        .select({ id: me.id, status: me.lifecycleStatus })
        .from(me)
        .where(and(eq(me.projectId, ctx.projectId), eq(me.factKey, data.key), inArray(me.lifecycleStatus, ['proposed', 'active', 'stale'])))
        .get();
      if (holder !== undefined && holder.status !== 'stale') throw used(holder.id);
      if (DISCOVERY_KEY.test(data.key)) {
        throw new PbError('VALIDATION', msg('key "{key}" is reserved for what ProjectBrain detects itself; use another key', { key: data.key }));
      }
      if (holder !== undefined) {
        replacement = canonicalJson({ key: data.key, replaces: formatRef('memory', holder.id) });
        const waiting = tx.select({ id: me.id }).from(me).where(and(eq(me.projectId, ctx.projectId), eq(me.value, replacement), eq(me.lifecycleStatus, 'proposed'))).get();
        if (waiting !== undefined) throw used(waiting.id);
      }
    }
    const row = tx
      .insert(me)
      .values({
        projectId: ctx.projectId,
        kind: data.kind,
        factKey: replacement === null ? (data.key ?? null) : null,
        summary: data.summary,
        value: replacement,
        lifecycleStatus: 'proposed',
        verificationStatus: 'unverified',
        provenance: actor,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    if (source !== undefined) {
      const sf = tables.sourceFiles;
      let sourceRow = tx.select().from(sf).where(and(eq(sf.projectId, ctx.projectId), eq(sf.path, source.path))).get();
      if (sourceRow === undefined) {
        sourceRow = tx
          .insert(sf)
          .values({
            projectId: ctx.projectId,
            path: source.path,
            kind: 'memory',
            tracking: 'content',
            sha256: source.sha256,
            sizeBytes: source.size,
            status: 'present',
            firstSeenAt: now,
            lastCheckedAt: now,
          })
          .returning()
          .get();
      }
      tx.insert(tables.memorySources).values({ memoryId: row.id, sourceFileId: sourceRow.id, sha256AtCapture: source.sha256 }).run();
    }
    const ref = formatRef('memory', row.id);
    appendEvent(
      tx,
      ctx.projectId,
      { type: 'memory.proposed', actor, payload: { ref, kind: row.kind, key: data.key ?? null, source: source?.path ?? null } },
      now,
    );
    const approval = requestApproval(
      tx,
      ctx.projectId,
      { type: 'memory', id: row.id },
      replacement === null ? 'activate' : 'supersede',
      renderRecord(recordLanguageOf(tx, ctx.projectId), memoryTitle(row.kind, ref, oneLine(row.summary))),
      actor,
      now,
    );
    return { target: ref, approval: approvalView(approval) };
  });
}
