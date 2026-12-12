import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../server/app.js';
import { migrateDatabase } from '../server/database.js';
import { config, credentials, pool, writeHeaders } from './helpers.js';

beforeAll(async () => { await migrateDatabase(pool); });
beforeEach(async () => { await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses'); });
afterAll(async () => { await pool.end(); });

const item = (recordId: string, occurredAt: number, kind: 'complaint' | 'suggestion' = 'complaint') => ({
  recordId, kind, content: `反馈 ${recordId}`, category: '其他', sourceStatus: 'PENDING', occurredAt, updatedAt: occurredAt,
});

async function setup(rows: ReturnType<typeof item>[]) {
  const app = await createApp(config, { mode: 'snapshot', async *read() { yield* rows; } });
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  const headers = { ...writeHeaders, cookie: login.cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; ') };
  expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).statusCode).toBe(200);
  return { app, headers };
}

test('the inbox returns the twenty newest feedbacks and the full filtered total', async () => {
  const { app, headers } = await setup(Array.from({ length: 25 }, (_, index) => item(`r${String(index).padStart(2, '0')}`, 1_000 + index)));
  try {
    const list = await app.inject({ url: '/api/feedback', headers });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((row: { recordId: string }) => row.recordId)).toEqual(
      Array.from({ length: 20 }, (_, index) => `r${String(24 - index).padStart(2, '0')}`),
    );
    expect(list.json()).toMatchObject({ total: 25, page: 0, hasPrev: false, hasNext: true, counts: { '全部': 25, '待处理': 25, '待归因': 0, '已归因': 0 } });
    expect(list.json().items[0].content).toBe('反馈 r24');
    const basis = await app.inject({ url: '/api/feedback/basis', headers });
    expect(basis.statusCode).toBe(200);
    expect(basis.json().items).toHaveLength(25);
    expect((await app.inject({ url: '/api/feedback?page=2&pageSize=100', headers })).statusCode).toBe(400);
  } finally { await app.close(); }
});

test('equal occurrence times keep source, kind and record order inside a page', async () => {
  const { app, headers } = await setup([
    ...Array.from({ length: 22 }, (_, index) => item(`r${String(index).padStart(2, '0')}`, 5_000)),
    item('s-early', 5_000, 'suggestion'),
  ]);
  try {
    const list = await app.inject({ url: '/api/feedback', headers });
    expect(list.json().total).toBe(23);
    expect(list.json().items.map((row: { recordId: string }) => row.recordId)).toEqual([
      ...Array.from({ length: 20 }, (_, index) => `r${String(index).padStart(2, '0')}`),
    ]);
    expect(list.json().items.some((row: { recordId: string }) => row.recordId === 's-early')).toBe(false);
  } finally { await app.close(); }
});

test('pages cover every feedback once in newest-first order', async () => {
  const { app, headers } = await setup(Array.from({ length: 45 }, (_, index) => item(`n${String(index).padStart(2, '0')}`, 2_000 + index)));
  try {
    const head = (await app.inject({ url: '/api/feedback', headers })).json();
    expect(head).toMatchObject({ page: 0, hasPrev: false, hasNext: true });
    expect(head.items.map((row: { recordId: string }) => row.recordId)).toEqual(
      Array.from({ length: 20 }, (_, index) => `n${String(44 - index).padStart(2, '0')}`),
    );
    const middle = (await app.inject({ url: '/api/feedback?page=1', headers })).json();
    expect(middle).toMatchObject({ page: 1, hasPrev: true, hasNext: true });
    expect(middle.items.map((row: { recordId: string }) => row.recordId)).toEqual(
      Array.from({ length: 20 }, (_, index) => `n${String(24 - index).padStart(2, '0')}`),
    );
    const tail = (await app.inject({ url: '/api/feedback?page=2', headers })).json();
    expect(tail).toMatchObject({ page: 2, hasPrev: true, hasNext: false });
    expect(tail.items.map((row: { recordId: string }) => row.recordId)).toEqual(
      Array.from({ length: 5 }, (_, index) => `n${String(4 - index).padStart(2, '0')}`),
    );
    const back = (await app.inject({ url: '/api/feedback?page=1', headers })).json();
    expect(back.items.map((row: { recordId: string }) => row.recordId)).toEqual(middle.items.map((row: { recordId: string }) => row.recordId));
    const seen = [...head.items, ...middle.items, ...tail.items].map(row => row.recordId);
    expect(new Set(seen).size).toBe(45);
    const clamped = (await app.inject({ url: '/api/feedback?page=99', headers })).json();
    expect(clamped.page).toBe(2);
    expect(clamped.items.map((row: { recordId: string }) => row.recordId)).toEqual(tail.items.map((row: { recordId: string }) => row.recordId));
    expect((await app.inject({ url: '/api/feedback?page=-1', headers })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/feedback?before=not-a-boundary', headers })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/feedback?after=not-a-boundary', headers })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/feedback?ids=' + head.items[0].id, headers })).statusCode).toBe(400);
  } finally { await app.close(); }
});

