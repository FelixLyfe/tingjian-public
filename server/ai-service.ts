import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const maxResponseBytes = 2 * 1024 * 1024;

export function validModelEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    return url.protocol === 'https:' || (url.protocol === 'http:' && loopbackHosts.has(url.hostname));
  } catch { return false; }
}

// Only application-owned messages leave the transport. Never include gateway error bodies.
export class ModelServiceError extends Error {
  constructor(public readonly statusCode: number = 502) { super('Model service request failed'); }
}
const usageSchema = z.object({ prompt_tokens: z.number().int().nonnegative().nullish(), completion_tokens: z.number().int().nonnegative().nullish() });
const chunkSchema = z.object({
  model: z.string().min(1).max(200).optional(), usage: usageSchema.nullish(),
  choices: z.array(z.object({
    index: z.number().int().optional(), finish_reason: z.string().nullish(),
    delta: z.object({ content: z.string().nullish() }).optional(),
    message: z.object({ content: z.string().nullish() }).optional(),
  })),
});

function parseChunk(raw: unknown) {
  if (raw && typeof raw === 'object' && 'error' in raw && raw.error) {
    const error = raw.error;
    const invalidKey = typeof error === 'object' && 'code' in error && error.code === 'invalid_api_key';
    throw new ModelServiceError(invalidKey ? 401 : 502);
  }
  const parsed = chunkSchema.safeParse(raw);
  if (!parsed.success) throw new ModelServiceError();
  return parsed.data;
}
function parseJSON(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new ModelServiceError(); }
}

export interface CompletionSettings {
  MODEL_BASE_URL: string; MODEL_API_KEY: string; MODEL_ID: string; MODEL_STREAM?: 'true' | 'false';
}

/** Chat Completions transport. Input scope, quota and deadline belong to the caller. */
export async function complete(settings: CompletionSettings, system: string, content: string, maxTokens: number, signal: AbortSignal) {
  return completeContext(settings, system, { feedback: content }, maxTokens, signal);
}

export async function completeContext(settings: CompletionSettings, system: string, context: unknown, maxTokens: number, signal: AbortSignal) {
  if (!validModelEndpoint(settings.MODEL_BASE_URL)) throw new ModelServiceError();
  const response = await fetch(`${settings.MODEL_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: `Bearer ${settings.MODEL_API_KEY}`, 'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json', 'x-request-id': randomUUID() },
    body: JSON.stringify({ model: settings.MODEL_ID, stream: settings.MODEL_STREAM !== 'false', store: false,
      max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(context) }] }),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new ModelServiceError(response.ok ? 502 : response.status);
  }
  const streaming = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'text/event-stream';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, buffer = '', text = '', model = settings.MODEL_ID;
  let finish: string | null | undefined, done = false;
  let usage: { inputTokens: number | null; outputTokens: number | null } = { inputTokens: null, outputTokens: null };
  function consume(raw: unknown) {
    const chunk = parseChunk(raw);
    if (chunk.model) model = chunk.model;
    if (chunk.usage) usage = { inputTokens: chunk.usage.prompt_tokens ?? null, outputTokens: chunk.usage.completion_tokens ?? null };
    const choice = chunk.choices.find(item => (item.index ?? 0) === 0);
    if (!choice) return;
    const part = streaming ? choice.delta?.content : choice.message?.content;
    if (part) text += part;
    if (choice.finish_reason != null) finish = choice.finish_reason;
  }
  function consumeEvents() {
    // Preserve incomplete lines and UTF-8 characters across network chunks.
    let boundary: RegExpExecArray | null;
    while (!done && (boundary = /\r?\n\r?\n/.exec(buffer))) {
      const event = buffer.slice(0, boundary.index); buffer = buffer.slice(boundary.index + boundary[0].length);
      const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
      if (!data) continue;
      if (data.trim() === '[DONE]') { done = true; break; }
      consume(parseJSON(data));
    }
  }
  try {
    while (!done) {
      const part = await reader.read();
      if (part.done) {
        buffer += decoder.decode();
        if (streaming) consumeEvents();
        break;
      }
      bytes += part.value.byteLength;
      if (bytes > maxResponseBytes) throw new ModelServiceError();
      buffer += decoder.decode(part.value, { stream: true });
      if (streaming) consumeEvents();
    }
    if (!streaming) consume(parseJSON(buffer));
    signal.throwIfAborted();
    if ((streaming && !done) || finish !== 'stop' || !text.trim()) throw new ModelServiceError();
    return { text, model, usage };
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
