/** Accepting a database that came from somewhere else: a person's decision, confirmed on a terminal. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { msg, PbError } from '@projectbrain/shared';
import { DB_FILE, PB_DIR } from '../context.js';
import { acceptDatabase } from '../known-projects.js';
import { assertConfirmation, type HumanConfirmation } from './confirmation.js';

/**
 * From now on the database in `root` opens like one created here, with its rules and decisions.
 * `shownDigest` is the digest `foreignProject` returned with the content the person read; if the
 * files changed since, nothing is accepted.
 */
export function trustProject(root: string, confirmation: HumanConfirmation, shownDigest: string): void {
  assertConfirmation(confirmation);
  if (!existsSync(join(root, PB_DIR, DB_FILE))) throw new PbError('NOT_INITIALIZED', msg('no ProjectBrain project found in {dir} or its parents; run "projectbrain init"', { dir: root }));
  acceptDatabase(root, shownDigest);
}
