import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import {
  APPROVAL_ACTIONS,
  APPROVAL_STATUSES,
  APPROVAL_TARGETS,
  EVIDENCE_KINDS,
  IMPORT_STATUSES,
  LIFECYCLE_STATUSES,
  PHASE_STATES,
  MEMORY_KINDS,
  QUESTION_STATUSES,
  RULE_SEVERITIES,
  SOURCE_STATUSES,
  SOURCE_TRACKING,
  TASK_STATUSES,
  VERIFICATION_STATUSES,
} from '@projectbrain/shared';

export const GENESIS_HASH = '0'.repeat(64);

// ---------------------------------------------------------------------------
// Sprint 1 — Discovery + Storage
// ---------------------------------------------------------------------------

export const projects = sqliteTable('projects', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  /** Stable random id (32 hex chars), used by the project registry and the MCP project guard. */
  uid: text('uid'),
  createdAt: text('created_at').notNull(),
  lastInitAt: text('last_init_at'),
  lastCheckAt: text('last_check_at'),
  /** Anchor for the event journal, so truncating the newest events is detected too. */
  journalHeadSeq: integer('journal_head_seq').notNull().default(0),
  journalHeadHash: text('journal_head_hash').notNull().default(GENESIS_HASH),
  /** Language code the project records are written in (v1.0); null means English. */
  recordLanguage: text('record_language'),
}, (t) => [uniqueIndex('projects_uid').on(t.uid)]);

export const sourceFiles = sqliteTable(
  'source_files',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    /** Repository-relative, forward slashes. */
    path: text('path').notNull(),
    /** Detector that consumes the file (e.g. "node"), or "memory" for files linked by a memory proposal. */
    kind: text('kind').notNull(),
    tracking: text('tracking', { enum: SOURCE_TRACKING }).notNull(),
    /** Hash at the last check; null for presence-only sources. */
    sha256: text('sha256'),
    sizeBytes: integer('size_bytes'),
    /** present, or deleted when the file disappeared. */
    status: text('status', { enum: SOURCE_STATUSES }).notNull(),
    firstSeenAt: text('first_seen_at').notNull(),
    lastCheckedAt: text('last_checked_at').notNull(),
  },
  (t) => [uniqueIndex('source_files_project_path').on(t.projectId, t.path)],
);

export const memoryEntries = sqliteTable(
  'memory_entries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    kind: text('kind', { enum: MEMORY_KINDS }).notNull(),
    /** Stable identity for deterministic facts, e.g. "node.frameworks@apps/web". */
    factKey: text('fact_key'),
    summary: text('summary').notNull(),
    /** Canonical JSON. */
    value: text('value'),
    lifecycleStatus: text('lifecycle_status', { enum: LIFECYCLE_STATUSES }).notNull(),
    verificationStatus: text('verification_status', { enum: VERIFICATION_STATUSES }).notNull(),
    /** Who or what produced the entry: "discovery:node@1", "cli:user", "agent:codex". */
    provenance: text('provenance').notNull(),
    supersededById: integer('superseded_by_id'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('memory_entries_live_key')
      .on(t.projectId, t.factKey)
      .where(
        sql`${t.factKey} IS NOT NULL AND ${t.lifecycleStatus} NOT IN ('superseded', 'archived', 'rejected')`,
      ),
    index('memory_entries_lifecycle').on(t.projectId, t.lifecycleStatus),
  ],
);

export const memorySources = sqliteTable(
  'memory_sources',
  {
    memoryId: integer('memory_id')
      .notNull()
      .references(() => memoryEntries.id),
    sourceFileId: integer('source_file_id')
      .notNull()
      .references(() => sourceFiles.id),
    /** Hash of the source when the entry was captured; null for presence-only sources. */
    sha256AtCapture: text('sha256_at_capture'),
  },
  (t) => [
    primaryKey({ columns: [t.memoryId, t.sourceFileId] }),
    index('memory_sources_source').on(t.sourceFileId),
  ],
);

export const events = sqliteTable(
  'events',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    type: text('type').notNull(),
    actor: text('actor').notNull(),
    /** Canonical JSON. */
    payload: text('payload').notNull(),
    createdAt: text('created_at').notNull(),
    prevHash: text('prev_hash').notNull(),
    hash: text('hash').notNull(),
  },
  (t) => [index('events_project').on(t.projectId, t.seq)],
);

