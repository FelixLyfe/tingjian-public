import { expect, test } from 'vitest';
import samples from '../examples/demo.json';
import { analysisOutput } from '../shared/analysis';
import { feedbackInput } from '../shared/contracts';
import { containsSensitiveText } from '../server/privacy';

test('demo feedback has unique identifiers, valid suggestions and exact evidence', () => {
  expect(new Set(samples.map(row => row.recordId)).size).toBe(samples.length);
  expect(new Set(samples.map(row => row.content)).size).toBe(samples.length);
  for (const { summary, demands, ...row } of samples) {
    feedbackInput.strict().parse({ ...row, occurredAt: 0, updatedAt: 0, sourceStatus: null });
    analysisOutput.parse({ summary, demands, overflow: false });
    expect(containsSensitiveText(JSON.stringify({ ...row, summary, demands }))).toBe(false);
    for (const demand of demands) expect(row.content).toContain(demand.evidence);
  }
});
