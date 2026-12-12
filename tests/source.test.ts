import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../server/app.js';
import { migrateDatabase } from '../server/database.js';
import { config, credentials, pool, writeHeaders } from './helpers.js';
import type { Source } from '../server/source.js';
import { snapshotSource } from '../server/source.js';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

beforeAll(async () => { await migrateDatabase(pool); });
beforeEach(async () => { await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses'); });
afterAll(async () => { await pool.end(); });
const item = { recordId: 'same-id', kind: 'complaint', content: '希望说明服务发布规则', category: '其他', sourceStatus: 'PENDING', occurredAt: 1000, updatedAt: 1000 };
async function setup(source: Source) {
  const app = await createApp(config, source);
  const result = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  const cookie = result.cookies.map(c => `${c.name}=${c.value}`).join('; ');
  return { app, headers: { ...writeHeaders, cookie } };
}
test('the documented records snapshot can be synchronized repeatedly', async () => {
  const { app, headers } = await setup(snapshotSource(['examples/feedback-page.json']));
  try {
    const sync = () => app.inject({ method: 'POST', url: '/api/sync', headers });
    expect((await sync()).json()).toMatchObject({ outcome: 'complete', added: 1, rejected: 0 });
    expect((await sync()).json()).toMatchObject({ outcome: 'complete', added: 0, skipped: 1 });
    const [row] = (await app.inject({ url: '/api/feedback', headers })).json().items;
    expect(row).toMatchObject({ recordId: 'sample-001', kind: 'suggestion' });
  } finally { await app.close(); }
});

test('sync preserves separate complaint and suggestion ids, rejects unsafe input, and is idempotent', async () => {
  const { app, headers } = await setup({ mode: 'snapshot', async *read() {
    yield item;
    yield { ...item, kind: 'suggestion', sourceStatus: null };
    yield { ...item, recordId: 'same-text-different-id' };
    yield { ...item, recordId: 'unsafe', content: '请联系 test-person@example.com' };
    yield { ...item, recordId: 'empty', content: '' };
  } });
  const first = await app.inject({ method: 'POST', url: '/api/sync', headers });
  expect(first.json()).toMatchObject({ added: 3, rejected: 2, skipped: 0, mode: 'snapshot' });
  const again = await app.inject({ method: 'POST', url: '/api/sync', headers });
  expect(again.json()).toMatchObject({ added: 0, skipped: 3, rejected: 2 });
  expect((await app.inject({ url: '/api/feedback', headers })).json().items).toHaveLength(3);
  await app.close();
});

test('clearing the demo prevents an in-flight sync and old snapshots from restoring it after restart', async () => {
  let release!: () => void; let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const paused = new Promise<void>(resolve => { release = resolve; });
  const source: Source = { mode: 'snapshot', async *read() { yield item; entered(); await paused; yield { ...item, recordId: 'late' }; } };
  const { app, headers } = await setup(source);
  const running = app.inject({ method: 'POST', url: '/api/sync', headers });
  await waiting;
  expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).statusCode).toBe(409);
  const clear = await app.inject({ method: 'POST', url: '/api/source/clear', headers, payload: { confirmation: '清除已读反馈' } });
  expect(clear.statusCode).toBe(200);
  release();
  expect((await running).json().outcome).toBe('stopped');
  expect((await app.inject({ url: '/api/feedback', headers })).json().items).toHaveLength(0);
  await app.close();
  const restarted = await setup(source);
  expect((await restarted.app.inject({ method: 'POST', url: '/api/sync', headers: restarted.headers })).statusCode).toBe(409);
  expect((await restarted.app.inject({ url: '/api/source', headers: restarted.headers })).json()).toMatchObject({ stopped: true, result: null });
  await restarted.app.close();
});

test('a malformed page preserves valid records and retry deduplicates the first page', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tingjian-synthetic-'));
  const first = join(directory, 'page-1.json');
  const second = join(directory, 'page-2.json');
  const page = (pageNum: number, records: unknown[]) => JSON.stringify({
    pageInfo: { pageNum, pageSize: 3, pages: 2, total: 4, isLastPage: pageNum === 2 }, records,
  });
  await writeFile(first, page(1, [
    { ...item, extra: 'must-be-dropped' }, null, { ...item, recordId: 'second' },
  ]));
  await writeFile(second, '{broken JSON');
  const { app, headers } = await setup(snapshotSource([first, second]));
  try {
    const sync = async () => (await app.inject({ method: 'POST', url: '/api/sync', headers })).json();
    expect(await sync()).toMatchObject({ outcome: 'partial', added: 2, rejected: 1, invalid: 1 });
    expect((await app.inject({ url: '/api/source', headers })).json().lastSuccessAt).toBeNull();
    await writeFile(second, page(2, [{ ...item, kind: 'suggestion', sourceStatus: null }]));
    expect(await sync()).toMatchObject({ outcome: 'complete', added: 1, skipped: 2 });
    const list = await app.inject({ url: '/api/feedback', headers });
    expect(list.json().items).toHaveLength(3);
    expect(list.body).not.toContain('must-be-dropped');
  } finally {
    await app.close();
    await rm(directory, { recursive: true });
  }
});

test('contact details in imported identifiers and status fields are rejected before storage', async () => {
  const { app, headers } = await setup({ mode: 'snapshot', async *read() {
    yield { ...item, recordId: 'sample@example.invalid' };
    yield { ...item, sourceStatus: 'sample@example.invalid' };
  } });
  try {
    const sync = await app.inject({ method: 'POST', url: '/api/sync', headers });
    expect(sync.json()).toMatchObject({ added: 0, rejected: 2, sensitive: 2 });
    expect(sync.body).not.toContain('sample@example.invalid');
    expect((await pool.query('SELECT count(*)::int AS count FROM feedback')).rows[0].count).toBe(0);
  } finally { await app.close(); }
});

test('retention expiry clears a stopped partial run and blocks future feedback reads', async () => {
  const source: Source = { mode: 'snapshot', expiresAt: Date.now() + 60000, async *read() { yield item; } };
  const { app, headers } = await setup(source);
  await app.inject({ method: 'POST', url: '/api/sync', headers });
  await app.inject({ method: 'POST', url: '/api/source/stop', headers });
  source.expiresAt = Date.now() - 1;
  expect((await app.inject({ url: '/api/feedback', headers })).statusCode).toBe(410);
  expect((await app.inject({ url: '/api/source', headers })).json()).toMatchObject({ stopped: true, result: null });
  await app.close();
  const restarted = await setup({ mode: 'synthetic', async *read() { yield item; } });
  expect((await restarted.app.inject({ url: '/api/feedback', headers: restarted.headers })).statusCode).toBe(410);
  expect((await restarted.app.inject({ method: 'POST', url: '/api/sync', headers: restarted.headers })).statusCode).toBe(410);
  await restarted.app.close();
});