test('focus opens the page that already contains the feedback', async () => {
  const rows = Array.from({ length: 30 }, (_, index) => item(`f${String(index).padStart(2, '0')}`, 3_000 + index));
  const { app, headers } = await setup(rows);
  try {
    const head = (await app.inject({ url: '/api/feedback?status=' + encodeURIComponent('待处理'), headers })).json();
    const oldest = (await app.inject({ url: '/api/feedback?q=' + encodeURIComponent('反馈 f00'), headers })).json().items[0];
    const focusedOldest = (await app.inject({ url: `/api/feedback?focus=${oldest.id}`, headers })).json();
    expect(focusedOldest).toMatchObject({ matched: true, page: 1, hasPrev: true, hasNext: false });
    expect(focusedOldest.items.map((row: { recordId: string }) => row.recordId)).toEqual(
      Array.from({ length: 10 }, (_, index) => `f${String(9 - index).padStart(2, '0')}`),
    );
    expect(focusedOldest.items[0].recordId).toBe('f09');
    const anchor = (await app.inject({ url: '/api/feedback?q=' + encodeURIComponent('反馈 f19'), headers })).json().items[0];
    const focused = (await app.inject({ url: `/api/feedback?status=${encodeURIComponent('待处理')}&focus=${anchor.id}`, headers })).json();
    expect(focused).toMatchObject({ matched: true, page: 0, hasPrev: false, hasNext: true });
    expect(focused.items.map((row: { recordId: string }) => row.recordId)).toEqual(head.items.map((row: { recordId: string }) => row.recordId));
    expect(focused.items[0].recordId).toBe('f29');
    await pool.query('UPDATE feedback SET status = $1 WHERE id = $2', ['已归因', oldest.id]);
    const missed = (await app.inject({ url: `/api/feedback?status=${encodeURIComponent('待处理')}&focus=${oldest.id}`, headers })).json();
    expect(missed.matched).toBe(false);
    expect(missed.page).toBe(0);
    expect(missed.items.some((row: { id: string }) => row.id === oldest.id)).toBe(false);
    expect((await app.inject({ url: `/api/feedback?page=1&focus=${oldest.id}`, headers })).statusCode).toBe(400);
    expect((await app.inject({ url: `/api/feedback?focus=${crypto.randomUUID()}`, headers })).statusCode).toBe(404);
    const foreign = await pool.query(`INSERT INTO feedback (space, source, record_id, kind, content, category, occurred_at, updated_at, status, revision, mode) VALUES ('other', 'default', 'foreign', 'complaint', '其他空间', '其他', 1, 1, '待处理', 1, 'snapshot') RETURNING id`);
    expect((await app.inject({ url: `/api/feedback?focus=${foreign.rows[0].id}`, headers })).statusCode).toBe(404);
  } finally { await app.close(); }
});

