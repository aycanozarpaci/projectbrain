import type { ProjectContext } from '../src/context.js';
import { approvalDigest, getApproval } from '../src/queries.js';
import { approve as approveShown, type HumanConfirmation } from '../src/trusted/index.js';

/** A person who reads the request as it is now and approves it at once. */
export function approve(ctx: ProjectContext, id: number, confirmation: HumanConfirmation): ReturnType<typeof approveShown> {
  return approveShown(ctx, id, confirmation, approvalDigest(getApproval(ctx, id)));
}
