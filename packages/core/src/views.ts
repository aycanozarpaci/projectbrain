import { eq } from 'drizzle-orm';
import { tables, type Executor } from '@projectbrain/db';
import {
  formatRef,
  type ApprovalView,
  type DecisionView,
  type EvidenceView,
  type MemoryView,
  type QuestionView,
  type RuleView,
  type TaskView,
} from '@projectbrain/shared';
import type { DecisionRow, MemoryRow, RuleRow } from './memory-store.js';
import { isRecord } from './util.js';

export type TaskRow = typeof tables.tasks.$inferSelect;
export type QuestionRow = typeof tables.questions.$inferSelect;
export type ApprovalRow = typeof tables.approvalRequests.$inferSelect;
export type PhaseRow = typeof tables.phases.$inferSelect;
export type EvidenceRow = typeof tables.taskEvidence.$inferSelect;

const refOrNull = (entity: Parameters<typeof formatRef>[0], id: number | null) => (id === null ? null : formatRef(entity, id));

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function decisionView(r: DecisionRow): DecisionView {
  return {
    ref: formatRef('decision', r.id),
    title: r.title,
    decision: r.decision,
    context: r.context,
    consequences: r.consequences,
    status: r.lifecycleStatus,
    verification: r.verificationStatus,
    supersedes: refOrNull('decision', r.supersedesId),
    supersededBy: refOrNull('decision', r.supersededById),
    proposedBy: r.proposedBy,
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function ruleView(r: RuleRow): RuleView {
  return {
    ref: formatRef('rule', r.id),
    text: r.text,
    severity: r.severity,
    scope: r.scope,
    status: r.lifecycleStatus,
    verification: r.verificationStatus,
    proposedBy: r.proposedBy,
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/**
 * What a proposal keeps in `value` when its key still belongs to a stale entry: two live entries
 * cannot share a key, so it gets the key itself only when a person approves it.
 */
export function replacementOf(r: MemoryRow): { key: string; replaces: string } | null {
  if (r.provenance.startsWith('discovery:')) return null;
  const v = parseJson(r.value);
  return isRecord(v) && typeof v.key === 'string' && typeof v.replaces === 'string' ? { key: v.key, replaces: v.replaces } : null;
}

export function memoryView(exec: Executor, r: MemoryRow): MemoryView {
  const sources = exec
    .select({ path: tables.sourceFiles.path, sha256AtCapture: tables.memorySources.sha256AtCapture })
    .from(tables.memorySources)
    .innerJoin(tables.sourceFiles, eq(tables.sourceFiles.id, tables.memorySources.sourceFileId))
    .where(eq(tables.memorySources.memoryId, r.id))
    .all();
  const replacement = replacementOf(r);
  return {
    ref: formatRef('memory', r.id),
    kind: r.kind,
    key: r.factKey ?? replacement?.key ?? null,
    summary: r.summary,
    value: replacement ? null : parseJson(r.value),
    status: r.lifecycleStatus,
    verification: r.verificationStatus,
    provenance: r.provenance,
    sources,
    replaces: replacement?.replaces ?? null,
    supersededBy: refOrNull('memory', r.supersededById),
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function criteriaOf(r: TaskRow): string[] {
  const criteria = parseJson(r.acceptanceCriteria);
  return Array.isArray(criteria) ? criteria.filter((c): c is string => typeof c === 'string') : [];
}

/** `dependsOn`: ids of the tasks this one depends on (see tasks.ts `dependencyMap`). */
export function taskView(r: TaskRow, dependsOn: readonly number[] = []): TaskView {
  return {
    ref: formatRef('task', r.id),
    title: r.title,
    description: r.description,
    status: r.status,
    acceptanceCriteria: criteriaOf(r),
    phase: refOrNull('phase', r.phaseId),
    dependsOn: [...dependsOn].sort((a, b) => a - b).map((id) => formatRef('task', id)),
    requiresReview: r.requiresReview,
    evidenceRound: r.evidenceRound,
    createdBy: r.createdBy,
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function questionView(r: QuestionRow): QuestionView {
  return {
    ref: formatRef('question', r.id),
    text: r.text,
    status: r.status,
    blocking: r.blocking,
    task: refOrNull('task', r.taskId),
    answer: r.answer,
    createdBy: r.createdBy,
    answeredBy: r.answeredBy,
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function approvalView(r: ApprovalRow): ApprovalView {
  return {
    ref: formatRef('approval', r.id),
    target: formatRef(r.targetType, r.targetId),
    targetType: r.targetType,
    action: r.action,
    summary: r.summary,
    status: r.status,
    requestedBy: r.requestedBy,
    resolvedBy: r.resolvedBy,
    resolutionReason: r.resolutionReason,
    confirmationChannel: r.confirmationChannel,
    version: r.version,
    createdAt: r.createdAt,
    resolvedAt: r.resolvedAt,
  };
}

export function evidenceView(r: EvidenceRow, currentRound: number): EvidenceView {
  const criteria = parseJson(r.criteria);
  return {
    ref: formatRef('evidence', r.id),
    task: formatRef('task', r.taskId),
    round: r.round,
    kind: r.kind,
    summary: r.summary,
    details: r.details,
    criteria: Array.isArray(criteria) ? criteria.filter((c): c is number => Number.isInteger(c)) : null,
    current: r.round === currentRound,
    createdBy: r.createdBy,
    createdAt: r.createdAt,
  };
}
