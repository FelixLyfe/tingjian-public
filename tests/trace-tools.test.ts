import { describe, expect, it } from 'vitest';
import type { TraceSnapshot } from '../shared/trace.js';
import { searchCode, traceCalls } from '../shared/trace-tools.js';

function snapshot(files: Record<string, string>): TraceSnapshot {
  return {
    revision: 'fixture',
    truncated: false,
    files: Object.entries(files).map(([path, content]) => ({ path, content })),
  };
}

describe('searchCode', () => {
  it('uses literal case-insensitive matching and preserves the exact source line', () => {
    const repo = snapshot({ 'gui.vue': 'header\r\n  toast("保存失败 [A+B]");  \r\nfooter' });
    expect(searchCode(repo, '[a+b]')).toEqual([{ path: 'gui.vue', line: 2, text: '  toast("保存失败 [A+B]");  ' }]);
    for (const query of ['.*', ' ', 'a'.repeat(129), 'header\n  toast']) expect(searchCode(repo, query)).toEqual([]);
  });

  it('limits work and output in deterministic snapshot order', () => {
    const repo = snapshot({
      'oversize.ts': 'x'.repeat(100000),
      'file.ts': Array(25).fill('x').join('\n'),
    });
    expect(searchCode(repo, 'x')).toEqual(
      Array.from({ length: 8 }, (_, i) => ({ path: 'file.ts', line: i + 1, text: 'x' })),
    );
  });
});

describe('traceCalls', () => {
  it('follows two hops in both directions, resolving aliases, index modules and JS specifiers', () => {
    const repo = snapshot({
      'ui/editor.ts':
        "import { submit as persist } from '../service';\r\nexport const edit = (id: string) => {\r\n  return persist(id);  \r\n};",
      'service/index.ts':
        "import {\n  write,\n} from './disk.js';\nexport async function submit(id: string): Promise<void> {\n  await write(id);\n}",
      'service/disk.ts': '\nexport const write = async id => store.put(id);',
    });
    const edges = [
      {
        caller: 'edit',
        callee: 'submit',
        path: 'ui/editor.ts',
        line: 3,
        text: '  return persist(id);  ',
        targetPath: 'service/index.ts',
        targetLine: 4,
      },
      {
        caller: 'submit',
        callee: 'write',
        path: 'service/index.ts',
        line: 5,
        text: '  await write(id);',
        targetPath: 'service/disk.ts',
        targetLine: 2,
      },
    ];
    expect(traceCalls(repo, 'edit')).toEqual(edges);
    expect(traceCalls(repo, 'write')).toEqual([...edges].reverse());
    expect(traceCalls(repo, 'submit')).toEqual(expect.arrayContaining(edges));
  });

  it('distinguishes definitions with the same name and refuses ambiguous module paths', () => {
    const repo = snapshot({
      'a.ts': 'export function save() {}',
      'b.ts': 'export function save() {}',
      'page.ts': "import {save} from './a';\nfunction edit(){ save(); }",
      'other.ts': "import {save} from './b';\nfunction archive(){ save(); }",
    });
    expect(traceCalls(repo, 'save')).toEqual([]);
    expect(traceCalls(repo, 'edit')).toMatchObject([{ caller: 'edit', targetPath: 'a.ts' }]);
    repo.files.push({ path: 'a.js', content: 'export function save() {}' });
    expect(traceCalls(repo, 'edit')).toEqual([]);
  });

  it('skips shadowed, external, unimported, type-only and private symbols', () => {
    const repo = snapshot({
      'defs.ts':
        'function hidden() {} export function reset() {} export function draft() {} export function update() {}',
      'page.ts': `import { hidden, type reset, update } from './defs';
import { draft } from 'external';
function trigger() { hidden(); reset(); draft(); }
function shadow(update: () => void) { update(); }
function other() { const update = noop; update(); }`,
      'free.js': 'function loose() { update(); }',
    });
    for (const name of ['trigger', 'update', 'loose', 'notFound', '.*']) expect(traceCalls(repo, name)).toEqual([]);
  });

  it('excludes colliding import aliases and does not match partial identifiers', () => {
    const repo = snapshot({
      'a.ts': 'export function save() {}',
      'b.ts': 'export function write() {}',
      'app.ts': "import {save} from './a';\nimport {write as save} from './b';\nfunction submit() { save(); }",
      'c.ts': "import {save} from './a';\nfunction edit() { 暂存save(); }",
    });
    expect(traceCalls(repo, 'submit')).toEqual([]);
    expect(traceCalls(repo, 'edit')).toEqual([]);
  });

  it('excludes fake calls and declarations in comments, strings, regexes and member access', () => {
    const repo = snapshot({
      'a.js': [
        'function save() {}',
        '/* function save() {}',
        '   save(); */',
        'function edit() {',
        '  // save();',
        '  "save()"; `save()`; /save()/; save;',
        '  ui.save(); ui?.save(); new save();',
        '  const ratio = a / b; // save();',
        '  save(); save();',
        '}',
      ].join('\n'),
    });
    expect(traceCalls(repo, 'save')).toMatchObject([{ caller: 'edit', line: 9, text: '  save(); save();' }]);
  });

  it('never attributes a nested function body to an enclosing function or an unbalanced source', () => {
    const repo = snapshot({
      'nested.ts': [
        'function save() {}',
        'function callback() { run(() => save()); }',
        'function outer() { function inner() { save(); } }',
        'function create() { return { run() { save(); } }; }',
      ].join('\n'),
      'bad.ts': 'function start() { next(); } function next() {',
    });
    expect(traceCalls(repo, 'save')).toEqual([]);
    expect(traceCalls(repo, 'start')).toEqual([]);
  });

  it('terminates cycles and does not widen to sibling callers through a shared dependency', () => {
    const repo = snapshot({
      'a.ts': [
        'function edit() { a(); }',
        'function a() { b(); }',
        'function b() { a(); }',
        'function other() { b(); }',
      ].join('\n'),
    });
    expect(traceCalls(repo, 'edit').map(({ caller, callee }) => [caller, callee])).toEqual([
      ['edit', 'a'],
      ['a', 'b'],
      ['b', 'a'],
    ]);
  });

  it('caps deep chains at eight edges', () => {
    const repo = snapshot({
      'many.ts': Array.from({ length: 30 }, (_, i) => `function f${i}() { f${i + 1}(); }`).join('\n'),
    });
    expect(traceCalls(repo, 'f0').map(({ line }) => line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});
