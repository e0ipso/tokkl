/** Last activity is coarse, so most authenticated requests only read the account row. */
import { now } from '../lib/clock.ts';
import type { AccountRunner } from './accountGuards.ts';
import type { User, UtcInstant } from './model.ts';

export const ACTIVITY_INTERVAL_MS = 5 * 60_000;

const staleBefore = (at: UtcInstant): UtcInstant => new Date(Date.parse(at) - ACTIVITY_INTERVAL_MS).toISOString();

export const activityDue = (user: User, at: UtcInstant): boolean =>
  user.lastActiveAt === null || user.lastActiveAt < staleBefore(at);

/** The conditional update keeps concurrent requests to one write; a deleted account updates no row. */
export async function recordActivity(
  runner: Pick<AccountRunner, 'transaction'>,
  user: User,
  at: UtcInstant = now(),
): Promise<void> {
  if (!activityDue(user, at)) return;
  await runner.transaction(ctx => ctx.users.recordActivity(user.id, at, staleBefore(at)));
}
