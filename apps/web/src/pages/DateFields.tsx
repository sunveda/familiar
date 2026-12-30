import { useId, useRef } from 'react';
import { recordedPosition } from '../../../../packages/shared/src/recorded-position';
import { useI18n } from '../i18n';

export type DateRange = { from: string; through: string };

export function utcWindow(dates?: DateRange | null) {
  const from = dates?.from ? Date.parse(dates.from + 'T00:00:00Z') / 60000 : -Infinity;
  const until = dates?.through ? Date.parse(dates.through + 'T00:00:00Z') / 60000 + 1440 : Infinity;
  const active = !!(dates?.from || dates?.through);
  const invalid = !(from < until);
  function position(id: string, timestamp: string) {
    if (!active) return 'inside';
    if (invalid) return 'invalid';
    // Use the history ordering for offsets, leap seconds and sub-millisecond timestamps.
    const { utcMinute } = recordedPosition(id, timestamp);
    if (utcMinute < from) return 'before';
    if (utcMinute >= until) return 'after';
    return 'inside';
  }
  return {
    active,
    invalid,
    position,
    includes(id: string, timestamp: string) {
      return position(id, timestamp) === 'inside';
    },
  };
}

export function recordedUtcDay(timestamp: string) {
  // Parsing the whole timestamp as a Date would reject second 60. Use the
  // same UTC minute as the date filters and retain the full original value.
  const { utcMinute } = recordedPosition('', timestamp);
  return new Date(utcMinute * 60_000).toISOString().split('T')[0]!;
}

export function RecordedTime({ timestamp }: { timestamp: string }) {
  const { t } = useI18n();
  const day = recordedUtcDay(timestamp);
  return (
    <>
      <time dateTime={timestamp}>{timestamp}</time>
      {day !== timestamp.slice(0, 10) && (
        <>
          {' '}
          <small>{t('dates.utcDay', { day })}</small>
        </>
      )}
    </>
  );
}

const dateLabels = {
  activity: ['activity.from', 'activity.through'],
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
  kind: keyof typeof dateLabels;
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
