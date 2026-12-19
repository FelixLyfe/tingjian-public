import { execFile } from 'node:child_process';
import { devNull } from 'node:os';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import type { TraceSnapshot } from '../shared/trace.js';
import { OperationError } from './errors.js';
import { containsSensitiveText } from './privacy.js';

const run = promisify(execFile);
const maxFiles = 300;
const maxFileBytes = 96 * 1024;
const maxBytes = 4 * 1024 * 1024;
const unavailable = () =>
  new OperationError(503, '无法读取业务仓库，请检查本机 Git、仓库根目录、HEAD 提交和读取权限。');

// Read objects directly. Do not inherit Git overrides, invoke filters, fetch missing objects or read the worktree.
async function git(
  root: string,
  args: string[],
  maxBuffer: number,
  input?: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (!isAbsolute(root) || root.startsWith('//') || root.startsWith('\\\\')) throw unavailable();
  try {
    const command = run(
      'git',
      [
        '--no-pager',
        '--no-replace-objects',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.hooksPath=' + devNull,
        '-c',
        'protocol.allow=never',
        '-C',
        root,
        ...args,
      ],
      {
        encoding: 'buffer',
        timeout: 5000,
        signal,
        killSignal: 'SIGKILL',
        maxBuffer,
        windowsHide: true,
        env: {
          PATH: process.env.PATH,
          LC_ALL: 'C',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: devNull,
          GIT_OPTIONAL_LOCKS: '0',
          GIT_NO_LAZY_FETCH: '1',
          GIT_ALLOW_PROTOCOL: '',
          GIT_TERMINAL_PROMPT: '0',
        },
      },
    );
    // A failed process can close the input pipe before the write completes. Reject via its exit status.
    command.child.stdin?.on('error', () => {}).end(input);
    return (await command).stdout;
  } catch {
    signal?.throwIfAborted();
    // stderr and native spawn errors may contain local paths and configuration.
    throw unavailable();
  }
}

export async function traceHead(root: string, signal?: AbortSignal): Promise<string> {
  const result = await git(
    root,
    ['rev-parse', '--is-inside-work-tree', '--show-prefix', '--verify', 'HEAD^{commit}'],
    16 * 1024,
    undefined,
    signal,
  );
  // Only the repository root has an empty prefix. Do not silently ascend to a parent project.
  const match = /^true\n\n([a-f0-9]{40}|[a-f0-9]{64})\n$/.exec(result.toString());
  if (!match) throw unavailable();
  return match[1];
}

const source =
  /\.(?:[cm]?[jt]sx?|vue|svelte|html|css|scss|less|java|kt|kts|scala|py|go|rs|rb|php|swift|dart|c|cpp|cc|h|hpp|cs|m|mm|sql|graphql)$/i;
const ignoredDirectory =
  /(?:^|\/)(?:\.|(?:node_modules|vendor|third[_-]?party|dist|build|out|target|generated|coverage|__generated__|obj|bin|bower_components)\/)/i;
const excluded =
  /\.(?:min|bundle|gen|generated|pb|g|d)\.|(?:^|[./_-])(?:env|secrets?|credentials?|passwords?|tokens?|keys?|config)(?:[./_-]|$)/i;
const unsafeText = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
const credential =
  /(?:pass(?:word|wd)|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|credentials?)['"]?\s*[:=]/i;
const sensitive =
  /BEGIN [\w ]*PRIVATE KEY|(?:bearer|basic)\s+\S+|:\/\/[^/\s]+@|(?:gh[pousr]_|github_pat_|sk-)[\w-]{10,}|[A-Za-z0-9_+/=-]{48,}|\/(?:Users|home)\/|[a-z]:\\Users\\/i;
const localPath = /(?:^|[^\w./-])\/(?:private|tmp|etc|mnt|opt|root|srv|var|Volumes|workspace)\/|[A-Za-z]:[\\/](?!\/)|\\\\[\w.-]+\\/i;

function readable(bytes: Buffer) {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return;
  }
  if (localPath.test(text) || unsafeText.test(text) || /(?:@generated|code generated .*do not edit)/i.test(text)) return;
  // Skip the entire file, including multi-line values. Never move line numbers by deleting individual lines.
  for (const line of text.split('\n')) {
    if (line.length > 1200 || credential.test(line) || sensitive.test(line) || containsSensitiveText(line)) return;
  }
  return text;
}

export function isSafeTraceText(value: string): boolean {
  return readable(Buffer.from(value)) !== undefined;
}

function allowedPath(path: string) {
  return (
    path.length <= 240 &&
    !isAbsolute(path) &&
    !/[\\\t\r\n\ufffd]/.test(path) &&
    !unsafeText.test(path) &&
    !localPath.test(path) &&
    source.test(path) &&
    !ignoredDirectory.test(path) &&
    !excluded.test(path) &&
    !sensitive.test(path) &&
    !credential.test(path) &&
    !containsSensitiveText(path)
  );
}

