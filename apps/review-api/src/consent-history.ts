import { consentIsActive, type AuthContext } from '../../../packages/shared/src/index';
import { compareNewestFirst, recordedPosition } from './audit-time';
import type { ReviewStore } from './store';

/** The cursor names a receipt owned by this guardian, even if its status has since changed. */
export function consentHistory(store: ReviewStore, ctx: AuthContext, params: URLSearchParams) {
  const status = params.get('status');
  const cursor = params.get('cursor');
  const limit = params.get('limit') ?? '25';
  if (
    [...params.keys()].some(
      (key) => !['status', 'limit', 'cursor'].includes(key) || params.getAll(key).length > 1,
    ) ||
    !/^(?:[1-9]\d?|100)$/.test(limit) ||
    (status !== null && status !== 'active' && status !== 'withdrawn')
  )
    return { status: 400, body: { error: 'invalid_consent_query' } };

  const receipts = store
    .listGuardianConsents(ctx.familyId, ctx.guardianId)
    .map((receipt) => ({ receipt, ...recordedPosition(receipt.id, receipt.grantedAt) }))
    .sort(compareNewestFirst)
    .map(({ receipt }) => receipt);
  const anchor = cursor === null ? -1 : receipts.findIndex((record) => record.id === cursor);
  if (cursor !== null && anchor === -1)
    return { status: 400, body: { error: 'invalid_consent_cursor' } };
  const page = [];
  const size = Number(limit);
  for (let i = anchor + 1; i < receipts.length; i++) {
    const receipt = receipts[i]!;
    if (status !== null && (status === 'active') !== consentIsActive(receipt)) continue;
    if (page.length === size)
      return { status: 200, body: { consents: page, nextCursor: page[size - 1]!.id } };
    page.push(receipt);
  }
  return { status: 200, body: { consents: page, nextCursor: null } };
}
