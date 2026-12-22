import { z } from 'zod';
import {
  APPROVAL_ACTIONS,
  APPROVAL_STATUSES,
  EVIDENCE_KINDS,
  APPROVAL_TARGETS,
  IMPORT_STATUSES,
  PHASE_STATES,
  LIFECYCLE_STATUSES,
  MEMORY_KINDS,
  QUESTION_STATUSES,
  RULE_SEVERITIES,
  TASK_STATUSES,
  VERIFICATION_STATUSES,
} from './enums.js';

/**
 * JSON output contracts of CLI commands (`--json`) and MCP tool results. Tests validate actual
 * output against them.
 */

export const StackSummary = z.object({
  languages: z.array(z.string()),
  frameworks: z.array(z.string()),
  packageManagers: z.array(z.string()),
  tools: z.array(z.string()),
});
export type StackSummary = z.infer<typeof StackSummary>;

export const SkippedFile = z.object({
  path: z.string(),
  reason: z.enum(['secret', 'too_large', 'symlink', 'unparseable', 'unreadable', 'visit_limit']),
});
export type SkippedFile = z.infer<typeof SkippedFile>;

export const StaleEntry = z.object({
  ref: z.string(),
  key: z.string().nullable(),
  summary: z.string(),
  source: z.string(),
});
export type StaleEntry = z.infer<typeof StaleEntry>;

export const FreshnessReport = z.object({
  changedSources: z.array(z.string()),
  deletedSources: z.array(z.string()),
  newlyStale: z.array(StaleEntry),
});
export type FreshnessReport = z.infer<typeof FreshnessReport>;

export const JournalReport = z.object({
  ok: z.boolean(),
  events: z.number().int().nonnegative(),
  breaks: z.array(z.object({ seq: z.number().int(), reason: z.string() })),
});
export type JournalReport = z.infer<typeof JournalReport>;

export const InitResult = z.object({
  root: z.string(),
  database: z.string(),
  created: z.boolean(),
  stack: StackSummary,
  facts: z.object({
    captured: z.number().int(),
    refreshed: z.number().int(),
    unchanged: z.number().int(),
    superseded: z.number().int(),
    stale: z.number().int(),
  }),
  sources: z.object({
    tracked: z.number().int(),
    deleted: z.number().int(),
  }),
  skipped: z.array(SkippedFile),
});
export type InitResult = z.infer<typeof InitResult>;

const countsBy = <T extends readonly [string, ...string[]]>(values: T) =>
  z.object(Object.fromEntries(values.map((v) => [v, z.number().int()])) as Record<T[number], z.ZodNumber>);

export const StatusResult = z.object({
  project: z.object({ name: z.string(), root: z.string() }),
  lastInitAt: z.string().nullable(),
  lastCheckAt: z.string().nullable(),
  stack: StackSummary,
  memory: countsBy(LIFECYCLE_STATUSES),
  freshness: FreshnessReport,
  tasks: countsBy(TASK_STATUSES),
  questions: z.object({ open: z.number().int(), blocking: z.number().int() }),
  approvals: z.object({ pending: z.number().int() }),
  decisions: z.object({ active: z.number().int() }),
  rules: z.object({ active: z.number().int(), mandatory: z.number().int() }),
  journal: JournalReport,
});
export type StatusResult = z.infer<typeof StatusResult>;

export const ErrorOutput = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});

// ---------------------------------------------------------------------------
// Entity views (Sprint 2). References are strings such as "D-3".
// ---------------------------------------------------------------------------

const timestamps = { createdAt: z.string(), updatedAt: z.string() };

export const DecisionView = z.object({
  ref: z.string(),
  title: z.string(),
  decision: z.string(),
  context: z.string().nullable(),
  consequences: z.string().nullable(),
  status: z.enum(LIFECYCLE_STATUSES),
  verification: z.enum(VERIFICATION_STATUSES),
  supersedes: z.string().nullable(),
  supersededBy: z.string().nullable(),
  proposedBy: z.string(),
  version: z.number().int(),
  ...timestamps,
});
export type DecisionView = z.infer<typeof DecisionView>;

