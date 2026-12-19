import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import type { ProbeSettings } from '../server/model';
import samples from '../shared/demo.json';
import { traceQueue, traceView } from '../shared/trace';
import { config, credentials, pool, writeHeaders } from './helpers';

beforeAll(() => migrateDatabase(pool));
beforeEach(async () => {
  await pool.query('TRUNCATE feedback_traces, feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
});
afterAll(() => pool.end());

const code = `export function saveDraft(text: string) {
  if (!navigator.onLine) return;
  return fetch('/documents', { method: 'POST', body: text });
}`;

async function fixture(modelSettings?: ProbeSettings, allowModel?: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'tingjian-trace-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8',
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull },
  }).trim();
  git('init', '-q', '--template=');
  async function commit(content: string) {
    await writeFile(join(root, 'draft.ts'), content);
    git('add', 'draft.ts');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'draft');
    return git('rev-parse', 'HEAD');
  }
  if (modelSettings) {
    await writeFile(join(root, 'editor.ts'), "import { saveDraft } from './draft';\nexport function edit(text: string) { return saveDraft(text); }");
    await writeFile(join(root, 'private.ts'), "const token = 'synthetic-private-value';");
    git('add', 'editor.ts', 'private.ts');
  }
  const head = await commit(code);
  const { recordId, content, kind, category } = samples.find(row => row.recordId === 'demo-001')!;
  const row = { recordId, content, kind, category, occurredAt: 1000, updatedAt: 1000, sourceStatus: null };
  const repository = { id: 'editor', name: '文档编辑器', space: config.space, root, allowModel };
  const app = await createApp({
    ...config, modelSettings, traceRepositories: [repository, { ...repository, id: 'unrelated', space: 'other' }],
  }, { mode: 'synthetic', revisionOrder: 'monotonic-time', async *read() { yield row; } });
  onTestFinished(async () => { await app.close(); });

  async function login({ username, password }: typeof credentials) {
    const result = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: { username, password } });
    expect(result.statusCode).toBe(200);
    return { ...writeHeaders, cookie: result.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
  }
  const product = await login(credentials);
  const technical = await login(config.accounts.find(account => account.role === 'technical')!);
  const sync = () => app.inject({ method: 'POST', url: '/api/sync', headers: product });
  expect((await sync()).json().added).toBe(1);
  const [feedback] = (await app.inject({ url: '/api/feedback', headers: product })).json().items;
  const detail = `/api/feedback/${feedback.id}`;
  const url = detail + '/trace';
  const post = (headers: typeof product, data: object) => app.inject({
    method: 'POST', url, headers, payload: { operationId: randomUUID(), revision: feedback.revision, ...data },
  });
  const analyze = { action: 'analyze', version: 0, repositoryId: repository.id, focus: 'saveDraft' };
  const submit = { action: 'submit', version: 1, note: '请核对离线保存路径。' };
  const confirm = { action: 'review', version: 2, decision: 'confirm', note: '断网时直接返回，未写入本地草稿。' };
  const pending = async () => {
    const response = await app.inject({ url: '/api/traces/pending', headers: technical });
    expect(response.statusCode).toBe(200);
    return traceQueue.parse(response.json()).items;
  };
  return { app, root, head, commit, feedback, row, sync, product, technical, detail, url, post, analyze, submit, confirm, pending };
}

