export function recordedPosition(id: string, timestamp: string) {
  // The schema already validated the date and clock fields. Convert just the
  // local minute to UTC so that second 60 stays between :59 and the next :00.
  const midnight = Date.parse(timestamp.slice(0, 10) + 'T00:00:00Z') / 60_000;
  const localMinute =
    midnight + Number(timestamp.slice(11, 13)) * 60 + Number(timestamp.slice(14, 16));
  const zone = /([+-])(\d{2})(?::?(\d{2}))?$/.exec(timestamp);
  const offset = zone
    ? (zone[1] === '-' ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3] ?? 0))
    : 0;
  // Omitted fractional places and trailing zeroes have equal value. Compare the
  // significant digits as text so precision does not depend on a float or Date.
  const fraction = /\.(\d*[1-9])/.exec(timestamp)?.[1] ?? '';
  return { id, utcMinute: localMinute - offset, second: Number(timestamp.slice(17, 19)), fraction };
}

export type RecordedPosition = ReturnType<typeof recordedPosition>;

function newestInstant(a: RecordedPosition, b: RecordedPosition): number {
  const time = b.utcMinute - a.utcMinute || b.second - a.second;
  if (time !== 0) return time;
  if (a.fraction !== b.fraction) return a.fraction > b.fraction ? -1 : 1;
  return 0;
}

// A change of time direction never reverses the job ID tie-break.
function compareId(a: RecordedPosition, b: RecordedPosition) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function compareNewestFirst(a: RecordedPosition, b: RecordedPosition): number {
  return newestInstant(a, b) || compareId(a, b);
}

export function compareOldestFirst(a: RecordedPosition, b: RecordedPosition): number {
  return newestInstant(b, a) || compareId(a, b);
}

/** Both timestamps must have passed clock and date validation. */
export function sameRecordedInstant(a: string, b: string): boolean {
  return a === b || compareNewestFirst(recordedPosition('', a), recordedPosition('', b)) === 0;
}
