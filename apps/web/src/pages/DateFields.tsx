import { useId, useRef } from 'react';
import { recordedPosition } from '../../../../packages/shared/src/recorded-position';
import { useI18n } from '../i18n';

export type DateRange = { from: string; through: string };

export function utcWindow(dates?: DateRange | null) {
  const from = dates?.from ? Date.parse(dates.from + 'T00:00:00Z') / 60000 : -Infinity;
  const until = dates?.through ? Date.parse(dates.through + 'T00:00:00Z') / 60000 + 1440 : Infinity;
  const active = !!(dates?.from || dates?.through);
  const invalid = !(from < until);
  return {
    active,
    invalid,
    includes(id: string, timestamp: string) {
      if (!active) return true;
      if (invalid) return false;
      // Use the history ordering for offsets, leap seconds and sub-millisecond timestamps.
      const { utcMinute } = recordedPosition(id, timestamp);
      return from <= utcMinute && utcMinute < until;
    },
  };
}

const dateLabels = {
  approved: ['approved.from', 'approved.through'],
  updated: ['review.updatedFrom', 'review.updatedThrough'],
  requested: ['review.requestedFrom', 'review.requestedThrough'],
} as const;

export function DateFields({
  dates,
  invalidRange,
  update,
  kind,
}: {
  dates: DateRange;
  invalidRange: boolean;
  update: (fields: Partial<DateRange>) => void;
  kind: 'approved' | 'updated' | 'requested';
}) {
  const { t } = useI18n();
  const fromInput = useRef<HTMLInputElement>(null);
  const message = useId();
  return (
    <>
      <div className="row">
        <label>
          {t(dateLabels[kind][0])}
          <input
            ref={fromInput}
            type="date"
            max="9999-12-31"
            autoComplete="off"
            value={dates.from}
            aria-invalid={invalidRange}
            aria-describedby={invalidRange ? message : undefined}
            onChange={(event) => update({ from: event.target.value })}
          />
        </label>
        <label>
          {t(dateLabels[kind][1])}
          <input
            type="date"
            max="9999-12-31"
            autoComplete="off"
            value={dates.through}
            aria-invalid={invalidRange}
            aria-describedby={invalidRange ? message : undefined}
            onChange={(event) => update({ through: event.target.value })}
          />
        </label>
      </div>
      {(dates.from || dates.through) && (
        <button
          type="button"
          onClick={() => {
            update({ from: '', through: '' });
            fromInput.current?.focus();
          }}
        >
          {t('dates.clear')}
        </button>
      )}
      {invalidRange && (
        <p className="err" role="alert" id={message}>
          {t('dates.invalidRange')}
        </p>
      )}
    </>
  );
}