test('a product owner submits pinned code evidence for independent technical review without changing triage', async () => {
  const f = await fixture();
  expect((await f.app.inject({ url: f.url })).statusCode).toBe(401);
  const initial = await f.app.inject({ url: f.url, headers: f.product });
  expect(initial.json()).toMatchObject({ report: null, repositories: [{ id: 'editor', name: '文档编辑器' }] });
  expect(initial.body).not.toContain(f.root);
  expect((await f.post(f.technical, f.analyze)).statusCode).toBe(403);
  expect((await f.post(f.product, { ...f.analyze, repositoryId: 'unrelated' })).statusCode).toBe(403);
  expect((await f.post(f.product, { ...f.analyze, root: f.root })).statusCode).toBe(400);

  await writeFile(join(f.root, 'draft.ts'), '// unsaved changes');
  const start = { ...f.analyze, operationId: randomUUID() };
  const draft = await f.post(f.product, start);
  expect(draft.statusCode).toBe(200);
  expect(draft.body).not.toContain(f.root);
  const report = traceView.parse(draft.json()).report!;
  expect((await f.post(f.product, start)).json().report).toEqual(report);
  expect(report).toMatchObject({ version: 1, commit: f.head, status: '草稿' });
  const [evidence] = report.evidence;
  expect(evidence.path).toBe('draft.ts');
  expect(evidence.snippet).toContain('!navigator.onLine');
  expect(evidence.snippet).toBe(code.split('\n').slice(evidence.start - 1, evidence.end).join('\n'));
  for (const text of [evidence.reason, report.hypothesis, report.suggestion, report.verification]) {
    expect(text).toMatch(/\S/);
  }
  expect(await f.pending()).toEqual([]);
  expect((await f.app.inject({ url: f.url, headers: f.technical })).json().report).toBeNull();
  expect((await f.app.inject({ url: '/api/traces/pending', headers: f.product })).statusCode).toBe(403);
  expect((await f.post(f.technical, f.submit)).statusCode).toBe(403);
  expect((await f.post(f.product, f.submit)).json().report).toMatchObject({ version: 2, status: '待研发复核' });
  expect(await f.pending()).toMatchObject([{ feedbackId: f.feedback.id }]);
  const review = await f.app.inject({ url: f.url, headers: f.technical });
  const pending = traceView.parse(review.json()).report!;
  expect(pending.evidence).toEqual(report.evidence);
  expect(pending.history.at(-1)?.note).toBe(f.submit.note);
  expect((await f.post(f.product, f.confirm)).statusCode).toBe(403);
  expect((await f.post(f.technical, { ...f.confirm, note: '  ' })).statusCode).toBe(400);
  const completed = await f.post(f.technical, f.confirm);
  expect(completed.json().report).toMatchObject({ version: 3, status: '已确认' });
  const fetched = await f.app.inject({ url: f.url, headers: f.product });
  expect(traceView.parse(fetched.json()).report?.history.at(-1)?.note).toBe(f.confirm.note);
  expect(await f.pending()).toEqual([]);
  expect((await f.app.inject({ url: f.detail, headers: f.product })).json()).toMatchObject({
    revision: f.feedback.revision, status: f.feedback.status, severity: f.feedback.severity,
  });
});

test('stale revisions, report versions and changed Git HEAD cannot be silently accepted', async () => {
  const f = await fixture();
  expect((await f.post(f.product, { ...f.analyze, revision: f.feedback.revision + 1 })).statusCode).toBe(409);
  expect((await f.post(f.product, f.analyze)).statusCode).toBe(200);
  expect((await f.post(f.product, f.analyze)).statusCode).toBe(409);
  expect((await f.post(f.product, f.submit)).statusCode).toBe(200);
  expect((await f.post(f.technical, { ...f.confirm, version: 1 })).statusCode).toBe(409);
  await f.commit(code.replace('return;', 'return saveLocally(text);'));
  const stale = await f.app.inject({ url: f.url, headers: f.technical });
  expect(stale.json().stale).toBe(true);
  expect((await f.post(f.technical, f.confirm)).statusCode).toBe(409);
  expect(await f.pending()).toMatchObject([{ feedbackId: f.feedback.id }]);
  const returned = await f.post(f.technical, { ...f.confirm, decision: 'return', note: '仓库已更新，请重新核对。' });
  expect(returned.json().report.status).toBe('已退回');
  expect(await f.pending()).toEqual([]);
});

test.each(['correction', 'deletion', 'clearance'] as const)('source %s removes code excerpts and pending work', async action => {
  const f = await fixture();
  expect((await f.post(f.product, f.analyze)).statusCode).toBe(200);
  expect((await f.post(f.product, f.submit)).statusCode).toBe(200);
  if (action === 'correction') {
    f.row.updatedAt++;
    f.row.content = '内容已恢复。';
    expect((await f.sync()).json().updated).toBe(1);
    expect((await f.app.inject({ url: f.url, headers: f.product })).json().report).toBeNull();
  } else if (action === 'deletion') {
    const response = await f.app.inject({
      method: 'DELETE', headers: f.product, url: f.detail,
      payload: { confirmation: '清除此反馈', revision: f.feedback.revision },
    });
    expect(response.statusCode).toBe(200);
    expect((await f.app.inject({ url: f.url, headers: f.product })).statusCode).toBe(404);
  } else {
    const response = await f.app.inject({
      method: 'POST', headers: f.product, url: '/api/source/clear', payload: { confirmation: '清除已读反馈' },
    });
    expect(response.statusCode).toBe(200);
  }
  expect(await f.pending()).toEqual([]);
  expect((await pool.query('SELECT 1 FROM feedback_traces WHERE feedback_id = $1', [f.feedback.id])).rowCount).toBe(0);
});

