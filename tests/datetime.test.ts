import { expect, test } from 'vitest';
import { dateInput, editedTime } from '../src/lib/datetime';

test('editedTime keeps sub-minute precision when the datetime-local value is unchanged', () => {
  const releasedAt = Date.now() - 123_456;
  const displayed = dateInput(releasedAt);
  expect(new Date(displayed).getTime()).toBeLessThanOrEqual(releasedAt);
  expect(editedTime(displayed, releasedAt)).toBe(releasedAt);
  const bumped = new Date(new Date(displayed).getTime() + 60_000);
  const changed = dateInput(bumped.getTime());
  expect(editedTime(changed, releasedAt)).toBe(new Date(changed).getTime());
  expect(editedTime(changed, releasedAt)).not.toBe(releasedAt);
});
