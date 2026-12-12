import { afterEach, expect, test, vi } from 'vitest';
import { configuredSource } from '../server/source.js';

afterEach(() => vi.unstubAllEnvs());

test('an unset source selects synthetic data and an unconfigured live interface refuses startup', () => {
  vi.stubEnv('SOURCE_MODE', undefined);
  expect(configuredSource().mode).toBe('synthetic');
  vi.stubEnv('SOURCE_MODE', 'api');
  expect(configuredSource).toThrow('Source interface contract is not configured');
});

test('snapshot startup requires a file list, a redaction declaration and a retention date', () => {
  vi.stubEnv('SOURCE_MODE', 'snapshot');
  vi.stubEnv('SNAPSHOT_FILES', '["fixture.json"]');
  vi.stubEnv('SNAPSHOT_ALLOWED_UNTIL', '2030-12-01T10:00:00+08:00');
  vi.stubEnv('SNAPSHOT_PRE_REDACTED', undefined);
  expect(configuredSource).toThrow('Snapshot field scope and retention must be configured');
  vi.stubEnv('SNAPSHOT_PRE_REDACTED', 'true');
  expect(configuredSource()).toMatchObject({ mode: 'snapshot', expiresAt: Date.UTC(2030, 11, 1, 2) });
  vi.stubEnv('SNAPSHOT_ALLOWED_UNTIL', 'pending approval');
  expect(configuredSource).toThrow('Snapshot field scope and retention must be configured');
  vi.stubEnv('SNAPSHOT_ALLOWED_UNTIL', '2030-12-01T10:00:00+08:00');
  vi.stubEnv('SNAPSHOT_FILES', '[]');
  expect(configuredSource).toThrow();
});
