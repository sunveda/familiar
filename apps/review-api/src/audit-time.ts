import { fullFormats } from 'ajv-formats/dist/formats.js';

const dateTime = fullFormats['date-time'] as { validate: (value: string) => boolean };

export function isAuditTime(value: string): boolean {
  // ajv-formats checks the UTC minute for a leap second, but its fallback
  // can also accept an out-of-range local hour or minute after offset conversion.
  return (
    dateTime.validate(value) && Number(value.slice(11, 13)) < 24 && Number(value.slice(14, 16)) < 60
  );
}