test('a later page follows the current newest-first order after new feedback arrives', async () => {
  const { app, headers } = await setup(Array.from({ length: 25 }, (_, index) => item(`n${String(index).padStart(2, '0')}`, 1_000 + index)));
  try {
    const older = (await app.inject({ url: '/api/feedback?page=1', headers })).json();
    expect(older.items.map((row: { recordId: string }) => row.recordId)).toEqual(['n04', 'n03', 'n02', 'n01', 'n00']);
    const corrected = older.items.find((row: { recordId: string }) => row.recordId === 'n01').id;
    await pool.query(`INSERT INTO feedback (space, source, record_id, kind, content, category, occurred_at, updated_at, status, revision, mode) VALUES ('default', 'default', 'brand-new', 'complaint', '新反馈', '其他', 9000, 9000, '待处理', 1, 'snapshot')`);
    await pool.query('UPDATE feedback SET content = $1, needs_review = true WHERE id = $2', ['已更正正文', corrected]);
    const shifted = (await app.inject({ url: '/api/feedback?page=1', headers })).json();
    expect(shifted.items.map((row: { recordId: string }) => row.recordId)).toEqual(['n05', 'n04', 'n03', 'n02', 'n01', 'n00']);
    expect(shifted.items.find((row: { recordId: string }) => row.recordId === 'n01')).toMatchObject({ content: '已更正正文', needsReview: true });
    const refilled = (await app.inject({ url: '/api/feedback', headers })).json();
    expect(refilled.items[0].recordId).toBe('brand-new');
    expect(refilled.items).toHaveLength(20);
    expect(refilled.items.some((row: { recordId: string }) => row.recordId === 'n04')).toBe(false);
    expect((await app.inject({ url: '/api/feedback?page=1', headers })).json().items.some((row: { recordId: string }) => row.recordId === 'n05')).toBe(true);
  } finally { await app.close(); }
});

test('a feedback kind narrows the list and the status counts', async () => {
  const { app, headers } = await setup([
    item('s-top', 9_000, 'suggestion'),
    ...Array.from({ length: 21 }, (_, index) => item(`c${String(index).padStart(2, '0')}`, 1_000 + index, 'complaint')),
    item('s-mid', 500, 'suggestion'),
  ]);
  try {
    await pool.query("UPDATE feedback SET status = '已归因' WHERE record_id = 'c00'");
    const all = (await app.inject({ url: '/api/feedback', headers })).json();
    expect(all.total).toBe(23);
    expect(all.items[0].recordId).toBe('s-top');
    const complaints = (await app.inject({ url: '/api/feedback?kind=complaint', headers })).json();
    expect(complaints.total).toBe(21);
    expect(complaints.counts).toEqual({ '全部': 21, '待处理': 20, '待归因': 0, '已归因': 1 });
    expect(complaints.items).toHaveLength(20);
    expect(complaints.items.every((row: { kind: string }) => row.kind === 'complaint')).toBe(true);
    const older = (await app.inject({ url: '/api/feedback?kind=complaint&page=1', headers })).json();
    expect(older).toMatchObject({ page: 1, hasPrev: true, hasNext: false });
    expect(older.items.map((row: { recordId: string }) => row.recordId)).toEqual(['c00']);
    const suggestions = (await app.inject({ url: '/api/feedback?kind=suggestion&status=' + encodeURIComponent('待处理'), headers })).json();
    expect(suggestions.items.map((row: { recordId: string }) => row.recordId)).toEqual(['s-top', 's-mid']);
    expect(suggestions.total).toBe(2);
    expect(suggestions.counts).toEqual({ '全部': 2, '待处理': 2, '待归因': 0, '已归因': 0 });
    const missed = (await app.inject({ url: `/api/feedback?kind=complaint&focus=${suggestions.items[0].id}`, headers })).json();
    expect(missed.matched).toBe(false);
    expect(missed.items[0].kind).toBe('complaint');
    expect((await app.inject({ url: '/api/feedback?kind=note', headers })).statusCode).toBe(400);
  } finally { await app.close(); }
});

test('a filter with fewer than twenty matches returns every match', async () => {
  const { app, headers } = await setup([
    item('keep', 3_000),
    { ...item('hit-a', 2_000), content: '需要改审核说明' },
    { ...item('hit-b', 1_000), content: '审核说明不够具体' },
    ...Array.from({ length: 21 }, (_, index) => item(`other-${index}`, 100 + index)),
  ]);
  try {
    const list = await app.inject({ url: '/api/feedback?q=' + encodeURIComponent('审核说明'), headers });
    expect(list.json().items.map((row: { recordId: string }) => row.recordId)).toEqual(['hit-a', 'hit-b']);
    expect(list.json().total).toBe(2);
    expect(list.json().counts).toEqual({ '全部': 2, '待处理': 2, '待归因': 0, '已归因': 0 });
  } finally { await app.close(); }
});
