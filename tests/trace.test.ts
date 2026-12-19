import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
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

async function fixture() {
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
  const head = await commit(code);
  const { recordId, content, kind, category } = samples.find(row => row.recordId === 'demo-001')!;
  const row = { recordId, content, kind, category, occurredAt: 1000, updatedAt: 1000, sourceStatus: null };
  const repository = { id: 'editor', name: '文档编辑器', space: config.space, root };
  const app = await createApp({
    ...config, traceRepositories: [repository, { ...repository, id: 'unrelated', space: 'other' }],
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
