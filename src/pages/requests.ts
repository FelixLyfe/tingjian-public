import { demoTrace } from './trace';
import './demo.css';
import { z } from 'zod';
import { feedbackQuery, feedbackPageSize } from '../../shared/contracts';
import { improvementList } from '../../shared/improvements';
import { categories } from '../../shared/governance';
import {
  actor,
  engineer,
  product,
  space,
  seed,
  workspace,
  describeTheme,
  outcome,
  suggestion,
  type State,
} from './state';
import { write } from './actions';

function list(db: State, params: URLSearchParams) {
  const query = feedbackQuery.parse(Object.fromEntries(params));
  const q = query.q.toLowerCase();
  const rows = db.records
    .map((r) => r.row)
    .filter(
      (r) =>
        (!query.kind || r.kind === query.kind) &&
        [r.content, r.category].some((text) => text.toLowerCase().includes(q)),
    );
  const counts = { 全部: rows.length, 待处理: 0, 待归因: 0, 已归因: 0 };
  for (const row of rows) counts[row.status]++;
  const items = rows.filter((r) => !query.status || r.status === query.status);
  const total = items.length;
  const focus = items.findIndex((r) => r.id === query.focus);
  const page =
    focus >= 0
      ? Math.floor(focus / feedbackPageSize)
      : Math.min(query.page ?? 0, Math.max(0, Math.ceil(total / feedbackPageSize) - 1));
  const start = page * feedbackPageSize;
  return {
    items: items.slice(start, start + feedbackPageSize),
    counts,
    total,
    page,
    hasPrev: page > 0,
    hasNext: start + feedbackPageSize < total,
    matched: !query.focus || focus >= 0,
  };
}

function read(db: State, path: string) {
  const [endpoint, query] = path.split('?');
  switch (endpoint) {
    case '/session':
      return { actor, username: 'product', space: space.id };
    case '/spaces':
      return { spaces: [space] };
    case '/source':
      return {
        mode: 'synthetic',
        stopped: false,
        syncing: false,
        expiresAt: null,
        lastAttemptAt: db.started,
        lastSuccessAt: db.started,
        result: null,
      };
    case '/feedback':
      return list(db, new URLSearchParams(query));
    case '/feedback/basis':
      return { items: db.records.map((r) => r.row) };
    case '/governance/config':
      return {
        enabled: true,
        canManageThemes: true,
        members: [product],
        executors: [engineer],
        categories,
        taxonomyVersion: 'demo',
      };
    case '/verification/config':
      return { actor, verifiers: [product], themeVerifiers: [product], expiresAt: null };
    case '/themes':
      return db.themes.map((t) => describeTheme(db, t));
    case '/improvements':
      return db.improvements;
  }
  const [, resource, id, part] = endpoint.split('/');
  const entry = db.records.find((r) => r.row.id === id);
  if (resource === 'feedback' && entry) {
    if (part === 'trace') return demoTrace(entry);
    if (part === 'analysis') return suggestion(entry);
    if (part === 'governance') return entry.governance;
    if (part === 'outcome') return outcome(db, entry);
    if (!part) return entry.row;
  }
  throw new Error('演示记录不可用，请重置演示。');
}

// A tab owns its own copy. Mutations become visible only after their response passes the same schema as the server.
const key = 'tingjian-public:product:v1';
function restore() {
  try {
    const saved = sessionStorage.getItem(key);
    if (saved) return workspace.parse(JSON.parse(saved));
  } catch {
    /* Old fixtures or blocked storage: start with fresh synthetic data. */
  }
  return seed();
}

export function createDemo(initial: State, persist: (value: State) => void) {
  let db = initial;
  return function request<T>(path: string, schema: z.ZodType<T>, options: RequestInit = {}) {
    options.signal?.throwIfAborted();
    if (!options.method || options.method === 'GET') return schema.parse(read(db, path));
    if (options.method !== 'POST' || typeof options.body !== 'string') throw new Error('演示仅支持产品负责人的操作。');
    const next = structuredClone(db);
    try {
      const response = schema.parse(write(next, path, JSON.parse(options.body)));
      persist(next);
      db = next;
      return response;
    } catch (error) {
      if (error instanceof z.ZodError) throw new Error('请检查必填内容、时间和输入长度。');
      throw error;
    }
  };
}
let demo: ReturnType<typeof createDemo> | undefined;
export function request<T>(path: string, schema: z.ZodType<T>, options: RequestInit) {
  demo ??= createDemo(restore(), (value) => {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* In-memory use is still available. */
    }
  });
  return demo(path, schema, options);
}
export function resetDemo() {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* No persistent storage for this tab. */
  }
  location.reload();
}

export function demoTarget(step: 'themes' | 'improvements') {
  const item = request('/improvements', improvementList, {}).findLast((a) => a.title === '优先加载缩略图');
  return step === 'themes' ? (item?.themeIds[0] ?? '') : (item?.id ?? '');
}
