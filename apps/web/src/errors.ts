import { ApiError } from './api/client';
import type { MessageKey } from './i18n/messages';

export function queueRetrySeconds(error: unknown) {
  if (!(error instanceof ApiError) || error.status !== 429 || error.code !== 'family_queue_limit')
    return;
  const seconds = (error.body as { retryAfterSeconds?: unknown } | null)?.retryAfterSeconds;
  if (typeof seconds === 'number' && Number.isInteger(seconds) && seconds >= 1 && seconds <= 60)
    return seconds;
}

/** Map any thrown value to a message key + vars; unknown codes fall back to the generic message. */
export function errorMessage(
  e: unknown,
  t: (k: MessageKey, v?: Record<string, string | number>) => string,
): string {
  if (e instanceof ApiError) {
    if (e.code === 'family_queue_limit') {
      const seconds = queueRetrySeconds(e);
      if (seconds !== undefined) return t('sources.queueLimit', { seconds });
      return t('error.generic', { code: e.code });
    }
    const key = `error.${e.code}` as MessageKey;
    try {
      const msg = t(key);
      if (msg && msg !== key) return msg;
    } catch {
      /* fall through */
    }
    return t('error.generic', { code: e.code });
  }
  return t('error.generic', { code: 'unknown' });
}