export const RuleView = z.object({
  ref: z.string(),
  text: z.string(),
  severity: z.enum(RULE_SEVERITIES),
  scope: z.string().nullable(),
  status: z.enum(LIFECYCLE_STATUSES),
  verification: z.enum(VERIFICATION_STATUSES),
  proposedBy: z.string(),
  version: z.number().int(),
  ...timestamps,
});
export type RuleView = z.infer<typeof RuleView>;

export const MemoryView = z.object({
  ref: z.string(),
  kind: z.enum(MEMORY_KINDS),
  key: z.string().nullable(),
  summary: z.string(),
  value: z.unknown(),
  status: z.enum(LIFECYCLE_STATUSES),
  verification: z.enum(VERIFICATION_STATUSES),
  provenance: z.string(),
  sources: z.array(z.object({ path: z.string(), sha256AtCapture: z.string().nullable() })),
  /** The stale entry with the same key this one takes the place of once approved. */
  replaces: z.string().nullable(),
  supersededBy: z.string().nullable(),
  version: z.number().int(),
  ...timestamps,
});
export type MemoryView = z.infer<typeof MemoryView>;

export const TaskView = z.object({
  ref: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  status: z.enum(TASK_STATUSES),
  acceptanceCriteria: z.array(z.string()),
  phase: z.string().nullable(),
  dependsOn: z.array(z.string()),
  requiresReview: z.boolean(),
  /** Evidence from earlier rounds no longer counts toward the completion gate. */
  evidenceRound: z.number().int(),
  createdBy: z.string(),
  version: z.number().int(),
  ...timestamps,
});
export type TaskView = z.infer<typeof TaskView>;

export const QuestionView = z.object({
  ref: z.string(),
  text: z.string(),
  status: z.enum(QUESTION_STATUSES),
  blocking: z.boolean(),
  task: z.string().nullable(),
  answer: z.string().nullable(),
  createdBy: z.string(),
  answeredBy: z.string().nullable(),
  version: z.number().int(),
  ...timestamps,
});
export type QuestionView = z.infer<typeof QuestionView>;

export const ApprovalView = z.object({
  ref: z.string(),
  target: z.string(),
  targetType: z.enum(APPROVAL_TARGETS),
  action: z.enum(APPROVAL_ACTIONS),
  summary: z.string(),
  status: z.enum(APPROVAL_STATUSES),
  requestedBy: z.string(),
  resolvedBy: z.string().nullable(),
  resolutionReason: z.string().nullable(),
  confirmationChannel: z.string().nullable(),
  version: z.number().int(),
  createdAt: z.string(),
  resolvedAt: z.string().nullable(),
});
export type ApprovalView = z.infer<typeof ApprovalView>;

export const ProposalResult = z.object({
  target: z.string(),
  approval: ApprovalView,
});
export type ProposalResult = z.infer<typeof ProposalResult>;

// ---------------------------------------------------------------------------
// Sprint 3 — context, search, handoff
// ---------------------------------------------------------------------------

export const HandoffView = z.object({
  ref: z.string(),
  task: z.string().nullable(),
  text: z.string(),
  author: z.string(),
  createdAt: z.string(),
});
export type HandoffView = z.infer<typeof HandoffView>;

export const ContextItem = z.object({
  ref: z.string(),
  text: z.string(),
  mandatory: z.boolean(),
  stale: z.boolean(),
});
export type ContextItem = z.infer<typeof ContextItem>;

export const ContextSectionResult = z.object({
  name: z.string(),
  title: z.string(),
  items: z.array(ContextItem),
  /** Items left out because the token budget ran out. */
  omitted: z.number().int(),
});
export type ContextSectionResult = z.infer<typeof ContextSectionResult>;

/**
 * An estimate of what the context saved, made the same way on both sides (about 4 characters per token):
 * the context the agent received against opening the files whose facts reached it (only facts
 * that carry what the file is opened for count; files over 32 KB count as 32 KB). Decisions,
 * rules, tasks and notes count the same on both sides, so only those files produce savings. In one
 * MCP session a file counts once per content version.
 */
export const ContextSavings = z.object({
  deliveredTokens: z.number().int(),
  equivalentTokens: z.number().int(),
  savedTokens: z.number().int(),
  sourceFiles: z.number().int(),
  /** The files counted in the baseline, so anyone can check the claim. */
  sourcePaths: z.array(z.string()),
});
export type ContextSavings = z.infer<typeof ContextSavings>;

