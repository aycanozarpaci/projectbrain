import { writeTransaction } from '@projectbrain/db';
import type { ProjectContext } from './context.js';

/** Runs several changes as one: when any of them is refused, none of them is kept. */
export const atomically = <T>(ctx: ProjectContext, fn: () => T): T => writeTransaction(ctx.db, () => fn());
