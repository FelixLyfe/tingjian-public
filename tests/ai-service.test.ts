import { createServer, type RequestListener } from 'node:http';
import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { complete, validModelEndpoint } from '../server/ai-service';
import { analyzeFeedback, probeSettings, type ProbeSettings } from '../server/model';
import { readConfig } from '../server/config';

afterEach(() => vi.unstubAllEnvs());
const output = { summary: '登录失败', demands: [{ text: '登录失败', category: '账号与隐私', evidence: '登录失败' }], overflow: false };
const modelConfig = { DATABASE_URL: 'postgres://localhost/isolated_test', MODEL_ID: 'synthetic-model', MODEL_API_KEY: 'synthetic-key',
  MODEL_TERMS_CONFIRMED: 'true' as const, MODEL_MAX_CALLS: 5, MODEL_INPUT_PRICE_USD_PER_MILLION: 1, MODEL_OUTPUT_PRICE_USD_PER_MILLION: 1, MODEL_BUDGET_USD: 1 };
async function fixture(handler: RequestListener, run: (settings: ProbeSettings) => Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw Error('Missing address');
  try { await run({ ...modelConfig, MODEL_BASE_URL: `http://127.0.0.1:${address.port}/api/v1/` }); }
  finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}
const event = (data: unknown) => `data: ${JSON.stringify(data)}\r\n\r\n`;
const delta = (content: string, finish_reason: string | null = null) => ({ model: 'returned-model', choices: [{ index: 0, delta: { content }, finish_reason }] });
const jsonCompletion = (content = JSON.stringify(output)) => ({ model: 'returned-model', choices: [{ index: 0, message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 40 } });

test('streaming transport handles fragmented UTF-8, reasoning, heartbeats, usage and the documented request contract', async () => {
  await fixture(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    expect(req.url).toBe('/api/v1/chat/completions');
    expect(req.headers.authorization).toBe('Bearer synthetic-key');
    expect(req.headers['x-request-id']).toMatch(/^[a-f0-9-]{36}$/);
    expect(JSON.parse(body)).toMatchObject({ stream: true, store: false, max_tokens: 1500, model: 'synthetic-model',
      messages: [{ role: 'system' }, { role: 'user', content: JSON.stringify({ feedback: '登录失败' }) }] });
    expect(JSON.parse(body).tools).toBeUndefined();
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    const chunks = '\uFEFF: heartbeat\r\n\r\n' + event({ choices: [{ index: 0, delta: { reasoning_content: 'private-reasoning' } }] })
      + event(delta(JSON.stringify(output))) + event(delta('', 'stop'))
      + event({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 40 } }) + 'data: [DONE]\r\n\r\n';
    for (const byte of Buffer.from(chunks)) { res.write(Buffer.from([byte])); await setImmediate(); }
    res.end();
  }, async settings => {
    const result = await analyzeFeedback(settings, '登录失败', AbortSignal.timeout(5000));
    expect(result).toEqual({ result: output, model: 'returned-model', usage: { inputTokens: 20, outputTokens: 40 } });
    expect(JSON.stringify(result)).not.toContain('private-reasoning');
  });
});

test.each(['true', 'false'] as const)('accepts non-stream JSON when MODEL_STREAM=%s', async mode => {
  await fixture(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    expect(JSON.parse(body).stream).toBe(mode === 'true');
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(jsonCompletion()));
  }, async settings => expect(await analyzeFeedback({ ...settings, MODEL_STREAM: mode }, '登录失败', AbortSignal.timeout(2000))).toMatchObject({ result: output }));
});

test.each([
  { status: 200, body: { error: { code: 'invalid_api_key', message: 'private-key-and-body' } }, expected: 401 },
  { status: 200, body: { error: { code: 'unknown', message: 'private-key-and-body' } }, expected: 502 },
  { status: 401, body: { message: 'private-key-and-body' }, expected: 401 },
  { status: 403, body: { message: 'private-key-and-body' }, expected: 403 },
  { status: 429, body: { message: 'private-key-and-body' }, expected: 429 },
])('sanitizes gateway errors without retries: $status / $expected', async scenario => {
  let calls = 0;
  await fixture((_req, res) => { calls++; res.writeHead(scenario.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(scenario.body)); }, async settings => {
    await expect(analyzeFeedback(settings, '登录失败', AbortSignal.timeout(2000))).rejects.toMatchObject({ statusCode: scenario.expected, message: 'Model service request failed' });
    expect(calls).toBe(1);
  });
});

