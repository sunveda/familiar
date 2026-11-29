import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { AuthContext } from '../../../packages/shared/src/index';

/** Scope a retry to the resource type and current guardian. Null means the key is invalid. */
export function requestResourceId(
  prefix: 'grant' | 'enrollment' | 'convert',
  req: IncomingMessage,
  ctx: AuthContext,
  requireKey = false,
): string | null {
  const keys = req.headersDistinct['idempotency-key'];
  if (!keys) return requireKey ? null : prefix + '_' + randomUUID();
  const [key] = keys;
  if (keys.length !== 1 || !key || key.length > 128) return null;
  return (
    prefix +
    '_' +
    createHash('sha256')
      .update(JSON.stringify([ctx.familyId, ctx.guardianId, key]))
      .digest('hex')
  );
}
