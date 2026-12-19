// Isolated local demo. No .env, persistent data, or external model service.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import Fastify from 'fastify';
import pg from 'pg';
import { prepareWorkspace } from './demo-workspace.mjs';
import samples from '../shared/demo.json' with { type: 'json' };
import { createApp } from '../dist/server/server/app.js';
import { migrateDatabase } from '../dist/server/server/database.js';

const host = '127.0.0.1';
const secret = () => randomBytes(24).toString('hex');
const started = Date.now();
const source = {
  mode: 'synthetic',
  async *read() {
    for (const [index, { recordId, content, kind, category }] of samples.entries()) {
      const time = started - (index * 47 + 5) * 60_000;
      yield { recordId, content, kind, category, sourceStatus: null, occurredAt: time, updatedAt: time };
    }
  },
};

// Exercise the same SSE parser, evidence checks and human review as an external provider.
const provider = Fastify({ bodyLimit: 32768 });
const apiKey = secret();
provider.post('/v1/chat/completions', async (request, reply) => {
  if (request.headers.authorization !== 'Bearer ' + apiKey) return reply.code(401).send();
  const { feedback } = JSON.parse(request.body.messages[1].content);
  const sample = samples.find(row => row.content === feedback);
  if (!sample) return reply.code(400).send();
  const content = JSON.stringify({ summary: sample.summary, demands: sample.demands, overflow: false });
  const chunk = { choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] };
  return reply.type('text/event-stream').send('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n');
});

const socket = createServer().listen(0, host);
await once(socket, 'listening');
const { port } = socket.address();
await new Promise(resolve => socket.close(resolve));
const password = secret();
const databaseDir = await mkdtemp(join(tmpdir(), 'tj-demo-'));
const db = new EmbeddedPostgres({
  databaseDir, user: 'demo', password, port, persistent: false,
  authMethod: 'scram-sha-256', postgresFlags: ['-h', host, '-k', databaseDir],
  onLog() {}, onError() {},
});
const databaseUrl = 'postgres://demo:' + password + '@' + host + ':' + port + '/postgres';
const product = { id: 'product', username: 'product', name: '产品负责人', role: 'product', password: secret().slice(0, 16) };
const technical = { id: 'technical', username: 'tech', name: '技术负责人', role: 'technical', password: secret().slice(0, 16) };
const admin = { id: 'admin', username: 'admin', name: '超级管理员', password: secret().slice(0, 16) };

let app;
let stopping = false;
try {
  await db.initialise();
  await db.start();
  const pool = new pg.Pool({ connectionString: databaseUrl });
  try { await migrateDatabase(pool); } finally { await pool.end(); }
  const base = await provider.listen({ host, port: 0 });
  app = await createApp({
    databaseUrl, managedIdentity: true, accounts: [product, technical], bootstrapAdmin: admin,
    username: product.username, password: product.password, sessionSecret: secret(), secureCookies: false,
    demoTraceSpace: 'workspace', space: 'workspace', spaceName: '文档 · 模拟 AI',
    modelSettings: {
      DATABASE_URL: databaseUrl, MODEL_ID: 'demo-sse', MODEL_BASE_URL: base + '/v1', MODEL_API_KEY: apiKey,
      MODEL_TERMS_CONFIRMED: 'true', MODEL_BILLING_MODE: 'provider_quota',
    },
  }, source);
  await prepareWorkspace(app, { product, technical, admin });
  const url = await app.listen({ host, port: 0 });
  console.log('听谏本地演示', url + '/#demo');
  console.log('可直接选择角色进入，或使用以下临时账号登录。');
  for (const account of [product, technical, admin]) console.log(account.name, account.username, account.password);
  console.log('全部反馈为合成数据，AI 建议由本地模拟服务返回。按 Ctrl+C 结束并清理临时库。');
  await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')]);
  stopping = true;
} finally {
  await app?.close();
  await provider.close();
  // On a signal embedded-postgres already stops the child and removes the temporary cluster.
  if (!stopping) await db.stop();
}
