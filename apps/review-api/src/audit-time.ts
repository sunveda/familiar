import { fullFormats } from 'ajv-formats/dist/formats.js';

const dateTime = fullFormats['date-time'] as { validate: (value: string) => boolean };

export function isAuditTime(value: string): boolean {
  return dateTime.validate(value) && Number.isFinite(Date.parse(value));
}