export const ContextResult = z.object({
  task: TaskView.nullable(),
  sections: z.array(ContextSectionResult),
  tokens: z.object({ estimated: z.number().int(), budget: z.number().int() }),
  /** True when optional items were left out. Mandatory items are never left out. */
  truncated: z.boolean(),
  /** True when mandatory rules and the task alone exceed the budget (they are still included). */
  mandatoryOverBudget: z.boolean(),
  warnings: z.array(z.string()),
  markdown: z.string(),
  savings: ContextSavings,
  /** The project's record language (v1.0); null means English. */
  recordLanguage: z.string().nullable(),
});
export type ContextResult = z.infer<typeof ContextResult>;

export const SearchHit = z.object({
  ref: z.string(),
  type: z.string(),
  status: z.string(),
  title: z.string(),
  snippet: z.string(),
  score: z.number(),
});
export type SearchHit = z.infer<typeof SearchHit>;

// ---------------------------------------------------------------------------
// Sprint 4 — execution and validation
// ---------------------------------------------------------------------------

export const PhaseView = z.object({
  ref: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  position: z.number().int(),
  requiresReview: z.boolean(),
  /**
   * The stated state when there is one (an import or a person set it), otherwise derived from the
   * tasks: planned (no task started), active, done (every task done) or empty.
   */
  status: z.enum(['empty', 'planned', 'active', 'waiting', 'on_hold', 'to_verify', 'done']),
  /** Identity from an import, e.g. "F44"; null for phases made by hand. */
  key: z.string().nullable(),
  state: z.enum(PHASE_STATES).nullable(),
  /** What the phase waits for, or why it is on hold. */
  stateNote: z.string().nullable(),
  /** The plan file it was imported from. */
  source: z.string().nullable(),
  /** True when that file changed since the import (as of the last freshness check). */
  sourceChanged: z.boolean(),
  tasks: countsBy(TASK_STATUSES),
  createdBy: z.string(),
  version: z.number().int(),
  ...timestamps,
});
export type PhaseView = z.infer<typeof PhaseView>;

export const EvidenceView = z.object({
  ref: z.string(),
  task: z.string(),
  round: z.number().int(),
  kind: z.enum(EVIDENCE_KINDS),
  summary: z.string(),
  details: z.string().nullable(),
  /** 1-based criteria covered; null covers all. */
  criteria: z.array(z.number().int()).nullable(),
  /** False for evidence from an earlier round. */
  current: z.boolean(),
  createdBy: z.string(),
  createdAt: z.string(),
});
export type EvidenceView = z.infer<typeof EvidenceView>;

export const GateReport = z.object({
  /** True when the task may move to in_review (and to done, unless it requires review). */
  passed: z.boolean(),
  unmet: z.array(z.string()),
  criteria: z.array(z.object({ index: z.number().int(), text: z.string(), evidence: z.array(z.string()) })),
});
export type GateReport = z.infer<typeof GateReport>;

const TaskLink = z.object({ ref: z.string(), title: z.string(), status: z.enum(TASK_STATUSES) });

export const TaskDetail = z.object({
  task: TaskView,
  phase: z.object({ ref: z.string(), name: z.string() }).nullable(),
  dependsOn: z.array(TaskLink),
  dependents: z.array(TaskLink),
  evidence: z.array(EvidenceView),
  gate: GateReport,
  /** The pending review request, when the task waits for a person. */
  pendingReview: z.string().nullable(),
});
export type TaskDetail = z.infer<typeof TaskDetail>;

export const NextResult = z.object({
  inProgress: z.array(TaskView),
  inReview: z.array(TaskView),
  ready: z.array(TaskView),
  waiting: z.array(z.object({ task: TaskView, waitingFor: z.array(z.string()) })),
  blocked: z.array(TaskView),
});
export type NextResult = z.infer<typeof NextResult>;

export const DOCTOR_LEVELS = ['ok', 'warn', 'error'] as const;
export const DoctorCheck = z.object({
  name: z.string(),
  level: z.enum(DOCTOR_LEVELS),
  message: z.string(),
  items: z.array(z.string()).default([]),
});
export type DoctorCheck = z.infer<typeof DoctorCheck>;

export const DoctorResult = z.object({
  ok: z.boolean(),
  errors: z.number().int(),
  warnings: z.number().int(),
  checks: z.array(DoctorCheck),
});
export type DoctorResult = z.infer<typeof DoctorResult>;

