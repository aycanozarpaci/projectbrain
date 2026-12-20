/** Lifecycle of memory entries, decisions and rules (see PROJECT_SPEC "Memory lifecycle"). */
export const LIFECYCLE_STATUSES = [
  'proposed',
  'active',
  'stale',
  'superseded',
  'archived',
  'rejected',
] as const;
export type LifecycleStatus = (typeof LIFECYCLE_STATUSES)[number];

export const VERIFICATION_STATUSES = ['unverified', 'source_verified', 'user_approved'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

/** Kinds of memory entries. Decisions and rules have their own tables. */
export const MEMORY_KINDS = ['observation', 'fact', 'assumption'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const TASK_STATUSES = [
  'backlog',
  'ready',
  'in_progress',
  'blocked',
  'in_review',
  'done',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const QUESTION_STATUSES = ['open', 'answered', 'closed'] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export const RULE_SEVERITIES = ['mandatory', 'advisory'] as const;
export type RuleSeverity = (typeof RULE_SEVERITIES)[number];

/** `withdrawn`: a task review request whose task went back to work before anyone decided. */
export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** `import`: a package of phases, tasks, decisions and questions read from an existing project (v1.0). */
export const APPROVAL_TARGETS = ['memory', 'decision', 'rule', 'task', 'import'] as const;
export type ApprovalTarget = (typeof APPROVAL_TARGETS)[number];

export const SOURCE_STATUSES = ['present', 'deleted'] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

/** content: the file's bytes are hashed. presence: only its existence is tracked (lockfiles, large files). */
export const SOURCE_TRACKING = ['content', 'presence'] as const;
export type SourceTracking = (typeof SOURCE_TRACKING)[number];

/** activate/supersede: proposals (Sprint 2). review: a person accepts a task that requires review. */
export const APPROVAL_ACTIONS = ['activate', 'supersede', 'review'] as const;
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];

/** Kinds of task evidence. Evidence is an attestation by whoever records it, not a verification. */
export const EVIDENCE_KINDS = ['test', 'command', 'commit', 'files', 'review', 'note'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/**
 * A phase's state as its plan states it (v1.0). Set by an approved import or by a person; when it
 * is not set, the state is derived from the phase's tasks.
 */
export const PHASE_STATES = ['planned', 'in_progress', 'waiting', 'on_hold', 'to_verify', 'done'] as const;
export type PhaseState = (typeof PHASE_STATES)[number];

/** proposed: waits for a person; applied: its records were written; rejected: nothing was written. */
export const IMPORT_STATUSES = ['proposed', 'applied', 'rejected'] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];
