// After the date-time format check, enforce local clock bounds independently of
// the UTC conversion that ajv-formats uses to recognize a leap second.
export function hasValidLocalClock(timestamp: string): boolean {
  return Number(timestamp.slice(11, 13)) < 24 && Number(timestamp.slice(14, 16)) < 60;
}
