import { expect, test } from 'vitest';
import { assignmentWindow } from '../scripts/assignment-window.js';

test.each([['P0', 30], ['P1', 240]] as const)('%s first-assignment window includes its exact deadline', (severity, minutes) => {
  const receivedAt = Date.UTC(2026, 0, 31, 23, 59);
  const due = receivedAt + minutes * 60_000;
  const input = { severity, receivedAt, observedAt: due + 1 };
  expect(assignmentWindow({ ...input, firstAssignment: { state: 'assigned', at: due } })).toBe('met');
  expect(assignmentWindow({ ...input, firstAssignment: { state: 'assigned', at: due + 1 } })).toBe('breached');
  expect(assignmentWindow({ ...input, firstAssignment: { state: 'unassigned' } })).toBe('breached');
  expect(assignmentWindow({ ...input, observedAt: due, firstAssignment: { state: 'unassigned' } })).toBe('pending');
});

test('missing or inconsistent time evidence cannot establish a first-assignment result', () => {
  const input = { severity: 'P0', receivedAt: 100, observedAt: 1000 };
  for (const at of [99, 1001]) {
    expect(assignmentWindow({ ...input, firstAssignment: { state: 'assigned', at } })).toBe('insufficient_evidence');
  }
  expect(assignmentWindow({ ...input, firstAssignment: { state: 'unknown' } })).toBe('insufficient_evidence');
  expect(assignmentWindow({ ...input, receivedAt: null, firstAssignment: { state: 'unassigned' } })).toBe('insufficient_evidence');
  expect(() => assignmentWindow({ ...input, severity: 'P2', firstAssignment: { state: 'unassigned' } })).toThrow();
});