// ---------------------------------------------------------------------------
// Sprint 2 — Memory + Approval + Task basics
// ---------------------------------------------------------------------------

export const decisions = sqliteTable(
  'decisions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    title: text('title').notNull(),
    decision: text('decision').notNull(),
    context: text('context'),
    consequences: text('consequences'),
    lifecycleStatus: text('lifecycle_status', { enum: LIFECYCLE_STATUSES }).notNull(),
    verificationStatus: text('verification_status', { enum: VERIFICATION_STATUSES }).notNull(),
    supersedesId: integer('supersedes_id'),
    supersededById: integer('superseded_by_id'),
    proposedBy: text('proposed_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('decisions_lifecycle').on(t.projectId, t.lifecycleStatus)],
);

export const rules = sqliteTable(
  'rules',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    text: text('text').notNull(),
    severity: text('severity', { enum: RULE_SEVERITIES }).notNull(),
    /** Free-text scope such as "apps/web/**" or "database migrations". */
    scope: text('scope'),
    lifecycleStatus: text('lifecycle_status', { enum: LIFECYCLE_STATUSES }).notNull(),
    verificationStatus: text('verification_status', { enum: VERIFICATION_STATUSES }).notNull(),
    proposedBy: text('proposed_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('rules_lifecycle').on(t.projectId, t.lifecycleStatus)],
);

export const approvalRequests = sqliteTable(
  'approval_requests',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    targetType: text('target_type', { enum: APPROVAL_TARGETS }).notNull(),
    targetId: integer('target_id').notNull(),
    action: text('action', { enum: APPROVAL_ACTIONS }).notNull(),
    summary: text('summary').notNull(),
    status: text('status', { enum: APPROVAL_STATUSES }).notNull(),
    requestedBy: text('requested_by').notNull(),
    resolvedBy: text('resolved_by'),
    resolutionReason: text('resolution_reason'),
    /** How the human confirmed, e.g. "cli-tty". */
    confirmationChannel: text('confirmation_channel'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull(),
    resolvedAt: text('resolved_at'),
  },
  (t) => [
    index('approval_requests_status').on(t.projectId, t.status),
    index('approval_requests_target').on(t.targetType, t.targetId),
  ],
);

export const tasks = sqliteTable(
  'tasks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    title: text('title').notNull(),
    description: text('description'),
    status: text('status', { enum: TASK_STATUSES }).notNull(),
    /** JSON array of strings. */
    acceptanceCriteria: text('acceptance_criteria').notNull().default('[]'),
    // Sprint 4
    phaseId: integer('phase_id').references(() => phases.id),
    /** Set by anyone, cleared only by a person (core/trusted). */
    requiresReview: integer('requires_review', { mode: 'boolean' }).notNull().default(false),
    /** Evidence from earlier rounds does not count toward the completion gate. */
    evidenceRound: integer('evidence_round').notNull().default(1),
    createdBy: text('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  // tasks_board (v1.0): the board reads each column newest first, a page at a time.
  (t) => [index('tasks_status').on(t.projectId, t.status), index('tasks_phase').on(t.phaseId), index('tasks_board').on(t.projectId, t.status, t.updatedAt)],
);

export const questions = sqliteTable(
  'questions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    text: text('text').notNull(),
    status: text('status', { enum: QUESTION_STATUSES }).notNull(),
    blocking: integer('blocking', { mode: 'boolean' }).notNull().default(false),
    taskId: integer('task_id').references(() => tasks.id),
    answer: text('answer'),
    createdBy: text('created_by').notNull(),
    answeredBy: text('answered_by'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('questions_status').on(t.projectId, t.status)],
);

// ---------------------------------------------------------------------------
// Sprint 3 — MCP + Context
// ---------------------------------------------------------------------------

/** Notes one agent session leaves for the next one: routine progress, auto-captured, no approval. */
export const handoffNotes = sqliteTable(
  'handoff_notes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    taskId: integer('task_id').references(() => tasks.id),
    text: text('text').notNull(),
    author: text('author').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('handoff_notes_task').on(t.projectId, t.taskId, t.id)],
);

// ---------------------------------------------------------------------------
// Sprint 4 — Execution + Validation
// ---------------------------------------------------------------------------

/** Ordered groups of tasks. Changing them is a human-only action (core/trusted). */
export const phases = sqliteTable(
  'phases',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    name: text('name').notNull(),
    description: text('description'),
    /** 1-based, contiguous within a project. */
    position: integer('position').notNull(),
    requiresReview: integer('requires_review', { mode: 'boolean' }).notNull().default(false),
    createdBy: text('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    // v1.0: imported plans
    /** Identity from an import, e.g. "F44". */
    key: text('key'),
    /** Stated state; null means it is derived from the tasks. */
    state: text('state', { enum: PHASE_STATES }),
    stateNote: text('state_note'),
  },
  (t) => [index('phases_position').on(t.projectId, t.position)],
);

/** "task_id depends on depends_on_id". Acyclic, enforced in core inside the write transaction. */
export const taskDependencies = sqliteTable(
  'task_dependencies',
  {
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id),
    dependsOnId: integer('depends_on_id')
      .notNull()
      .references(() => tasks.id),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.dependsOnId] }), index('task_dependencies_depends_on').on(t.dependsOnId)],
);

