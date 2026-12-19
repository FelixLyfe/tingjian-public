import { expect, test } from 'vitest';
import samples from '../shared/demo.json';
import { findings } from '../shared/trace';
import { analyzeTrace } from '../shared/trace-analysis';
import { sampleFiles } from '../shared/trace-sample';

const feedback = (content: string) => ({ content, category: '' });

test.each([
  ['demo-001', 'saveDraft.ts', '!navigator.onLine', '离线'],
  ['demo-005', 'printTable.ts', 'pdf.drawRow', '行高'],
  ['demo-007', 'resolveConflict.ts', 'overwrite: true', '409'],
  ['demo-009', 'loadPreview.ts', 'await image.decode', '解码'],
])('%s points to the implementation, with a hypothesis tied to the shown behavior', (id, name, anchor, behavior) => {
  const row = samples.find((s) => s.recordId === id)!;
  const result = findings.parse(analyzeTrace(row, sampleFiles, ''));
  const [e] = result.evidence;
  expect(e.path.endsWith(name)).toBe(true);
  expect(e.snippet).toContain(anchor);
  expect(e.matchedLines.map((n) => e.snippet.split('\n')[n - e.start]).join('\n')).toContain(anchor);
  expect(e.reason).toMatch(/L\d+/);
  expect(result.hypothesis).toContain(behavior);
  const file = sampleFiles.find((f) => f.path === e.path)!;
  expect(
    file.content
      .split('\n')
      .slice(e.start - 1, e.end)
      .join('\n'),
  ).toBe(e.snippet);
  expect(analyzeTrace(row, [], '').evidence).toEqual([]);
});

test('a corrected implementation cannot inherit the offline early-return diagnosis', () => {
  const patched = sampleFiles.map((f) => ({
    ...f,
    content: f.content.replace('return;', 'return saveLocally(id, text);'),
  }));
  const result = analyzeTrace(samples[0], patched, 'saveDraft');
  expect(result.evidence[0].snippet).toContain('saveLocally');
  expect(result.hypothesis).not.toContain('未联网的修改');
});

test('an unrelated domain is traced from its literal error and a visible guard condition', () => {
  const file = {
    path: 'services/inventory/allocate.ts',
    content: [
      '// warehouse',
      '',
      'function allocate(available: number, quantity: number) {',
      '  if (quantity > available) {',
      '    throw new Error("可用库存不足");',
      '  }',
      '  return available - quantity;',
      '}',
    ].join('\r\n'),
  };
  const result = analyzeTrace(feedback('补货后再次领用仍提示“可用库存不足”'), [file], '');
  expect(result.hypothesis).toContain('quantity > available');
  expect(result.hypothesis).toContain('抛出异常');
  expect(result.suggestion).toContain('quantity > available');
  expect(result.verification).toContain('不成立');
  expect(result.evidence[0]).toMatchObject({
    path: file.path,
    start: 3,
    end: 8,
    snippet: file.content.split('\r\n').slice(2).join('\n'),
  });
});

test('explicit identifiers and error codes narrow the search to the correct function', () => {
  const files = [
    { path: 'transport.go', content: 'func shipParcel() { return }' },
    { path: 'settlement.py', content: 'def validate_amount():\n    raise ValueError("AMOUNT_INVALID")' },
  ];
  const row = feedback('处理失败');
  expect(analyzeTrace(row, files, 'shipParcel').evidence.map((e) => e.path)).toEqual(['transport.go']);
  expect(analyzeTrace(row, files, 'settlement.py').evidence.map((e) => e.path)).toEqual(['settlement.py']);
  expect(analyzeTrace(feedback('金额异常，报错 AMOUNT_INVALID'), files, '').evidence[0].path).toBe('settlement.py');
});

test('weak terms, comments and unrelated code do not support a conclusion', () => {
  const result = analyzeTrace(
    feedback('上传 error 失败，提示“文件没有找到”'),
    [
      { path: 'sample.ts', content: '/*\n文件没有找到\n*/\n// 文件没有找到\nexport const error = null;' },
      { path: 'rest.ts', content: 'const upload = () => false;' },
    ],
    '',
  );
  expect(result.evidence).toEqual([]);
  expect(result.hypothesis).toContain('尚不明确');
  expect(analyzeTrace(samples[5], sampleFiles, '').evidence).toEqual([]);
});

test('evidence is deterministic, bounded and always verbatim even next to oversized lines', () => {
  const files = ['z', 'c', 'b', 'a'].map((name) => ({
    path: name + '.ts',
    content: ['x'.repeat(1600), 'function queueJob() {', ...Array(14).fill('  doWork();'), '}'].join('\n'),
  }));
  const run = () => findings.parse(analyzeTrace(feedback('队列偶尔没有输出'), files, 'queueJob'));
  const result = run();
  files.reverse();
  expect(run()).toEqual(result);
  expect(result.evidence).toHaveLength(3);
  for (const item of result.evidence) {
    expect(item.end - item.start).toBeLessThan(10);
    expect(item.snippet.length).toBeLessThanOrEqual(1500);
    expect(item.snippet).toBe(
      files[0].content
        .split('\n')
        .slice(item.start - 1, item.end)
        .join('\n'),
    );
  }
});
