// Evaluate one P0/P1 demand using authoritative epoch milliseconds and a known observation time.
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const instant = z.int().min(-8_640_000_000_000_000).max(8_640_000_000_000_000);
const observation = z.strictObject({
  severity: z.enum(['P0', 'P1']),
  receivedAt: instant.nullable(),
  observedAt: instant,
  firstAssignment: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('unknown') }),
    z.strictObject({ state: z.literal('unassigned') }),
    z.strictObject({ state: z.literal('assigned'), at: instant }),
  ]),
});

export function assignmentWindow(input: unknown) {
  const { severity, receivedAt, observedAt, firstAssignment } = observation.parse(input);
  if (receivedAt === null || receivedAt > observedAt || firstAssignment.state === 'unknown') {
    return 'insufficient_evidence';
  }
  const limit = (severity === 'P0' ? 30 : 240) * 60_000;
  if (firstAssignment.state === 'unassigned') {
    return observedAt - receivedAt > limit ? 'breached' : 'pending';
  }
  if (firstAssignment.at < receivedAt || firstAssignment.at > observedAt) return 'insufficient_evidence';
  return firstAssignment.at - receivedAt <= limit ? 'met' : 'breached';
}

if (import.meta.main) {
  try {
    const result = assignmentWindow(JSON.parse(readFileSync(0, 'utf8')));
    console.log(result);
    process.exitCode = { met: 0, breached: 1, insufficient_evidence: 2, pending: 3 }[result];
  } catch {
    console.error('Expected severity, receivedAt, observedAt and firstAssignment on stdin.');
    process.exitCode = 64;
  }
}