const ExportTask = TaskView.extend({ evidence: z.array(EvidenceView) });

export const ExportSnapshot = z.object({
  format: z.literal('projectbrain-export'),
  version: z.literal(1),
  exportedAt: z.string(),
  project: z.object({ name: z.string(), createdAt: z.string() }),
  journal: z.object({ events: z.number().int(), headHash: z.string().nullable(), intact: z.boolean() }),
  phases: z.array(PhaseView),
  tasks: z.array(ExportTask),
  questions: z.array(QuestionView),
  decisions: z.array(DecisionView),
  rules: z.array(RuleView),
  memory: z.array(MemoryView),
  approvals: z.array(ApprovalView),
  handoffNotes: z.array(HandoffView),
  events: z
    .array(
      z.object({
        seq: z.number().int(),
        type: z.string(),
        actor: z.string(),
        payload: z.unknown(),
        createdAt: z.string(),
        hash: z.string(),
      }),
    )
    .optional(),
});
export type ExportSnapshot = z.infer<typeof ExportSnapshot>;

// ---------------------------------------------------------------------------
// v1.0 — import packages
// ---------------------------------------------------------------------------

const ImportCounts = z.object({ phases: z.number().int(), tasks: z.number().int(), decisions: z.number().int(), questions: z.number().int() });

export const ImportView = z.object({
  ref: z.string(),
  title: z.string(),
  status: z.enum(IMPORT_STATUSES),
  /** Everything in the package. */
  counts: ImportCounts,
  /** Items whose key an earlier import already wrote: applying updates them instead of adding. */
  existing: ImportCounts,
  sources: z.array(z.string()),
  phases: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      state: z.enum(PHASE_STATES),
      stateNote: z.string().nullable(),
      description: z.string().nullable(),
      source: z.string().nullable(),
      tasks: z.number().int(),
      /** Tasks that are done once the package is applied. */
      done: z.number().int(),
      existing: z.boolean(),
      /** For a phase an earlier import wrote: what it says now, before this package replaces it. */
      previous: z.object({ name: z.string(), state: z.enum(PHASE_STATES).nullable(), stateNote: z.string().nullable(), description: z.string().nullable() }).nullable(),
      items: z.array(
        z.object({
          /** The task this package updates, or, once applied, the one it wrote; null for a new task. */
          task: z.string().nullable(),
          title: z.string(),
          /** Null for an existing task: applying changes only its status. */
          description: z.string().nullable(),
          /** The status before applying, null for a new task. */
          from: z.enum(TASK_STATUSES).nullable(),
          /** The status after applying; once applied, the one that was really written. */
          to: z.enum(TASK_STATUSES),
          /** Once applied: the status today, when it is no longer `to`. */
          now: z.enum(TASK_STATUSES).nullable(),
          /** Reported done, but its required review cannot start yet: what is missing. */
          unmet: z.array(z.string()),
          /**
           * For an existing task this package finishes: its acceptance criteria, which applying
           * counts as met on the plan's word. `met` is false for those without evidence of their own;
           * `evidence` says what the others rest on.
           */
          criteria: z.array(z.object({ text: z.string(), met: z.boolean(), evidence: z.array(z.string()).default([]) })).default([]),
        }),
      ),
    }),
  ),
  decisions: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      decision: z.string(),
      context: z.string().nullable(),
      phase: z.string().nullable(),
      source: z.string().nullable(),
      /** Imported before: title and text are the recorded ones, and applying does not change them. */
      existing: z.boolean(),
    }),
  ),
  questions: z.array(
    z.object({
      key: z.string(),
      text: z.string(),
      answered: z.boolean(),
      answer: z.string().nullable(),
      blocking: z.boolean(),
      phase: z.string().nullable(),
      source: z.string().nullable(),
      /** Imported before: the text is the recorded one; only an open question takes the answer. */
      existing: z.boolean(),
    }),
  ),
  proposedBy: z.string(),
  createdAt: z.string(),
  appliedAt: z.string().nullable(),
});
export type ImportView = z.infer<typeof ImportView>;

export const ImportProposalResult = z.object({
  target: z.string(),
  approval: ApprovalView,
  counts: ImportCounts,
  existing: ImportCounts,
});
export type ImportProposalResult = z.infer<typeof ImportProposalResult>;
