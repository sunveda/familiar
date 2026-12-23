import { fullFormats } from 'ajv-formats/dist/formats.js';
import { hasValidLocalClock } from '../../../packages/shared/src/local-clock';

const dateTime = fullFormats['date-time'] as { validate: (value: string) => boolean };

export function isAuditTime(value: string): boolean {
  return dateTime.validate(value) && hasValidLocalClock(value);
}

export {
  recordedPosition,
  sameRecordedInstant,
  compareNewestFirst,
  type RecordedPosition,
} from '../../../packages/shared/src/recorded-position';
