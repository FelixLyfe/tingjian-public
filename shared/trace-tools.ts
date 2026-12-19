import type { TraceCall, TraceSnapshot } from './trace.js';

type Hit = { path: string; line: number; text: string };
const limit = 8;

// Match the repository reader's budget even when called directly with an in-memory fixture.
function* sources(snapshot: TraceSnapshot) {
  let remaining = 4 * 1024 * 1024;
  for (const file of snapshot.files.slice(0, 300)) {
    if (file.content.length > 96 * 1024 || file.path.length > 1024) continue;
    remaining -= file.content.length;
    if (remaining < 0) break;
    yield file;
  }
}

// Literal search also finds UI strings and error messages. Never compile a query as a pattern.
export function searchCode(snapshot: TraceSnapshot, query: string): Hit[] {
  const hits: Hit[] = [];
  const needle = query.trim().toLowerCase();
  if (!needle || needle.length > 128 || /[\r\n]/.test(needle)) return hits;
  for (const { path, content } of sources(snapshot)) {
    const lines = content.split(/\r?\n/);
    for (const [index, text] of lines.entries()) {
      if (text.length <= 1200 && text.toLowerCase().includes(needle)) {
        hits.push({ path, line: index + 1, text });
        if (hits.length === limit) return hits;
      }
    }
  }
  return hits;
}

type Token = { value: string; line: number; close?: number };
type Site = { name: string; line: number };
type Definition = Site & { path: string; end: number; exported: boolean; calls: Site[] };
type Binding = { path: string; name: string };
const identifier = /^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u;

// A deliberately small JS/TS subset. Keep literals opaque, pair delimiters once and
// abandon malformed input instead of matching calls across unbalanced scopes.
function tokenize(content: string): Token[] {
  const pattern =
    /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|`(?:[^`\\]|\\[\s\S])*`|[$\p{ID_Continue}]+|=>|\S/gu;
  const regex = /\/(?:[^/\n\\[]|\\.|\[(?:[^\]\n\\]|\\.)*\])+\/[a-z]*/y;
  const tokens: Token[] = [];
  const stack: number[] = [];
  let line = 1;
  let newline = content.indexOf('\n');
  for (let match; (match = pattern.exec(content)); ) {
    let value = match[0];
    if (value.startsWith('//') || value.startsWith('/*')) continue;
    if (value === '"' || value === "'" || value === '`') return [];
    // Only interpret '/' as a regex in expression position. Division before a
    // comment must not swallow the first '/' of the comment.
    if (
      value === '/' &&
      ['=', '(', '{', '[', ';', ':', ',', '=>', 'return', '?', '!', '&', '|'].includes(tokens.at(-1)?.value ?? ';')
    ) {
      regex.lastIndex = match.index;
      if (!regex.test(content)) return [];
      pattern.lastIndex = regex.lastIndex;
      value = 'literal/';
    }
    while (newline >= 0 && newline < match.index) {
      line++;
      newline = content.indexOf('\n', newline + 1);
    }
    if ('([{'.includes(value)) stack.push(tokens.length);
    if (')]}'.includes(value)) {
      const start = stack.pop();
      if (start === undefined || '([{'.indexOf(tokens[start].value) !== ')]}'.indexOf(value)) return [];
      tokens[start].close = tokens.length;
    }
    tokens.push({ value, line });
  }
  return stack.length ? [] : tokens;
}