test.each([
  event(delta(JSON.stringify(output), 'stop')), // Missing DONE: disconnected transport.
  event(delta(JSON.stringify(output), 'length')) + 'data: [DONE]\n\n',
  event(delta('', 'stop')) + 'data: [DONE]\n\n',
  'data: not-json\n\ndata: [DONE]\n\n',
  event({ error: { code: 'invalid_api_key', message: 'private-body' } }),
  'data: ' + 'x'.repeat(2 * 1024 * 1024),
])('rejects incomplete, invalid or oversized stream %#', async body => {
  await fixture((_req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(body); }, async settings => {
    await expect(analyzeFeedback(settings, '登录失败', AbortSignal.timeout(3000))).rejects.toThrow('Model service request failed');
  });
});

test('an absolute abort interrupts a response that keeps sending bytes without a newline', async () => {
  let calls = 0;
  await fixture((_req, res) => {
    calls++; res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: ');
    const timer = setInterval(() => res.write(' '), 10); res.on('close', () => clearInterval(timer));
  }, async settings => {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 150); const start = Date.now();
    try { await expect(analyzeFeedback(settings, '登录失败', controller.signal)).rejects.toThrow(); }
    finally { clearTimeout(timer); }
    expect(Date.now() - start).toBeLessThan(1500); expect(calls).toBe(1);
  });
});

test('redirects never forward a gateway key or trigger another request', async () => {
  let calls = 0;
  await fixture((req, res) => { calls++; res.writeHead(307, { location: `http://${req.headers.host}/redirect-target` }); res.end(); }, async settings => {
    await expect(complete(settings, 'test', 'synthetic', 128, AbortSignal.timeout(2000))).rejects.toThrow(); expect(calls).toBe(1);
  });
});

test('remote model endpoints require HTTPS; loopback supports local development', () => {
  for (const url of ['http://untrusted.example/v1', 'http://localhost.evil.example/api/v1', 'https://user:key@example.com/v1', 'https://example.com/v1?key=secret', 'https://example.com/v1#fragment']) expect(validModelEndpoint(url)).toBe(false);
  expect(validModelEndpoint('http://127.0.0.1:1234/v1')).toBe(true);
  expect(validModelEndpoint('https://approved.example/v1')).toBe(true);
});

test('invalid model settings fail startup instead of silently disabling a configured channel', () => {
  for (const [key, value] of Object.entries({ ...modelConfig, MODEL_BASE_URL: 'https://model.example/v1', DEMO_USERNAME: 'test', DEMO_PASSWORD: 'synthetic-long-password', SESSION_SECRET: 'synthetic-session-secret-with-32-characters' })) vi.stubEnv(key, String(value));
  vi.stubEnv('DEMO_ACCOUNTS', JSON.stringify([{ id: 'synthetic-product', username: 'test', password: 'synthetic-long-password', name: '测试账号', role: 'product' }]));
  expect(readConfig().modelSettings?.MODEL_ID).toBe('synthetic-model');
  vi.stubEnv('MODEL_API_KEY', ''); expect(() => readConfig()).toThrow('Missing or invalid model configuration');
  expect(probeSettings.safeParse({ ...modelConfig, MODEL_BASE_URL: 'https://example.com/v1', MODEL_TIMEOUT_SECONDS: 301 }).success).toBe(false);
});

test('missing dollar prices require explicit provider quota mode; local budget remains strict by default', () => {
  const { MODEL_INPUT_PRICE_USD_PER_MILLION, MODEL_OUTPUT_PRICE_USD_PER_MILLION, MODEL_BUDGET_USD, ...noPrices } = modelConfig;
  const base = { ...noPrices, MODEL_BASE_URL: 'https://model.example/v1' };
  expect(probeSettings.safeParse(base).success).toBe(false);
  expect(probeSettings.safeParse({ ...base, MODEL_BILLING_MODE: 'local_budget' }).success).toBe(false);
  expect(probeSettings.safeParse({ ...base, MODEL_BILLING_MODE: 'provider_quota' }).success).toBe(true);
});
