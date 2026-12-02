import type { ClientSession } from 'mongoose';
import { z } from 'zod';
import { objectIdSchema } from '@khat/contracts';
import { appendAudit, type ServiceClient } from '@khat/platform';
import type { IdentityDb } from '../db.js';
import type { UserDocument } from '../models.js';
import { issueAccessToken, type AuthRuntime } from '../security.js';
import { userView } from '../views.js';

export const idParams = z.object({ id: objectIdSchema });

export type Runtime = AuthRuntime & {
  db: IdentityDb;
  notifications?: ServiceClient;
};

export function sessionOptions(session: ClientSession | null): { session?: ClientSession } {
  return session ? { session } : {};
}

export async function audit(
  runtime: Runtime,
  input: {
    actorId: string | null;
    actorType?: 'USER' | 'SYSTEM' | 'SERVICE';
    action: string;
    resourceType: string;
    resourceId: string;
    before?: unknown;
    after?: unknown;
    reason?: string | null;
  },
  session: ClientSession | null,
): Promise<void> {
  await appendAudit(
    runtime.db.audit,
    {
      actorId: input.actorId,
      actorType: input.actorType ?? 'USER',
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      before: input.before,
      after: input.after,
      reason: input.reason ?? null,
    },
    session,
  );
}

export async function hydrateUser(runtime: Runtime, user: UserDocument) {
  const stations = await runtime.db.models.Station.find({
    _id: { $in: user.stationIds },
  }).lean();
  return userView(user, stations as never[]);
}

export async function authResponse(runtime: Runtime, user: UserDocument, sessionId: string) {
  const access = issueAccessToken(runtime, user, sessionId);
  return {
    accessToken: access.token,
    tokenType: 'Bearer' as const,
    expiresInSeconds: access.expiresInSeconds,
    user: await hydrateUser(runtime, user),
  };
}
