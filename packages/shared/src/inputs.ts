import { z } from 'zod';
import { EVIDENCE_KINDS, MEMORY_KINDS, PHASE_STATES, RULE_SEVERITIES } from './enums.js';
import { PbError } from './errors.js';
import { msg } from './messages.js';

/** Parses untrusted input or throws a VALIDATION PbError listing every problem. */
export function parseInput<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const problems = result.error.issues.map((i) => (i.path.length > 0 ? `${i.path.join('.')}: ${i.message}` : i.message));
  throw new PbError('VALIDATION', msg('invalid input: {problems}', { problems: problems.join('; ') }), { problems });
}

/**
 * Inputs that cross a trust boundary (CLI arguments now, MCP tool calls later).
 * Core services parse with these schemas before touching the database.
 */

/**
 * Characters that can make a screen show something other than the stored text: control characters
 * (except tab and line feed), DEL and C1 controls, direction embeddings, overrides and isolates,
 * zero-width spaces and word joiners, the byte-order mark and Unicode tag characters. Joiners
 * (U+200C, U+200D) and direction marks (U+200E, U+200F, U+061C) stay: real scripts need them.
 */
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;

/** Text people and agents write: line breaks become "\n", invisible characters are dropped. */
export function cleanText(value: string): string {
  return value.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(INVISIBLE, '');
}

const text = (max: number) => z.string().transform(cleanText).pipe(z.string().trim().min(1).max(max));
const id = z.number().int().positive();

/** Who performed an action, e.g. "cli:user", "agent:claude-code", "discovery". */
export const ActorSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*(:[A-Za-z0-9._-]+)?$/, 'actor must look like "cli:user" or "agent:name"');
export type Actor = z.infer<typeof ActorSchema>;

export const ProposeDecisionInput = z.object({
  title: text(200),
  decision: text(5000),
  context: text(5000).optional(),
  consequences: text(5000).optional(),
  supersedes: id.optional(),
});
export type ProposeDecisionInput = z.infer<typeof ProposeDecisionInput>;

export const ProposeRuleInput = z.object({
  text: text(2000),
  severity: z.enum(RULE_SEVERITIES).default('mandatory'),
  scope: text(500).optional(),
});
export type ProposeRuleInput = z.infer<typeof ProposeRuleInput>;

export const ProposeMemoryInput = z.object({
  kind: z.enum(MEMORY_KINDS),
  summary: text(1000),
  key: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9._:@/-]{0,199}$/i, 'key may use letters, digits and . _ : @ / -')
    .optional(),
  /** Repository-relative file that backs this entry; it is hashed so later changes mark the entry stale. */
  sourcePath: text(500).optional(),
});
export type ProposeMemoryInput = z.infer<typeof ProposeMemoryInput>;

export const AddTaskInput = z.object({
  title: text(200),
  description: text(10000).optional(),
  acceptanceCriteria: z.array(text(1000)).max(50).default([]),
  status: z.enum(['backlog', 'ready']).default('backlog'),
  phaseId: id.optional(),
  dependsOn: z.array(id).max(50).default([]),
  /** Only `true` is accepted here: clearing a review requirement is a human-only action. */
  requiresReview: z.literal(true).optional(),
});
export type AddTaskInput = z.infer<typeof AddTaskInput>;

