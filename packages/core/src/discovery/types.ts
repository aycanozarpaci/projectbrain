import type { JsonValue, SourceTracking } from '@projectbrain/shared';
import type { RecordText } from '../record-language.js';

/** One deterministic, source-backed statement produced by a detector. */
export interface Fact {
  /** Stable identity, e.g. "node.frameworks@apps/web". */
  key: string;
  kind: 'fact' | 'observation';
  /** English summary. */
  summary: string;
  /** The summary as a record template, written in the project's record language when stored. */
  text?: RecordText;
  value: JsonValue;
  /** Repository-relative path of the single file that backs the fact. */
  source: string;
}

export interface Detector {
  id: string;
  /** Bump when the facts a detector produces change shape; recorded in provenance. */
  version: number;
  matches(rel: string): boolean;
  tracking(rel: string): SourceTracking;
  /** `content` is empty for presence-only files. Throw to report the file as unparseable. */
  detect(rel: string, content: string): Fact[];
}

export class UnparseableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnparseableError';
  }
}