/** Append-only attestations recorded by agents or people. ProjectBrain never runs anything to verify them. */
export const taskEvidence = sqliteTable(
  'task_evidence',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id),
    round: integer('round').notNull(),
    kind: text('kind', { enum: EVIDENCE_KINDS }).notNull(),
    summary: text('summary').notNull(),
    details: text('details'),
    /** JSON array of 1-based criteria indices, or null for all criteria. */
    criteria: text('criteria'),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('task_evidence_task').on(t.taskId, t.round)],
);

// ---------------------------------------------------------------------------
// Sprint 6 — linked projects (read-only sharing of decisions and rules)
// ---------------------------------------------------------------------------

export const projectLinks = sqliteTable(
  'project_links',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    /** uid of the linked project; it is found through the local registry. */
    linkedUid: text('linked_uid').notNull(),
    /** Name at the time of linking, shown when the linked project cannot be found. */
    linkedName: text('linked_name').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('project_links_unique').on(t.projectId, t.linkedUid)],
);

// ---------------------------------------------------------------------------
// Sprint 7 — token savings: one row per context delivered to an agent
// ---------------------------------------------------------------------------

export const contextDeliveries = sqliteTable(
  'context_deliveries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    actor: text('actor').notNull(),
    taskRef: text('task_ref'),
    /** Estimated tokens of the context the agent received. */
    deliveredTokens: integer('delivered_tokens').notNull(),
    /** Estimated tokens of reading the same information from its source files instead. */
    equivalentTokens: integer('equivalent_tokens').notNull(),
    sourceFiles: integer('source_files').notNull(),
    createdAt: text('created_at').notNull(),
    /** 'context' (pb_get_context), 'brief' (the session-start hook's short text) or 'answers' (all other tool answers of an agent in one day). */
    kind: text('kind').notNull().default('context'),
    /** Version of the savings measurement; totals count only the current one (1 overcounted). */
    method: integer('method').notNull().default(1),
  },
  (t) => [index('context_deliveries_project').on(t.projectId, t.id)],
);

// ---------------------------------------------------------------------------
// v1.0 — importing an existing project's plan
// ---------------------------------------------------------------------------

/** A package of phases, tasks, decisions and questions an agent read from the project's files. */
export const imports = sqliteTable(
  'imports',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    title: text('title').notNull(),
    /** Canonical JSON: the validated package and the hash of each source file it cites. */
    payload: text('payload').notNull(),
    status: text('status', { enum: IMPORT_STATUSES }).notNull(),
    proposedBy: text('proposed_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull(),
    appliedAt: text('applied_at'),
  },
  (t) => [index('imports_project').on(t.projectId, t.id)],
);

/** What an applied import wrote, by key, so a later import updates instead of duplicating. */
export const importItems = sqliteTable(
  'import_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    importId: integer('import_id')
      .notNull()
      .references(() => imports.id),
    /** phase, task, decision or question. */
    kind: text('kind', { enum: ['phase', 'task', 'decision', 'question'] }).notNull(),
    itemKey: text('item_key').notNull(),
    targetId: integer('target_id').notNull(),
    sourcePath: text('source_path'),
    sha256AtCapture: text('sha256_at_capture'),
    /** Key of the imported phase a task, decision or question belongs to. */
    phaseKey: text('phase_key'),
  },
  (t) => [uniqueIndex('import_items_key').on(t.projectId, t.kind, t.itemKey), index('import_items_target').on(t.kind, t.targetId)],
);
