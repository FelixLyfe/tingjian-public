import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { pool, writeHeaders } from './helpers';
import { accounts, dayConfig, daySource, actionFixture, arrangement, sign, type App } from './day-three-helpers';

const bootstrapAdmin = { id: 'admin', username: 'admin', name: '管理员', password: 'synthetic-admin-password' };
beforeEach(async () => {
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control, platform_accounts, platform_memberships, platform_spaces, platform_audit, platform_initialization');
});
afterAll(() => pool.end());
async function admin(app: App) {
  const response = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: { username: bootstrapAdmin.username, password: bootstrapAdmin.password } });
  expect(response.statusCode).toBe(200);
  return { ...writeHeaders, cookie: response.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
}

test('space roles apply independently and guessed record IDs cannot cross the space boundary', async () => {
  const app = await createApp({ ...dayConfig, managedIdentity: true, bootstrapAdmin }, daySource);
  try {
    const f = await actionFixture(app), management = await admin(app);
    expect((await app.inject({ method: 'POST', url: '/api/admin/spaces', headers: management, payload: { id: 'second', name: '第二产品' } })).statusCode).toBe(200);
    const denied = { ...f.product, 'x-tingjian-space': 'second' };
    for (const url of ['/api/feedback', `/api/feedback/${f.feedback.id}`, '/api/themes', '/api/improvements']) {
      expect((await app.inject({ url, headers: denied })).statusCode).toBe(403);
    }
    expect((await app.inject({ method: 'POST', url: '/api/admin/spaces/second/members', headers: management, payload: { accountId: accounts[0].id, role: 'technical' } })).statusCode).toBe(200);
    const fresh = await sign(app, 0), second = { ...fresh, 'x-tingjian-space': 'second' };
    expect((await app.inject({ url: '/api/session', headers: fresh })).json().actor.role).toBe('product');
    expect((await app.inject({ url: '/api/session', headers: second })).json().actor.role).toBe('technical');
    expect((await app.inject({ url: '/api/feedback', headers: second })).json().items).toEqual([]);
    for (const url of [`/api/feedback/${f.feedback.id}`, `/api/themes/${f.theme.id}`, `/api/improvements/${f.item.id}`]) {
      expect((await app.inject({ url, headers: second })).statusCode).toBe(404);
    }
    expect((await app.inject({ method: 'POST', url: '/api/sync', headers: second })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/themes', headers: second, payload: { operationId: randomUUID(), feedbackId: f.feedback.id, revision: 1, title: '越权主题', hypothesis: '不应创建', owner: 'demo-product', confirmed: true } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/admin/responsibilities', headers: second })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/admin/responsibilities', headers: { ...management, 'x-tingjian-space': 'second' } })).json().items).toEqual([]);
    expect((await app.inject({ url: '/api/admin/responsibilities', headers: management })).json().items).toEqual(expect.arrayContaining([expect.objectContaining({ id: f.item.id })]));
  } finally { await app.close(); }
});

test('changing a role revokes old sessions and new sessions cannot reuse the previous role', async () => {
  const app = await createApp({ ...dayConfig, managedIdentity: true, bootstrapAdmin }, daySource);
  try {
    const f = await actionFixture(app), management = await admin(app);
    expect((await app.inject({ method: 'POST', url: '/api/admin/spaces/default/members', headers: management, payload: { accountId: accounts[0].id, role: 'technical' } })).statusCode).toBe(200);
    for (const headers of [f.product, { ...f.product, 'x-tingjian-role': 'product' }]) {
      expect((await app.inject({ url: '/api/session', headers })).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).statusCode).toBe(401);
    }
    const fresh = await sign(app, 0);
    expect((await app.inject({ url: '/api/session', headers: fresh })).json().actor.role).toBe('technical');
    const before = (await app.inject({ url: `/api/themes/${f.theme.id}`, headers: management })).json();
    expect((await app.inject({ method: 'POST', url: `/api/themes/${f.theme.id}/verification`, headers: fresh, payload: { operationId: randomUUID(), version: 2, action: 'start', verifier: 'demo-verifier', improvements: [{ id: f.item.id, version: 2 }], scope: '合成', method: '核对', criteria: '通过', windowStart: 3000, windowEnd: 4000, evidenceSource: '合成' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/admin/spaces/default/members', headers: fresh, payload: { accountId: accounts[0].id, role: 'product' } })).statusCode).toBe(403);
    expect((await app.inject({ url: `/api/themes/${f.theme.id}`, headers: management })).json()).toEqual(before);
    expect((await app.inject({ method: 'POST', url: '/api/admin/spaces/default/members', headers: management, payload: { accountId: accounts[0].id, role: null } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/feedback', headers: fresh })).statusCode).toBe(401);
    const relogin = await app.inject({ method: 'POST', url: '/api/login', remoteAddress: '127.0.0.2', headers: writeHeaders, payload: { username: accounts[0].username, password: accounts[0].password } });
    expect(relogin.statusCode).toBe(200);
    const removed = { ...writeHeaders, cookie: relogin.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
    expect((await app.inject({ url: '/api/feedback', headers: removed })).statusCode).toBe(403);
  } finally { await app.close(); }
});

test('administrator cannot accept or decide a valid business verification and leaves its state unchanged', async () => {
  const app = await createApp({ ...dayConfig, managedIdentity: true, bootstrapAdmin }, daySource);
  try {
    const f = await actionFixture(app), management = await admin(app);
    const url = `/api/improvements/${f.item.id}`;
    expect((await app.inject({ method: 'POST', url: `${url}/verification`, headers: f.executor, payload: arrangement() })).statusCode).toBe(200);
    const accept = { operationId: randomUUID(), version: 3, round: 1, action: 'accept' };
    expect((await app.inject({ method: 'POST', url: `${url}/verification`, headers: management, payload: accept })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `${url}/verification`, headers: f.verifier, payload: accept })).statusCode).toBe(200);
    const before = (await app.inject({ url, headers: management })).json();
    const decision = { operationId: randomUUID(), version: 4, round: 1, action: 'decide', pass: true, note: '核对通过', evidence: '独立合成核对' };
    expect((await app.inject({ method: 'POST', url: `${url}/verification`, headers: management, payload: decision })).statusCode).toBe(403);
    expect((await app.inject({ url, headers: management })).json()).toEqual(before);
    expect((await app.inject({ method: 'POST', url: `${url}/verification`, headers: f.verifier, payload: decision })).json().status).toBe('已完成');
  } finally { await app.close(); }
});