export async function readTraceRepository(root: string, focus = ''): Promise<TraceSnapshot> {
  const revision = await traceHead(root);
  const tree = await git(root, ['ls-tree', '-rlz', '--full-tree', revision], 8 * 1024 * 1024);
  const words = new Set(
    focus
      .slice(0, 512)
      .toLowerCase()
      .match(/[\p{L}\p{N}]{2,}/gu)
      ?.slice(0, 16),
  );
  const candidates: Array<{ path: string; id: string; size: number; score: number }> = [];
  let truncated = false;
  for (const row of tree.toString().split('\0')) {
    // Regular files only. In particular, ignore symlinks (120000) and submodules (160000).
    const entry = /^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64}) +(\d+)\t(.+)$/.exec(row);
    if (!entry) continue;
    const [, id, length, path] = entry;
    if (!allowedPath(path)) continue;
    const size = Number(length);
    if (!size) continue;
    if (size > maxFileBytes) {
      truncated = true;
      continue;
    }
    const name = path.toLowerCase();
    let score = 0;
    for (const word of words) if (name.includes(word)) score++;
    candidates.push({ path, id, size, score });
  }

  let remaining = maxBytes;
  const selected = [];
  for (const file of candidates.sort((a, b) => b.score - a.score)) {
    if (selected.length === maxFiles) break;
    if (file.size > remaining) continue;
    remaining -= file.size;
    selected.push(file);
  }
  const files = await readBlobs(root, selected);
  return { revision, files, truncated: truncated || files.length < candidates.length };
}

async function readBlobs(root: string, selected: { path: string; id: string; size: number }[], signal?: AbortSignal) {
  const files: Array<{ path: string; content: string }> = [];
  if (selected.length) {
    // Batch keys are validated object IDs, never paths, expressions or search terms.
    const batch = await git(
      root,
      ['cat-file', '--batch'],
      maxBytes + maxFiles * 128,
      selected.map((f) => f.id + '\n').join(''),
      signal,
    );
    let offset = 0;
    for (const { id, path, size } of selected) {
      const end = batch.indexOf(10, offset);
      if (end < 0 || batch.toString('ascii', offset, end) !== `${id} blob ${size}`) throw unavailable();
      offset = end + 1 + size;
      if (batch[offset++] !== 10) throw unavailable();
      const content = readable(batch.subarray(end + 1, end + 1 + size));
      if (content) files.push({ path, content });
    }
  }
  return files;
}

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export async function readTraceHistory(root: string, snapshot: TraceSnapshot, path: string, signal?: AbortSignal) {
  if (!objectId.test(snapshot.revision) || !allowedPath(path) || !snapshot.files.some((f) => f.path === path))
    throw new OperationError(400, '只能查看当前代码快照中已收录文件的历史。');

  // Check the configured root, but never resolve the history against a newer HEAD.
  await traceHead(root, signal);
  const options = [
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--no-renames',
    '--no-notes',
    '--no-show-signature',
    '--no-decorate',
    '--first-parent',
    '--root',
  ];
  const log = await git(
    root,
    [
      '--literal-pathspecs',
      'log',
      ...options,
      '--no-abbrev',
      '--raw',
      '-z',
      '-3',
      '--format=%H%x00%cI%x00%s',
      snapshot.revision,
      '--',
      path,
    ],
    64 * 1024,
    undefined,
    signal,
  );
  const fields = log.toString().split('\0');
  const changes = [];
  const ids = new Set<string>();
  for (let i = 0; i + 4 < fields.length && changes.length < 3; i += 5) {
    const [commit, timestamp, title, raw, name] = fields.slice(i, i + 5);
    const match = /^\n:(000000|100644|100755) 100(?:644|755) ([a-f0-9]+) ([a-f0-9]+) ([AM])$/.exec(raw);
    if (!match || name !== path || !objectId.test(commit) || !objectId.test(match[2]) || !objectId.test(match[3]))
      break;
    const added = match[4] === 'A';
    const before = added ? '' : match[2];
    const after = match[3];
    if (before) ids.add(before);
    ids.add(after);
    const time = Date.parse(timestamp);
    if (!Number.isFinite(time)) throw unavailable();
    const date = new Date(time).toISOString();
    const subject = title.trim() && isSafeTraceText(title) ? title.trim().slice(0, 140) : '已隐藏提交说明';
    changes.push({ commit, date, subject, before, after });
    if (added) break; // Do not cross a deletion and later re-use of this name.
  }
  if (!ids.size) return [];

  // Screen both complete versions before diffing. Deleted secrets and unchanged context matter too.
  const sizes = await git(root, ['cat-file', '--batch-check'], 2048, [...ids].join('\n') + '\n', signal);
  const selected = [];
  for (const row of sizes.toString().split('\n')) {
    const [id, type, length] = row.split(' ');
    const size = Number(length);
    if (ids.has(id) && type === 'blob' && size > 0 && size <= maxFileBytes) selected.push({ id, size, path: id });
  }
  const safe = new Set<string>();
  for (const file of await readBlobs(root, selected, signal)) {
    if (!localPath.test(file.content)) safe.add(file.path);
  }
  const result = [];
  for (const { commit, date, subject, before, after } of changes) {
    if (!safe.has(after) || (before && !safe.has(before))) continue;
    const diff = await git(
      root,
      ['--literal-pathspecs', 'show', ...options, '--format=', '-U1', commit, '--', path],
      maxFileBytes * 6,
      undefined,
      signal,
    );
    const text = diff.toString();
    const start = text.indexOf('\n@@ ');
    if (start < 0) continue;
    const patch = text.slice(start + 1, start + 1201).replace(/\n$/, '');
    result.push({ commit, path, date, subject, patch });
  }
  return result;
}
