import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { readTraceRepository, traceHead } from '../server/trace-repository';
import { OperationError } from '../server/errors';

const temp: string[] = [];
afterEach(async () => {
  for (const root of temp.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'tj-trace-repo-'));
  temp.push(root);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: 'pipe',
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Fixture',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    }).trim();
  git('init', '--quiet', '--template=');
  async function put(path: string, content: string | Buffer) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  function commit() {
    git('add', '-f', '.');
    git('commit', '-qm', 'synthetic source');
    return git('rev-parse', 'HEAD');
  }
  return { root, git, put, commit };
}

test('reads one committed version and keeps exact UTF-8 paths and line numbers', async () => {
  const { root, git, put, commit } = await fixture();
  const path = 'src/离线 草稿.ts';
  const content = '// 保存草稿\nexport function save() {\n  if (!online) return;\n}\n';
  await put(path, content);
  await put('src/a.js', 'throw new Error("never run source");\n');
  const revision = commit();
  await put(path, 'staged modification');
  git('add', path);
  await put('src/a.js', 'worktree modification');
  await put('src/other.ts', 'untracked edit');
  const snapshot = await readTraceRepository(root, '离线 --output=other.ts; $(unused)');
  expect(snapshot).toEqual({
    revision,
    truncated: false,
    files: [
      { path, content },
      { path: 'src/a.js', content: 'throw new Error("never run source");\n' },
    ],
  });
  const updated = commit();
  expect(updated).not.toBe(revision);
  expect(await traceHead(root)).toBe(updated);
});

test('excludes dependency, generated, hidden, linked, binary and sensitive source', async () => {
  const { root, put, commit, git } = await fixture();
  await put('src/ok.ts', 'export const isOffline = true;');
  const base = commit();
  for (const path of [
    'vendor/lib.ts',
    'dist/app.js',
    'node_modules/x/a.js',
    'src/d.min.js',
    '.env.ts',
    'src/.private.ts',
    'src/secrets.ts',
    'src/config/dev.ts',
  ]) {
    await put(path, 'ignored');
  }
  await put('src/log.ts', 'const email = "synthetic@example.invalid";');
  await put('src/opts.ts', 'const apiKey =\n  "synthetic credential";');
  await put('src/user.ts', 'const dir = "/home/example/src";');
  await put('src/image.kt', Buffer.from([10, 0, 60, 98]));
  await put('src/invalid.ts', Buffer.from([255, 254, 253]));
  await put('src/g.ts', '// @generated\nexport const x = 0');
  await symlink('ok.ts', join(root, 'src', 'link.ts'));
  commit();
  git('update-index', '--add', '--cacheinfo', '160000,' + base + ',src/dependency.ts');
  git('commit', '-qm', 'synthetic submodule');
  const { files } = await readTraceRepository(root);
  expect(files).toEqual([{ path: 'src/ok.ts', content: 'export const isOffline = true;' }]);
});

test('limits file size and count and prioritizes a filename hint over tree order', async () => {
  const { root, put, commit } = await fixture();
  await put('a.ts', '// huge\n'.repeat(13000));
  await put('zzz/draft.ts', 'saveDraft();');
  for (let i = 0; i < 301; i++) await put('src/part' + i + '.ts', 'save();');
  commit();
  const snapshot = await readTraceRepository(root, 'draft');
  expect(snapshot.truncated).toBe(true);
  expect(snapshot.files.length).toBe(300);
  expect(snapshot.files[0].path).toBe('zzz/draft.ts');
  expect(snapshot.files.some((f) => f.path === 'a.ts')).toBe(false);
});

test('bounds total blob bytes even when many paths refer to a single object', async () => {
  const { root, put, commit } = await fixture();
  const content = 'const id = 1;\n'.repeat(6700);
  for (let i = 0; i < 50; i++) await put('src/part' + i + '.ts', content);
  commit();
  const { files, truncated } = await readTraceRepository(root);
  expect(truncated).toBe(true);
  expect(files).toHaveLength(Math.floor((4 * 1024 * 1024) / Buffer.byteLength(content)));
});

test('rejects nested, relative, bare and unreadable roots without exposing paths or git errors', async () => {
  const { root, put, commit } = await fixture();
  await expect(traceHead(root)).rejects.toBeInstanceOf(OperationError);
  await put('src/demo.ts', 'save();');
  commit();
  for (const dir of ['.', join(root, 'src'), join(root, '.git'), join(root, 'missing')]) {
    await expect(readTraceRepository(dir)).rejects.toMatchObject({
      statusCode: 503,
      message: expect.not.stringContaining(root),
    });
  }
});
