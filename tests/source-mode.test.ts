import { afterAll, beforeAll, expect, test } from 'vitest';
import { createApp } from '../server/app.js';
import { migrateDatabase } from '../server/database.js';
import { config, credentials, pool, writeHeaders } from './helpers.js';
import type { Source } from '../server/source.js';
beforeAll(async () => { await migrateDatabase(pool); await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses'); });
afterAll(async () => { await pool.end(); });
test('normalized snapshot and api sources share identity and deletion controls across application restarts', async () => {
  const source: Source = { mode: 'snapshot', async *read() { yield { recordId: 'same-origin', kind: 'complaint', content: '跨模式独立合成反馈', category: '其他', sourceStatus: 'PENDING', occurredAt: 1000, updatedAt: 1000 }; } };
  let id = '';
  for (const mode of ['snapshot', 'api', 'snapshot'] as const) {
    source.mode = mode; const app = await createApp(config, source);
    try {
      const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
      const headers = { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
      const sync = (await app.inject({ method: 'POST', url: '/api/sync', headers })).json();
      const rows = (await app.inject({ url: '/api/feedback', headers })).json().items;
      if (!id) { expect(sync.added).toBe(1); id = rows[0].id; }
      else if (mode === 'api') {
        expect(sync).toMatchObject({ added: 0, skipped: 1, mode: 'api' }); expect(rows[0].id).toBe(id);
        expect((await app.inject({ method: 'DELETE', url: '/api/feedback/' + id, headers, payload: { confirmation: '清除此反馈', revision: 1 } })).statusCode).toBe(200);
      } else { expect(sync).toMatchObject({ added: 0, skipped: 1 }); expect(rows).toHaveLength(0); }
    } finally { await app.close(); }
  }
});
