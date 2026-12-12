import type { FeedbackInput } from '../shared/contracts.js';
import { readFile, stat } from 'node:fs/promises';
import { z } from 'zod';

export interface Source {
  mode: 'synthetic' | 'snapshot' | 'api';
  expiresAt?: number;
  revisionOrder?: 'monotonic-time';
  read(): AsyncIterable<unknown>;
}
export const syntheticSource: Source = {
  mode: 'synthetic',
  async *read() {
    yield {
      recordId: 'example-form-validation', kind: 'complaint', category: '其他', sourceStatus: 'CLOSED',
      content: '提交表单后没有说明校验失败的原因，希望提供具体修改提示。',
      occurredAt: Date.UTC(2026, 8, 10, 1), updatedAt: Date.UTC(2026, 8, 10, 1),
    } satisfies FeedbackInput;
  },
};

const pageInfo = z.object({ pageNum: z.number().int().positive(), pageSize: z.number().int().positive().max(5000),
  pages: z.number().int().positive().max(1000), total: z.number().int().nonnegative().max(100000), isLastPage: z.boolean() });

const snapshotPage = z.strictObject({
  pageInfo,
  records: z.array(z.unknown()).max(5000),
});

export function snapshotSource(files: string[], expiresAt?: number): Source {
  if (!files.length || files.length > 1000) throw new Error('Invalid snapshot configuration');
  return {
    mode: 'snapshot', expiresAt,
    async *read() {
      const seen = new Set<number>();
      let first: z.infer<typeof pageInfo> | undefined;
      let count = 0;
      for (const filename of files) {
        if (expiresAt !== undefined && Date.now() >= expiresAt) throw new Error('Snapshot permission expired');
        if ((await stat(filename)).size > 2_000_000) throw new Error('Snapshot exceeds input limit');
        const { pageInfo: info, records } = snapshotPage.parse(JSON.parse(await readFile(filename, 'utf8')));
        first ??= info;
        if (info.pageNum > info.pages || info.isLastPage !== (info.pageNum === info.pages) || records.length > info.pageSize) {
          throw new Error('Invalid pagination');
        }
        if (seen.has(info.pageNum) || first.pages !== info.pages || first.total !== info.total || first.pageSize !== info.pageSize) {
          throw new Error('Inconsistent pagination');
        }
        seen.add(info.pageNum);
        count += records.length;
        // Validate each record during sync so a malformed row cannot discard its neighbors.
        yield* records;
      }
      if (seen.size !== first?.pages || count !== first.total) throw new Error('Incomplete snapshot');
    },
  };
}

export function configuredSource(): Source {
  if (!process.env.SOURCE_MODE || process.env.SOURCE_MODE === 'synthetic') return syntheticSource;
  if (process.env.SOURCE_MODE !== 'snapshot') throw new Error('Source interface contract is not configured');
  const files = z.array(z.string().min(1)).min(1).parse(JSON.parse(process.env.SNAPSHOT_FILES ?? 'null'));
  const until = Date.parse(process.env.SNAPSHOT_ALLOWED_UNTIL ?? '');
  if (process.env.SNAPSHOT_PRE_REDACTED !== 'true' || !Number.isFinite(until)) throw new Error('Snapshot field scope and retention must be configured');
  return snapshotSource(files, until);
}
