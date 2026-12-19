import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { isSafeTraceText, readTraceHistory, readTraceRepository } from '../server/trace-repository';

const temp: string[] = [];
afterEach(async () => {
  for (const root of temp.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'tj-trace-history-'));
  temp.push(root);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: 'pipe',
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Synthetic Author',
        GIT_AUTHOR_EMAIL: 'author@example.invalid',
        GIT_COMMITTER_NAME: 'Synthetic Committer',
        GIT_COMMITTER_EMAIL: 'committer@example.invalid',
      },
    }).trim();
  git('init', '--quiet', '--template=');
  const path = '离线 [ab].ts';
  async function commit(subject: string, content: string, name = path) {
    await writeFile(join(root, name), content + '\n');
    git('add', '.');
    git('commit', '-qm', subject);
    return git('rev-parse', 'HEAD');
  }
  return { root, path, git, commit };
}

test('returns real, literal-path diffs from the pinned commit, ignoring later commits and workspace edits', async () => {
  const { root, path, git, commit } = await fixture();
  const first = await commit('初始化', 'return true;');
  const changed = await commit('允许离线保存', 'return online;');
  await commit('无关提交', 'unrelated', '离线 a.ts');
  const snapshot = await readTraceRepository(root);
  await commit('下一版本', 'future');
  await writeFile(join(root, path), 'staged');
  git('add', '.');
  await writeFile(join(root, path), 'workspace');
  await writeFile(join(root, '.gitattributes'), '*.ts diff=synthetic filter=synthetic\n');
  git('config', 'diff.external', 'false');
  git('config', 'diff.synthetic.textconv', 'false');
  git('config', 'diff.synthetic.command', 'false');
  git('config', 'filter.synthetic.clean', 'false');
  git('config', 'filter.synthetic.required', 'true');
  const history = await readTraceHistory(root, snapshot, path);
  expect(history).toEqual([
    {
      commit: changed,
      path,
      date: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
      subject: '允许离线保存',
      patch: '@@ -1 +1 @@\n-return true;\n+return online;',
    },
    { commit: first, path, date: expect.any(String), subject: '初始化', patch: '@@ -0,0 +1 @@\n+return true;' },
  ]);
});

test('checks both sides of each diff and hides sensitive subjects and identity data', async () => {
  const { root, path, commit } = await fixture();
  await commit('初始化', 'const secret = "private value";\nreturn true;');
  await commit('移除凭据', 'return true;');
  const safe = await commit('token=do-not-send', 'return online;');
  const recent = await commit('someone@example.invalid ' + root, 'return offline;');
  const result = await readTraceHistory(root, await readTraceRepository(root), path);
  expect(result.map((r) => r.commit)).toEqual([recent, safe]);
  expect(result.every((r) => r.subject === '已隐藏提交说明')).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(/private value|do-not-send|@example|Synthetic/);
  expect(JSON.stringify(result)).not.toContain(root);
});

test('screens path hints and model text as well as historical source', async () => {
  const { root, path, commit } = await fixture();
  await commit('新增', 'return true;', 'apiKey=value.ts');
  await commit('新增', 'return true;', 'ghp_abcdefghijklm.ts');
  await commit('新增', 'return true;');
  const snapshot = await readTraceRepository(root);
  expect(snapshot.files.map((f) => f.path)).toEqual([path]);
  expect(isSafeTraceText('src/workspace/editNote.ts')).toBe(true);
  expect(isSafeTraceText('核对 draft.ts 中的离线保存')).toBe(true);
  for (const value of ['token=private', 'someone@example.invalid', '/tmp/checkout', 'C:\\work\\app', '代码\u202e'])
    expect(isSafeTraceText(value)).toBe(false);
});

test('caps history and excerpts and rejects paths or revisions outside the allowed snapshot', async () => {
  const { root, path, commit } = await fixture();
  for (let i = 0; i < 4; i++) await commit('草稿'.repeat(100), ('return online(' + i + ');\n').repeat(100));
  const snapshot = await readTraceRepository(root);
  const result = await readTraceHistory(root, snapshot, path);
  expect(result).toHaveLength(3);
  expect(result.every((r) => r.patch.length <= 1200 && r.subject.length === 140)).toBe(true);
  for (const name of ['../a.ts', '/tmp/a.ts', ':(glob)*.ts', 'unknown.ts', '--help'])
    await expect(readTraceHistory(root, snapshot, name)).rejects.toMatchObject({ statusCode: 400 });
  await expect(readTraceHistory(root, { ...snapshot, revision: '--help' }, path)).rejects.toMatchObject({
    statusCode: 400,
  });
  await expect(readTraceHistory(root, snapshot, path, AbortSignal.abort())).rejects.toMatchObject({
    name: 'AbortError',
  });
  await expect(readTraceHistory(join(root, 'missing'), snapshot, path)).rejects.toMatchObject({
    statusCode: 503,
    message: expect.not.stringContaining(root),
  });
});