const plan = {
  tools: [
    { tool: 'search', query: 'saveDraft' },
    { tool: 'read', path: 'draft.ts', start: 1, end: 4 },
    { tool: 'calls', symbol: 'saveDraft' },
    { tool: 'history', path: 'draft.ts' },
  ],
};
const conclusion = {
  hypothesis: '编辑器调用 saveDraft 后，断网分支提前返回，草稿可能丢失。',
  suggestion: '断网时先将当前内容写入本地草稿，重连后再提交。',
  verification: '断网编辑后重新打开页面，核对本地内容和重连后的同步结果。',
  evidence: [{ id: 'E1', reason: '离线分支直接返回，未向本地写入。' }],
  calls: ['C1'], changes: ['H1'],
};

async function modelFixture({ allowModel = true, maxCalls }: { allowModel?: boolean; maxCalls?: number } = {}) {
  const requests: { files: string[]; observations: { tool: string; results: unknown[] }[] }[] = [];
  const agent = {
    final: structuredClone(conclusion),
    beforeFinal: async () => {},
    beforeTools: async () => {},
  };
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push(JSON.parse(body.messages.at(-1).content));
      if (requests.length === 1) await agent.beforeTools();
      if (requests.length === 2) await agent.beforeFinal();
      const content = JSON.stringify(requests.length === 1 ? plan : { final: agent.final });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing test endpoint');
  const f = await fixture({
    DATABASE_URL: config.databaseUrl!, MODEL_BASE_URL: 'http://127.0.0.1:' + address.port + '/v1',
    MODEL_API_KEY: 'synthetic-key', MODEL_ID: 'synthetic-model', MODEL_TERMS_CONFIRMED: 'true',
    MODEL_STREAM: 'false', MODEL_TIMEOUT_SECONDS: 10,
    ...(maxCalls ? {
      MODEL_BILLING_MODE: 'local_budget' as const, MODEL_MAX_CALLS: maxCalls,
      MODEL_INPUT_PRICE_USD_PER_MILLION: 1, MODEL_OUTPUT_PRICE_USD_PER_MILLION: 1, MODEL_BUDGET_USD: 1,
    } : { MODEL_BILLING_MODE: 'provider_quota' as const }),
  }, allowModel);
  const model = { ...f.analyze, engine: 'model' };
  const checkLease = async () => {
    const result = await pool.query('SELECT calls, active_run, lease_until FROM probe_control WHERE space=$1', [config.space]);
    expect(result.rows).toEqual([{ calls: requests.length, active_run: null, lease_until: null }]);
  };
  const checkNoReport = async () => {
    expect((await f.app.inject({ url: f.url, headers: f.product })).json().report).toBeNull();
    expect(await f.pending()).toEqual([]);
    await checkLease();
  };
  return { ...f, agent, requests, model, checkLease, checkNoReport };
}