function resolveModule(path: string, literal: string, paths: Set<string>) {
  if (!/^['"]\.\.?\//.test(literal)) return;
  const parts = path.split('/').slice(0, -1);
  for (const part of literal.slice(1, -1).split('/')) {
    if (part === '..') {
      if (!parts.pop()) return;
    } else if (part !== '.') parts.push(part);
  }
  const base = parts.join('/');
  const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];
  const candidates = /\.([cm]?)js(x?)$/.test(base)
    ? [base, base.replace(/js(x?)$/, 'ts$1'), ...(base.endsWith('.js') ? [base.slice(0, -3) + '.tsx'] : [])]
    : [base, ...extensions.flatMap((ext) => [base + ext, base + '/index' + ext])];
  const found = candidates.filter((p) => paths.has(p));
  if (found.length === 1) return found[0];
}

function collectCalls(tokens: Token[], params: number, start: number, end: number) {
  const shadowed = new Set<string>();
  const calls: Site[] = [];
  for (let i = params; i < start; i++) shadowed.add(tokens[i].value);
  for (let i = start; i < end; i++) {
    const { value, line } = tokens[i];
    const prev = tokens[i - 1]?.value;
    const next = tokens[i + 1];
    if (['const', 'let', 'var', 'catch'].includes(value) && next) {
      for (let j = i + 1; j <= (next.close ?? i + 1); j++) shadowed.add(tokens[j].value);
      i = next.close ?? i + 1;
      continue;
    }
    // Nested functions and methods have their own caller and lexical scope.
    if (['function', 'class', '=>'].includes(value)) return [];
    if (!identifier.test(value) || next?.value !== '(' || ['.', 'new'].includes(prev)) continue;
    if (tokens[(next.close ?? end) + 1]?.value === '{') {
      if (!['if', 'for', 'while', 'switch', 'catch', 'with'].includes(value)) return [];
      continue;
    }
    calls.push({ name: value, line });
  }
  return calls.filter(({ name }) => !shadowed.has(name));
}

// Only index top-level named declarations and simple arrow functions. A bare reference
// in a different file is never enough to establish a link without an explicit import.
function indexFile(path: string, content: string, paths: Set<string>) {
  const tokens = tokenize(content);
  const imports = new Map<string, Binding | null>();
  const defs = new Map<string, Definition | null>();
  const at = (i: number) => tokens[i]?.value;
  for (let i = 0; i < tokens.length; i = (tokens[i].close ?? i) + 1) {
    if (at(i) === 'import' && at(i + 1) === '{') {
      const end = tokens[i + 1].close!;
      if (at(end + 1) !== 'from' || !tokens[end + 2]) continue;
      const target = resolveModule(path, at(end + 2), paths);
      for (let j = i + 2; j < end; j++) {
        if (at(j) === 'type' && identifier.test(at(j + 1))) {
          while (j < end && at(j) !== ',') j++;
          continue;
        }
        if (!identifier.test(at(j))) continue;
        const name = at(j);
        if (at(j + 1) === 'as') j += 2;
        const local = at(j);
        imports.set(local, target && !imports.has(local) ? { name, path: target } : null);
      }
      continue;
    }

    const arrow = at(i) === 'const';
    if (arrow ? at(i + 2) !== '=' : at(i) !== 'function') continue;
    const prefix = i - (at(i - 1) === 'async' ? 2 : 1);
    if (prefix >= 0 && !['export', ';', '}'].includes(at(prefix)) && tokens[prefix].line === tokens[i].line) continue;
    const name = at(i + 1);
    const params = arrow ? i + (at(i + 3) === 'async' ? 4 : 3) : i + 2;
    if (!tokens[params] || name.length > 200 || !identifier.test(name) || (at(params) !== '(' && !arrow)) continue;
    let cursor = (tokens[params].close ?? params) + 1;
    if (at(cursor) === ':') {
      const max = Math.min(tokens.length, cursor + 128);
      while (cursor < max && !['{', '=>', ';', '='].includes(at(cursor))) cursor++;
      if (cursor === max) continue;
    }
    if (arrow && at(cursor) !== '=>') continue;
    if (arrow) cursor++;
    const block = at(cursor) === '{';
    if (!arrow && !block) continue;
    let end = tokens[cursor]?.close ?? cursor;
    if (!block) {
      while (end < tokens.length && ![';', ','].includes(at(end)) && tokens[end].line === tokens[cursor].line) {
        end = (tokens[end].close ?? end) + 1;
      }
    }
    const calls = collectCalls(tokens, params, block ? cursor + 1 : cursor, end);
    const def = {
      name,
      path,
      line: tokens[i].line,
      end: tokens[block ? end : end - 1].line,
      exported: at(prefix) === 'export',
      calls,
    };
    defs.set(name, defs.has(name) ? null : def);
    i = block ? end : end - 1;
  }
  return { defs, imports, lines: content.split(/\r?\n/) };
}

// Resolve an excerpt inside a function even when the signature is above the visible lines.
export function functionsAt(
  snapshot: TraceSnapshot,
  excerpt: { path: string; start: number; end: number; matchedLines: number[] },
) {
  const file = snapshot.files.find((f) => f.path === excerpt.path);
  if (!file || !/\.[cm]?[jt]sx?$/.test(file.path)) return [];
  const { defs } = indexFile(file.path, file.content, new Set(snapshot.files.map((f) => f.path)));
  const names: string[] = [];
  for (const def of defs.values()) {
    if (!def || def.line > excerpt.end || def.end < excerpt.start) continue;
    if (!excerpt.matchedLines.length || excerpt.matchedLines.some((n) => n >= def.line && n <= def.end))
      names.push(def.name);
  }
  return names;
}

export function traceCalls(snapshot: TraceSnapshot, symbol: string): TraceCall[] {
  if (symbol.length > 200 || !identifier.test(symbol)) return [];
  const files = [...sources(snapshot)].filter(({ path }) => /\.[cm]?[jt]sx?$/.test(path));
  const paths = new Set(files.map(({ path }) => path));
  if (paths.size !== files.length) return [];
  const modules = new Map<string, ReturnType<typeof indexFile>>();
  // Reject pathological symbol density rather than resolve ambiguous partial indexes.
  let remaining = 50_000;
  for (const { path, content } of files) {
    const index = indexFile(path, content, paths);
    for (const def of index.defs.values()) remaining -= 1 + (def?.calls.length ?? 0);
    if (remaining < 0) return [];
    modules.set(path, index);
  }
  const anchors = [...modules.values()].filter(({ defs }) => defs.has(symbol));
  const root = anchors[0]?.defs.get(symbol);
  if (anchors.length !== 1 || !root) return [];

  type Link = { from: Definition; to: Definition; evidence: TraceCall };
  const links: Link[] = [];
  for (const { defs, imports, lines } of modules.values()) {
    for (const from of defs.values()) {
      if (!from) continue;
      const sites = new Map<Definition, number>();
      for (const { name, line } of from.calls) {
        const binding = imports.get(name);
        if (binding === null || (binding && defs.has(name))) continue;
        const to = binding ? modules.get(binding.path)?.defs.get(binding.name) : defs.get(name);
        if (!to || (binding && !to.exported) || sites.get(to) === line || lines[line - 1].length > 1200) continue;
        sites.set(to, line);
        links.push({
          from,
          to,
          evidence: {
            caller: from.name,
            callee: to.name,
            path: from.path,
            line,
            text: lines[line - 1],
            targetPath: to.path,
            targetLine: to.line,
          },
        });
      }
    }
  }

  // Follow ancestors and descendants separately so a shared dependency never
  // implicates unrelated callers. A cycle only contributes each edge once.
  const queue = [
    { node: root, upstream: false },
    { node: root, upstream: true },
  ];
  const seen = [new Set<Definition>(), new Set<Definition>()];
  const result = new Set<TraceCall>();
  for (const { node, upstream } of queue) {
    const visited = seen[Number(upstream)];
    if (visited.has(node)) continue;
    visited.add(node);
    for (const { from, to, evidence } of links) {
      if ((upstream ? to : from) !== node) continue;
      result.add(evidence);
      if (result.size === limit) return [...result];
      queue.push({ node: upstream ? from : to, upstream });
    }
  }
  return [...result];
}
