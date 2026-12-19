import { afterEach, expect, test, vi } from 'vitest';
import { analyzeWithAgent } from '../server/trace-agent';
import type { TraceSnapshot } from '../shared/trace';

const snapshot: TraceSnapshot = {
  revision: 'synthetic',
  truncated: false,
  files: [
    {
      path: 'stock.ts',
      content: [
        'export function allocate(available: number, n: number) {',
        '  if (n >= available) throw new Error("库存不足");',
        '  return available - n;',
        '}',
        'export function icon() { return showIcon(); }',
        'export function showIcon() { return "Icon"; }',
      ].join('\n'),
    },
    {
      path: 'ui/order.ts',
      content: "import { allocate } from '../stock';\nexport function 下单() { return allocate(2, 2); }",
    },
  ],
};
const search = { tool: 'search', query: '库存不足' };
const read = { tool: 'read', path: 'stock.ts', start: 2, end: 2 };
const final = {
  hypothesis: 'E1 中等于可用量也被拒绝。',
  suggestion: '改为严格大于。',
  verification: '覆盖临界值和超出库存的请求。',
  evidence: [{ id: 'E1', reason: '拒绝了可用量相等的请求。', lines: [2] }],
  calls: ['C1'],
  changes: [],
};

afterEach(() => vi.unstubAllGlobals());
function request(answers: unknown[], repo = snapshot) {
  const contexts: { observations: { tool: string; results: unknown[] }[] }[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const data = JSON.parse(String(init.body));
    const result = answers[contexts.length];
    contexts.push(JSON.parse(data.messages[1].content));
    const message = JSON.stringify({
      choices: [{ delta: { content: JSON.stringify(result) }, finish_reason: 'stop' }],
    });
    return new Response('data: ' + message + '\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  const reserve = vi.fn(async () => {});
  const outcome = analyzeWithAgent(
    {
      DATABASE_URL: 'unused',
      MODEL_ID: 'test',
      MODEL_TERMS_CONFIRMED: 'true',
      MODEL_API_KEY: 'synthetic',
      MODEL_BASE_URL: 'http://127.0.0.1:1',
      MODEL_BILLING_MODE: 'provider_quota',
    },
    'unused',
    repo,
    { id: 'synthetic', recordId: 'test', revision: 1, content: '库存2件，为什么不能买两件？', category: '下单' },
    '',
    new AbortController().signal,
    reserve,
    async () => {},
  );
  return { contexts, outcome, reserve };
}

test('SSE model decides the next batch after inspecting a literal hit, and references a function body', async () => {
  const { outcome, contexts, reserve } = request([
    { tools: [search] },
    { tools: [read, { tool: 'calls', symbol: '下单' }] },
    { final },
  ]);
  const report = await outcome;
  expect(reserve).toHaveBeenCalledTimes(3);
  expect(contexts[1].observations[0].results[0]).toMatchObject({ path: 'stock.ts', line: 2 });
  expect(contexts[2].observations[1].results[0]).toMatchObject({ id: 'E1', start: 2 });
  expect(report.agent?.calls[0]).toMatchObject({ caller: '下单', callee: 'allocate' });
  expect(report.hypothesis).toContain('代码依据 01');
  expect(report.evidence[0].matchedLines).toEqual([2]);
});
test('unrelated functions inside the same file cannot supply call evidence', async () => {
  const { outcome } = request([{ tools: [read, { tool: 'calls', symbol: 'icon' }] }, { final }]);
  await expect(outcome).rejects.toMatchObject({ statusCode: 502 });
});
test.each([
  { tool: 'shell', command: 'invalid' },
  { ...read, path: '../unregistered.ts' },
  { ...read, start: 1, end: 11 },
  { tool: 'history', path: 'stock.ts' },
  { ...search, query: 'token=private' },
])('rejects invalid tool request $tool before another turn', async (tool) => {
  const { outcome, contexts } = request([{ tools: [tool] }]);
  await expect(outcome).rejects.toMatchObject({ statusCode: 502 });
  expect(contexts).toHaveLength(1);
});
test.each([
  { ...final, evidence: [{ ...final.evidence[0], lines: [3] }] },
  { ...final, evidence: [{ ...final.evidence[0], snippet: 'invented' }] },
  { ...final, hypothesis: 'H4 introduced this issue' },
  { ...final, suggestion: '联系 somebody@example.invalid' },
])('rejects fabricated coordinates, content, inline references and sensitive text', async (item) => {
  const { outcome } = request([{ tools: [read] }, { final: { ...item, calls: [] } }]);
  await expect(outcome).rejects.toMatchObject({ statusCode: 502 });
});
test('absence of evidence overrides an unsupported diagnosis', async () => {
  const { outcome } = request([
    { tools: [{ ...search, query: 'no matches' }] },
    { final: { ...final, evidence: [], calls: [] } },
  ]);
  expect(await outcome).toMatchObject({
    evidence: [],
    hypothesis: expect.stringContaining('原因尚不明确'),
    suggestion: expect.stringContaining('暂缓改动'),
  });
});
test('an empty snapshot uses no quota and repeated searches cannot run indefinitely', async () => {
  const empty = request([], { ...snapshot, files: [] });
  await expect(empty.outcome).rejects.toMatchObject({ statusCode: 422 });
  expect(empty.reserve).not.toHaveBeenCalled();
  const repeated = request(Array(7).fill({ tools: [search] }));
  await expect(repeated.outcome).rejects.toMatchObject({ statusCode: 422 });
  expect(repeated.contexts).toHaveLength(7);
  const batched = request(Array(4).fill({ tools: [search, search, search, search] }));
  await expect(batched.outcome).rejects.toMatchObject({ statusCode: 422 });
  expect(batched.contexts).toHaveLength(4);
});