test('model investigation requires explicit consent and sends only observed evidence for human review', async () => {
  const f = await modelFixture();
  expect((await f.post(f.product, f.analyze)).statusCode).toBe(409);
  expect((await f.post(f.technical, f.model)).statusCode).toBe(403);
  expect((await f.post(f.product, { ...f.model, revision: 99 })).statusCode).toBe(409);
  expect((await f.post(f.product, { ...f.model, version: 99 })).statusCode).toBe(409);
  expect(f.requests).toHaveLength(0);

  const start = { ...f.model, operationId: randomUUID() };
  const response = await f.post(f.product, start);
  expect(response.statusCode).toBe(200);
  expect(f.requests).toHaveLength(2);
  expect(f.requests[0]).toMatchObject({ feedback: f.row.content, focus: 'saveDraft', observations: [] });
  expect(f.requests[0].files.sort()).toEqual(['draft.ts', 'editor.ts']);
  expect(JSON.stringify(f.requests[0])).not.toContain('navigator.onLine');
  expect(f.requests[1].observations.map(o => o.tool)).toEqual(plan.tools.map(t => t.tool));
  expect(JSON.stringify(f.requests[1].observations)).toContain('navigator.onLine');
  expect(JSON.stringify(f.requests)).not.toContain(f.root);
  expect(JSON.stringify(f.requests)).not.toMatch(/private\.ts|synthetic-private-value|fixture@example/);
  const report = traceView.parse(response.json()).report!;
  expect(report).toMatchObject({
    status: '草稿', commit: f.head, hypothesis: conclusion.hypothesis, suggestion: conclusion.suggestion,
    verification: conclusion.verification, evidence: [{ path: 'draft.ts', start: 1, end: 4, snippet: code }],
    agent: {
      mode: 'model', model: 'synthetic-model',
      calls: [{ caller: 'edit', callee: 'saveDraft', path: 'editor.ts', line: 2, targetPath: 'draft.ts', targetLine: 1 }],
      changes: [{ commit: f.head, path: 'draft.ts', patch: expect.stringContaining('+  if (!navigator.onLine) return;') }],
    },
  });
  expect((await f.post(f.product, start)).json().report).toEqual(report);
  expect(await f.pending()).toEqual([]);
  expect((await f.app.inject({ url: f.url, headers: f.technical })).json().report).toBeNull();
  expect((await f.post(f.product, f.submit)).json().report.status).toBe('待研发复核');
  expect(await f.pending()).toMatchObject([{ feedbackId: f.feedback.id }]);
  expect((await f.post(f.product, f.confirm)).statusCode).toBe(403);
  expect((await f.post(f.technical, f.confirm)).json().report).toMatchObject({ status: '已确认', agent: report.agent });
  expect(f.requests).toHaveLength(2);
  await f.checkLease();
});

test('model credentials alone do not authorize sending a repository to a model', async () => {
  const f = await modelFixture({ allowModel: false });
  expect((await f.post(f.product, f.model)).statusCode).toBe(409);
  expect((await f.post(f.product, f.analyze)).json().report.agent).toBeUndefined();
  expect(f.requests).toHaveLength(0);
});

test.each(['evidence', 'calls', 'changes'] as const)('rejects fabricated %s references without saving a draft', async key => {
  const f = await modelFixture();
  if (key === 'evidence') f.agent.final.evidence[0].id = 'E9';
  else f.agent.final[key] = [key === 'calls' ? 'C9' : 'H9'];
  expect((await f.post(f.product, f.model)).statusCode).toBe(502);
  expect(f.requests).toHaveLength(2);
  await f.checkNoReport();
});

test('rejects a model result if the pinned revision changes while waiting for the provider', async () => {
  const f = await modelFixture();
  f.agent.beforeFinal = async () => { await f.commit(code.replace('return;', 'return queue(text);')); };
  expect((await f.post(f.product, f.model)).statusCode).toBe(409);
  expect(f.requests).toHaveLength(2);
  await f.checkNoReport();
});

test('reserves one call per turn and releases the lease when the local budget runs out', async () => {
  const f = await modelFixture({ maxCalls: 1 });
  expect((await f.post(f.product, f.model)).statusCode).toBe(429);
  expect(f.requests).toHaveLength(1);
  await f.checkNoReport();
});


test('a source stop during inference blocks subsequent tools and calls, without a partial report', async () => {
  const f = await modelFixture();
  f.agent.beforeTools = async () => {
    await pool.query('UPDATE source_state SET stopped = true WHERE space = $1', [config.space]);
  };
  expect((await f.post(f.product, f.model)).statusCode).toBe(403);
  expect(f.requests).toHaveLength(1);
  await f.checkNoReport();
});

test('a feedback correction during the last model turn cannot publish an old draft', async () => {
  const f = await modelFixture();
  f.agent.beforeFinal = async () => {
    f.row.updatedAt++;
    f.row.content = '已恢复。';
    await f.sync();
  };
  expect((await f.post(f.product, f.model)).statusCode).toBe(409);
  expect(f.requests).toHaveLength(2);
  await f.checkNoReport();
});
