import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../server/app.js';
import { migrateDatabase } from '../server/database.js';
import { config, credentials, pool, writeHeaders } from './helpers.js';
import type { Source } from '../server/source.js';
beforeAll(async () => { await migrateDatabase(pool); });
beforeEach(async () => { await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses'); });
afterAll(async () => { await pool.end(); });
const original = { recordId: 'revision-case', kind: 'complaint', content: '希望说明审核规则', category: '其他', sourceStatus: 'PENDING', occurredAt: 1000, updatedAt: 1000 };
async function setup(source: Source) {
  const app = await createApp(config, source);
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  return { app, headers: { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') } };
}
test('newer substantive corrections advance revision, preserve human state and leave old versions in conflict', async () => {
  let item = original;
  const { app, headers } = await setup({ mode: 'snapshot', revisionOrder: 'monotonic-time', async *read() { yield item; } });
  try {
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    await pool.query("UPDATE feedback SET status = '已归因'");
    item = { ...original, content: '已补充审核规则，希望明确申诉入口', updatedAt: 2000 };
    expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).json()).toMatchObject({ updated: 1, conflicts: 0 });
    const [current] = (await app.inject({ url: '/api/feedback', headers })).json().items;
    expect((await app.inject({ method: 'DELETE', url: '/api/feedback/' + current.id, headers, payload: { confirmation: '清除此反馈', revision: 1 } })).statusCode).toBe(409);
    expect(current).toMatchObject({ content: item.content, revision: 2, status: '已归因', needsReview: true });
    expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).json().skipped).toBe(1);
    item = { ...item, updatedAt: 3000 };
    expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).json().skipped).toBe(1);
    expect((await app.inject({ url: '/api/feedback/' + current.id, headers })).json().revision).toBe(2);
    item = { ...original, updatedAt: 2000 };
    expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).json().conflicts).toBe(1);
    expect((await app.inject({ url: '/api/feedback?q=' + encodeURIComponent('申诉'), headers })).json().total).toBe(1);
  } finally { await app.close(); }
});

test('deleting a feedback blocks paused corrections, old snapshots and reads after application restart', async () => {
  let release!: () => void; let entered!: () => void; let pause = false;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const paused = new Promise<void>(resolve => { release = resolve; });
  const source: Source = { mode: 'snapshot', revisionOrder: 'monotonic-time', async *read() { if (pause) { entered(); await paused; } yield { ...original, updatedAt: pause ? 3000 : 1000 }; } };
  const { app, headers } = await setup(source);
  await app.inject({ method: 'POST', url: '/api/sync', headers });
  const [item] = (await app.inject({ url: '/api/feedback', headers })).json().items;
  pause = true; const running = app.inject({ method: 'POST', url: '/api/sync', headers }); await waiting;
  const response = await app.inject({ method: 'DELETE', url: '/api/feedback/' + item.id, headers, payload: { confirmation: '清除此反馈', revision: 1 } });
  release(); await running;
  expect(response.statusCode).toBe(200);
  expect((await app.inject({ url: '/api/feedback?q=' + encodeURIComponent('审核'), headers })).json().total).toBe(0);
  expect((await app.inject({ url: '/api/feedback/' + item.id, headers })).statusCode).toBe(404);
  await app.close();
  const restarted = await setup(source);
  try {
    expect((await restarted.app.inject({ method: 'POST', url: '/api/sync', headers: restarted.headers })).json()).toMatchObject({ added: 0, skipped: 1 });
    expect((await restarted.app.inject({ url: '/api/feedback', headers: restarted.headers })).json().total).toBe(0);
  } finally { await restarted.app.close(); }
});

test('missing snapshots do not delete; explicit newer source deletion removes the current record', async () => {
  let facts: unknown[] = [original];
  const { app, headers } = await setup({ mode: 'api', revisionOrder: 'monotonic-time', async *read() { yield* facts; } });
  try {
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const [item] = (await app.inject({ url: '/api/feedback', headers })).json().items;
    facts = []; await app.inject({ method: 'POST', url: '/api/sync', headers });
    expect((await app.inject({ url: '/api/feedback/' + item.id, headers })).statusCode).toBe(200);
    facts = [{ operation: 'delete', kind: original.kind, recordId: original.recordId, updatedAt: 500 }];
    expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).json().conflicts).toBe(1);
    facts = [{ operation: 'delete', kind: original.kind, recordId: original.recordId, updatedAt: 4000 }];
    expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).json().deleted).toBe(1);
    expect((await app.inject({ url: '/api/feedback/' + item.id, headers })).statusCode).toBe(404);
    facts = [original];
    expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).json().skipped).toBe(1);
  } finally { await app.close(); }
});

test('unverified source timestamp semantics cannot overwrite current content or advance its comparison time', async () => {
  let item = original;
  const { app, headers } = await setup({ mode: 'snapshot', async *read() { yield item; } });
  try {
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    item = { ...original, updatedAt: 9000 };
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    expect((await app.inject({ url: '/api/feedback', headers })).json().items[0].updatedAt).toBe(1000);
    item = { ...item, content: '未经确认的更正' };
    expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).json().conflicts).toBe(1);
    expect((await app.inject({ url: '/api/feedback', headers })).json().items[0].content).toBe(original.content);
  } finally { await app.close(); }
});
