import type { Request, RequestHandler } from 'express';
import type { AccountRepositories, AccountRunner } from '../domain/accountGuards.ts';
import type { AccountPasswordAttempt } from '../domain/accounts.ts';
import { recordActivity } from '../domain/activity.ts';
import {
  type Authentication,
  findActiveSession,
  isActiveAdmin,
  isActiveUser,
  unchangedActive,
} from '../domain/credentials.ts';
import type { User } from '../domain/model.ts';
import type { UsersRepository } from '../domain/ports.ts';
import { clientAddress, getCookie } from '../http/request.ts';
import { forbidden, tooManyAttempts } from '../lib/errors.ts';
import { redactedDiagnostic, silentLogger, type Logger } from '../lib/logger.ts';
import { safeEqual, verifyAgainstDummy, verifyPassword } from '../lib/crypto.ts';
import { passwordCounters, type FailureLimiter } from './rateLimit.ts';

export const SESSION_COOKIE = 'tokkl_session';
export const LEGACY_SESSION_COOKIE = 'tt_session';
const CSRF_HEADER = 'x-tokkl-csrf';
const LEGACY_CSRF_HEADER = 'x-timetrack-csrf';

interface AuthLocals {
  auth: Authentication;
}
declare module 'express-serve-static-core' {
  interface Locals {
    auth: Authentication;
  }
}
type AuthHandler = RequestHandler<Record<string, string>, unknown, unknown, Request['query'], AuthLocals>;

export function hasCsrfHeader(req: Request): boolean {
  return req.headers[CSRF_HEADER] === '1' || req.headers[LEGACY_CSRF_HEADER] === '1';
}
export function requireCsrfHeader(req: Request): void {
  if (!hasCsrfHeader(req)) throw forbidden('Missing CSRF header');
}
export function sessionTokens(req: Request): string[] {
  return [getCookie(req, SESSION_COOKIE), getCookie(req, LEGACY_SESSION_COOKIE)].filter(token => token !== undefined);
}
function decodeBasic(header: string) {
  const match = /^Basic\s+(.+)$/i.exec(header);
  if (!match) return;
  const decoded = Buffer.from(match[1]!, 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 0) return;
  return { username: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}
export function passwordAttempt(limiter: FailureLimiter, email: string, address: string): AccountPasswordAttempt {
  const counters = passwordCounters(email, address);
  return { attempt: check => limiter.attempt(counters, check) };
}
/** Call only through the shared password attempt policy, unknown and disabled accounts included. */
export async function authenticatePassword<R extends AccountRepositories>(
  runner: AccountRunner<R>,
  limiter: FailureLimiter,
  email: string,
  password: string,
  address: string,
): Promise<User | undefined> {
  const seen = await runner.readSnapshot(ctx => ctx.users.findByEmail(email));
  const result = await passwordAttempt(limiter, email, address).attempt(async () => {
    if (!seen) return verifyAgainstDummy(password);
    return (await verifyPassword(password, seen.passwordHash)) && isActiveUser(seen);
  });
  if (result.refused) throw tooManyAttempts('Too many failed login attempts, try again later', result.retryAfter);
  if (!seen || !result.valid) return;
  return runner.readSnapshot(ctx => currentActiveUser(ctx, seen));
}
async function currentActiveUser(ctx: { users: Pick<UsersRepository, 'get'> }, seen: User): Promise<User | undefined> {
  const current = await ctx.users.get(seen.id);
  return unchangedActive(current, seen) ? current : undefined;
}
export function createAuthMiddleware<R extends AccountRepositories>(
  runner: AccountRunner<R>,
  limiter: FailureLimiter,
  { logger = silentLogger }: { logger?: Logger } = {},
) {
  const authenticate = async (req: Request): Promise<Authentication> => {
    const header = req.headers.authorization;
    if (header) {
      const decoded = decodeBasic(header);
      if (!decoded) throw forbidden('Incorrect username and/or password');
      if (decoded.password === 'api_token') {
        const user = await runner.readSnapshot(ctx => ctx.users.findByApiToken(decoded.username));
        if (isActiveUser(user) && safeEqual(user.apiToken, decoded.username)) {
          return { user, credential: { kind: 'api-token', token: decoded.username }, authMethod: 'basic' };
        }
      } else {
        const user = await authenticatePassword(
          runner,
          limiter,
          decoded.username,
          decoded.password,
          clientAddress(req),
        );
        if (user) return { user, credential: { kind: 'password' }, authMethod: 'basic' };
      }
      throw forbidden('Incorrect username and/or password');
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) requireCsrfHeader(req);
    const auth = await runner.readSnapshot(async ctx => {
      for (const token of sessionTokens(req)) {
        const found = await findActiveSession(ctx, token);
        if (found)
          return { user: found.user, credential: { kind: 'session' as const, token }, authMethod: 'session' as const };
      }
    });
    if (!auth) throw forbidden('Incorrect username and/or password');
    return auth;
  };
  /** Bookkeeping only: a failed write is logged and the request goes on. */
  const noteActivity = async (user: User) => {
    try {
      await recordActivity(runner, user);
    } catch (error) {
      logger.warn('Recording account activity failed', { diagnostic: redactedDiagnostic(error) });
    }
  };
  const requireAuth: AuthHandler = async (req, res, next) => {
    res.locals.auth = await authenticate(req);
    await noteActivity(res.locals.auth.user);
    return next();
  };
  const requireAdmin: AuthHandler = (_req, res, next) => {
    if (!res.locals.auth || !isActiveAdmin(res.locals.auth.user)) throw forbidden('Admin access required');
    return next();
  };
  return {
    authenticate,
    requireAuth,
    requireAdmin,
  };
}
export type AuthMiddleware = ReturnType<typeof createAuthMiddleware>;