export const UpdateTaskInput = z
  .object({
    title: text(200).optional(),
    description: text(10000).optional(),
    acceptanceCriteria: z.array(text(1000)).max(50).optional(),
    /** A phase id, or null to take the task out of its phase. */
    phaseId: id.nullable().optional(),
    requiresReview: z.literal(true).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'nothing to update');
export type UpdateTaskInput = z.infer<typeof UpdateTaskInput>;

export const AddQuestionInput = z.object({
  text: text(2000),
  blocking: z.boolean().default(false),
  taskId: id.optional(),
});
export type AddQuestionInput = z.infer<typeof AddQuestionInput>;

export const AnswerQuestionInput = z.object({
  answer: text(5000),
});
export type AnswerQuestionInput = z.infer<typeof AnswerQuestionInput>;

export const RejectInput = z.object({
  reason: text(2000),
});
export type RejectInput = z.infer<typeof RejectInput>;

export const ExpectedVersion = z.number().int().nonnegative();

// ---------------------------------------------------------------------------
// Sprint 3 — context and search
// ---------------------------------------------------------------------------

export const CONTEXT_SECTIONS = ['rules', 'task', 'blockers', 'decisions', 'linked', 'handoff', 'questions', 'memory', 'stack'] as const;
export type ContextSection = (typeof CONTEXT_SECTIONS)[number];

export const GetContextInput = z.object({
  taskId: id.optional(),
  maxTokens: z.number().int().min(256).max(100_000).default(4000),
  /** Optional sections to include; mandatory rules and the task are always included. */
  sections: z.array(z.enum(CONTEXT_SECTIONS)).min(1).optional(),
});
export type GetContextInput = z.input<typeof GetContextInput>;

export const SEARCH_TYPES = ['memory', 'decision', 'rule', 'task', 'question', 'handoff'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export const SearchInput = z.object({
  query: text(500),
  types: z.array(z.enum(SEARCH_TYPES)).min(1).optional(),
  /** Include superseded, archived, rejected entries and closed questions. */
  includeInactive: z.boolean().default(false),
  limit: z.number().int().min(1).max(50).default(10),
});
export type SearchInput = z.input<typeof SearchInput>;

export const AddHandoffInput = z.object({
  text: text(5000),
  taskId: id.optional(),
});
export type AddHandoffInput = z.infer<typeof AddHandoffInput>;

// ---------------------------------------------------------------------------
// Sprint 4 — phases, dependencies, evidence
// ---------------------------------------------------------------------------

export const AddPhaseInput = z.object({
  name: text(120),
  description: text(5000).optional(),
  requiresReview: z.boolean().default(false),
  /** 1-based position; default: after the last phase. */
  position: z.number().int().min(1).optional(),
});
export type AddPhaseInput = z.input<typeof AddPhaseInput>;

export const EditPhaseInput = z
  .object({
    name: text(120).optional(),
    description: text(5000).optional(),
    requiresReview: z.boolean().optional(),
    position: z.number().int().min(1).optional(),
    /** The stated state; null goes back to deriving it from the tasks (v1.0). */
    state: z.enum(PHASE_STATES).nullable().optional(),
    stateNote: text(2000).nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'nothing to change');
export type EditPhaseInput = z.input<typeof EditPhaseInput>;

export const EvidenceInput = z.object({
  kind: z.enum(EVIDENCE_KINDS),
  summary: text(500),
  details: text(20_000).optional(),
  /** 1-based acceptance criteria this evidence covers; omitted means all of them. */
  criteria: z.array(z.number().int().min(1)).min(1).max(50).optional(),
});
export type EvidenceInput = z.input<typeof EvidenceInput>;

export const ExportInput = z.object({
  includeEvents: z.boolean().default(false),
});
export type ExportInput = z.input<typeof ExportInput>;

// ---------------------------------------------------------------------------
// v1.0 — importing an existing project's plan
// ---------------------------------------------------------------------------

/** Stable identity of an imported item, such as "F44" or "F44/decision-2"; re-imports match on it. */
export const ImportKey = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:#/-]{0,119}$/, 'key may use letters, digits and . _ : # / - (at most 120)');

const sourcePath = text(500);

export const ImportTask = z.object({
  /** Unique within its phase; defaults to the title. */
  key: ImportKey.optional(),
  title: text(300),
  description: text(10_000).optional(),
  /** in_review is left out: a review needs its own request. */
  status: z.enum(['backlog', 'ready', 'in_progress', 'blocked', 'done']).default('backlog'),
});
export type ImportTask = z.input<typeof ImportTask>;

export const ImportPhase = z.object({
  key: ImportKey,
  name: text(200),
  /** Goal, outcome and open ends, as the plan says them. */
  description: text(20_000).optional(),
  state: z.enum(PHASE_STATES),
  /** What the phase waits for, or why it is on hold. */
  stateNote: text(2000).optional(),
  source: sourcePath.optional(),
  tasks: z.array(ImportTask).max(500).default([]),
});
export type ImportPhase = z.input<typeof ImportPhase>;

export const ImportDecision = z.object({
  key: ImportKey,
  title: text(200),
  decision: text(5000),
  context: text(5000).optional(),
  /** Key of the phase it belongs to, in this package. */
  phase: ImportKey.optional(),
  source: sourcePath.optional(),
});
export type ImportDecision = z.input<typeof ImportDecision>;

export const ImportQuestion = z.object({
  key: ImportKey,
  text: text(2000),
  /** Present when the plan already records the answer. */
  answer: text(5000).optional(),
  blocking: z.boolean().default(false),
  phase: ImportKey.optional(),
  source: sourcePath.optional(),
});
export type ImportQuestion = z.input<typeof ImportQuestion>;

/**
 * What an agent read from a project's own plan files. Nothing in it is active until a person
 * approves the whole package; then it is written in one transaction.
 */
export const ImportPackageInput = z
  .object({
    title: text(200),
    phases: z.array(ImportPhase).max(2000).default([]),
    decisions: z.array(ImportDecision).max(5000).default([]),
    questions: z.array(ImportQuestion).max(5000).default([]),
  })
  .superRefine((pkg, ctx) => {
    const dup = (kind: string, keys: string[]) => {
      const seen = new Set<string>();
      for (const k of keys) {
        if (seen.has(k)) ctx.addIssue({ code: 'custom', path: [kind], message: `duplicate key "${k}"` });
        seen.add(k);
      }
    };
    dup('phases', pkg.phases.map((p) => p.key));
    dup('decisions', pkg.decisions.map((d) => d.key));
    dup('questions', pkg.questions.map((q) => q.key));
    pkg.phases.forEach((p, i) => dup(`phases.${i}.tasks`, p.tasks.map((t) => t.key ?? t.title)));
    const phases = new Set(pkg.phases.map((p) => p.key));
    for (const [kind, list] of [['decisions', pkg.decisions], ['questions', pkg.questions]] as const) {
      list.forEach((item, i) => {
        if (item.phase !== undefined && !phases.has(item.phase)) ctx.addIssue({ code: 'custom', path: [kind, i, 'phase'], message: `no phase "${item.phase}" in this package` });
      });
    }
    const items = pkg.phases.length + pkg.phases.reduce((n, p) => n + p.tasks.length, 0) + pkg.decisions.length + pkg.questions.length;
    if (items === 0) ctx.addIssue({ code: 'custom', path: [], message: 'the package is empty' });
    if (items > 20_000) ctx.addIssue({ code: 'custom', path: [], message: 'the package has more than 20000 items; split it' });
  });
export type ImportPackageInput = z.input<typeof ImportPackageInput>;
export type ImportPackage = z.output<typeof ImportPackageInput>;

/**
 * An agent reporting one phase after the plan was imported: a new phase, or a new state for a
 * known key. It becomes a one-phase import package, so it changes nothing until a person
 * approves it. Fields left out keep what the phase already has.
 */
export const PhaseReportInput = z.object({
  key: ImportKey,
  /** Required for a key ProjectBrain does not know yet. */
  name: text(200).optional(),
  state: z.enum(PHASE_STATES),
  stateNote: text(2000).optional(),
  description: text(20_000).optional(),
  source: sourcePath.optional(),
  tasks: z.array(ImportTask).max(500).default([]),
});
export type PhaseReportInput = z.input<typeof PhaseReportInput>;
