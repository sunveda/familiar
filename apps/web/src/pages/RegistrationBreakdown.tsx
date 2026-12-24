import type { ReactNode } from 'react';
import { useI18n } from '../i18n';
import { emptyCounts, matchStatuses } from './source-history';

// Separate totals already describe every combination unless both groups and
// multiple statuses are present. Never retain individual jobs or guardian IDs.
export function RegistrationBreakdown({
  counts,
  renderEntry,
}: {
  counts: typeof emptyCounts;
  renderEntry?: (
    status: (typeof matchStatuses)[number],
    owner: 'mine' | 'others',
    label: string,
  ) => ReactNode;
}) {
  const { t } = useI18n();
  if (
    !counts.mine ||
    !counts.others ||
    !matchStatuses.some((key) => counts[key] > 0 && counts[key] < counts.total)
  )
    return null;
  return (
    <details>
      <summary>{t('sources.byStatusAndGuardian')}</summary>
      {matchStatuses.map((key) => {
        const mine = counts[`mine_${key}`];
        return (['mine', 'others'] as const).map((owner) => {
          const count = owner === 'mine' ? mine : counts[key] - mine;
          if (!count) return null;
          const label = t(owner === 'mine' ? 'sources.mineInStatus' : 'sources.othersInStatus', {
            status: t(`status.${key}`),
            count,
          });
          return renderEntry ? renderEntry(key, owner, label) : <p key={key + owner}>{label}</p>;
        });
      })}
    </details>
  );
}
