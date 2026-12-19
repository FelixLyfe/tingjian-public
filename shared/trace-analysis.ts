type SourceFile = { path: string; content: string };
type Hit = { label: string; weight: number };
type Evidence = { path: string; start: number; end: number; snippet: string; matchedLines: number[]; reason: string };
type Finding = { hypothesis: string; suggestion: string; verification: string };

// Aliases are retrieval hints only. A reason about behavior requires the corresponding source lines below.
const concepts: Array<[RegExp, string]> = [
  [/断网|离线|重连/, 'offline online reconnect connectivity'],
  [/草稿|存到本地|本地|自动保存|暂存/, 'draft drafts autosave localstorage indexeddb'],
  [/同步/, 'sync synchronize'],
  [/图片|图像|原图/, 'image images photo img'],
  [/缩略图|预览/, 'thumbnail thumb preview'],
  [/导出|打印|PDF/i, 'exporter print pdf'],
  [/分页|页尾|跨页/, 'page pagebreak pagination'],
  [/表格|整行/, 'table row rows'],
  [/版本|副本/, 'version revision copy'],
  [/冲突|覆盖|同时修改/, 'conflict overwrite merge 409'],
  [/链接|分享/, 'link sharing share'],
  [/复制/, 'clipboard copy'],
  [/访问|权限/, 'permission permissions access authorization'],
  [/筛选|过滤/, 'filters filter'],
  [/检索|搜索|查找/, 'search query'],
  [/作者/, 'author'],
  [/消息|通知|提醒/, 'notify notifications notification message'],
  [/评论|回复/, 'comment comments reply'],
  [/固定|置顶/, 'pin pinned'],
  [/侧栏|导航/, 'sidebar navigation'],
  [/归档/, 'archive archived'],
  [/文档/, 'documents document'],
  [/登录|登出/, 'login logout signin session'],
  [/验证码/, 'captcha otp'],
  [/订单/, 'order orders'],
  [/支付|付款/, 'pay payment checkout'],
  [/退款/, 'refund'],
  [/缓存/, 'cache cached'],
  [/上传/, 'upload uploader'],
  [/下载/, 'download'],
  [/超时|超出时间/, 'timeout deadline'],
  [/重试|重复提交/, 'retry retries duplicate idempotency'],
];

const generic = new Set(
  'error exception fail failed success request response return status code data null true false undefined file files input output function default export import value message user string number void test index init async await const open save load find list from with when this that have then there src the'.split(
    ' ',
  ),
);

function terms(content: string, category: string, focus: string) {
  // Two independent topic matches are needed unless we have a precise identifier, literal or path.
  const keys = new Map<string, Hit>();
  for (const [pattern, aliases] of concepts) {
    const explicit = focus.match(pattern)?.[0];
    const mention = content.match(pattern)?.[0];
    const label = explicit ?? mention ?? category.match(pattern)?.[0];
    if (!label) continue;
    for (const alias of aliases.split(' ')) keys.set(alias, { label, weight: explicit ? 5 : mention ? 3 : 1 });
  }
  for (const text of [content, focus]) {
    for (const token of text.match(/[A-Za-z][A-Za-z0-9_-]{2,79}|\b[45]\d\d\b/g)?.slice(0, 40) ?? []) {
      const key = token.toLowerCase();
      if (generic.has(key)) continue;
      const specific = /[a-z][A-Z]|[_0-9-]|^[A-Z]{3,}$/.test(token);
      keys.set(key, { label: token, weight: text === focus ? 12 : specific ? 8 : 3 });
    }
  }
  return keys;
}

function explain(code: string, from: number) {
  function located(match: RegExpExecArray, fact: string, finding: Finding) {
    const offset = match.index + match[0].length - match[0].trimStart().length;
    const start = from + code.slice(0, offset).split('\n').length;
    const count = match[0].trim().split('\n').length;
    const lines = count === 1 ? 'L' + start : 'L' + start + '–' + (start + count - 1);
    return { finding, reason: lines + ' ' + fact, matchedLines: Array.from({ length: count }, (_, i) => start + i) };
  }
  const offline =
    /^\s*if\s*\(\s*(?:!\s*(?:navigator\.)?onLine|offline|isOffline)\s*\)\s*\{?\s*return\s*(?:;|\}|$)/im.exec(code);
  if (
    offline &&
    /draft|document|editor/i.test(code) &&
    !/indexeddb|localstorage|saveLocally|persistLocal/i.test(code)
  ) {
    return located(offline, '离线时直接返回，这个分支没有写入草稿。', {
      hypothesis:
        '离线判断命中后函数直接返回。如果编辑器只走这条保存路径，未联网的修改可能没有写入草稿，重连时会丢失。',
      suggestion:
        '在离线返回之前按文档和版本保存本地草稿。恢复网络后先比对版本，再同步草稿，收到服务端确认后才清理本地副本。',
      verification:
        '断网编辑两段文字，刷新后再联网。检查两段都能恢复、同步只执行一次，并验证另一端修改时不会被静默覆盖。',
    });
  }
  const pagination =
    /^\s*\w+\.drawRow\([^\n]*\);\s*\w+\s*\+=\s*\w+\.height;\s*if\s*\(\s*\w+\s*>[^\n]+(?:pageHeight|page\.height)/im.exec(
      code,
    );
  if (pagination) {
    return located(pagination, '先绘制当前行，再检查是否需要换页。', {
      hypothesis:
        '当前实现先绘制表格行、累加行高，之后才检查分页边界。页尾剩余高度不足时，当前行可能已经画到了可打印区域之外。',
      suggestion: '先计算该行换行后的实际高度。若当前页放不下，先换页再绘制。单行高于一页时按文本行分段。',
      verification: '分别用刚好放下、差一像素和单行超过一页的表格导出 PDF，核对预览和打印结果是否有裁切、重复或漏行。',
    });
  }
  const conflict =
    /^\s*if\s*\([^)\n]*\.status\s*===?\s*409\s*\)\s*\{?\s*return\s*[\w.]+\([^)\n]*(?:overwrite|force)\s*:\s*true/m.exec(
      code,
    );
  if (conflict) {
    return located(conflict, '遇到版本冲突后以强制覆盖选项重试。', {
      hypothesis:
        '收到 409 冲突响应后，代码立即以强制覆盖选项再次提交。若服务端接受覆盖，先提交的修改可能在这一步消失。',
      suggestion: '冲突时保留本次修改的独立副本，拉取最新版本并展示差异。合并或覆盖前让编辑者明确确认。',
      verification: '用两个会话打开同一版本并先后保存，检查第二次保存收到 409 时两份修改都能查看和恢复。',
    });
  }
  const preview =
    /^\s*(\w+)\.src\s*=\s*[\w.]*original\w*;\s*await\s+\1\.decode\(\);\s*\w+\.(?:replaceChildren|appendChild)\(\1\)/im.exec(
      code,
    );
  if (preview) {
    return located(preview, '原图解码完成后才插入图片。', {
      hypothesis: '这里等待原图解码完成后才把图片放进容器。弱网会延长等待，若容器此前为空，用户会一直看到空白。',
      suggestion: '先按图片比例预留空间并展示缩略图，原图解码成功后再替换。加载失败时保留预览和重试入口。',
      verification: '限制网络速度并清空缓存，分别模拟原图慢响应和失败。检查缩略图首次可见时间、原图替换和失败重试。',
    });
  }
  const guard = /^\s*if\s*\(\s*([!.\w <>=&|]{1,64})\s*\)\s*\{?\s*(throw|return)\b/m.exec(code);
  if (guard) {
    const condition = guard[1].trim();
    if (!condition) return;
    return located(guard, '该条件决定是否提前退出当前函数。', {
      hypothesis:
        '当条件「' +
        condition +
        '」成立时，这条路径会' +
        (guard[2] === 'throw' ? '抛出异常' : '提前返回') +
        '。需核对问题发生时的实际输入和调用方的处理方式。',
      suggestion:
        '检查「' + condition + '」依赖的值是否符合预期。若判断正确，优先在调用方处理这条路径的结果并向用户说明下一步。',
      verification: '分别构造条件成立和不成立的输入，在该分支核对返回结果及页面表现，确认能复现反馈后再验证改动。',
    });
  }
}

// Keep original coordinates for excerpts even when ignoring comments for retrieval.
function implementation(lines: string[]) {
  let block = false;
  return lines.map((line) => {
    if (block || /^\s*\/\*/.test(line)) {
      block = !line.includes('*/');
      return '';
    }
    return line.length > 1500 || /^\s*(?:\/\/|#|--|import\b|from\b)/.test(line) ? '' : line.replace(/\s+\/\/.*$/, '');
  });
}

function snippetAt(lines: string[], index: number) {
  let from = index;
  let to = index;
  let length = lines[index].length;
  while (
    from > 0 &&
    index - from < 3 &&
    lines[from - 1].trim() &&
    length + 1 + lines[from - 1].length <= 1500 &&
    !/^\s*(?:export\s+)?(?:async\s+)?function\b/.test(lines[from])
  ) {
    from--;
    length += 1 + lines[from].length;
  }
  while (
    to + 1 < lines.length &&
    to - from < 9 &&
    lines[to + 1].trim() &&
    length + 1 + lines[to + 1].length <= 1500 &&
    !/^}/.test(lines[to])
  ) {
    to++;
    length += 1 + lines[to].length;
  }
  return { from, to };
}

type Match = Hit & { line: number; symbol: string };
type Candidate = { evidence: Evidence; score: number; finding?: Finding };

function bestInFile(file: SourceFile, keys: Map<string, Hit>, query: string) {
  const lines = file.content.split(/\r?\n/);
  const name = file.path.split('/').at(-1)!;
  const named = query
    .split(/[^a-zA-Z0-9_./-]+/)
    .some((token) => token === name || token === file.path || token === './' + file.path);
  const code = implementation(lines);
  const hits = code.map((line, index) => {
    const found = new Map<string, Match>();
    if (!line.trim()) return found;
    for (const word of line.match(/[a-zA-Z0-9_-]+/g) ?? []) {
      for (const part of [word, ...word.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[ _-]/)]) {
        const hit = keys.get(part.toLowerCase());
        if (hit && !found.has(hit.label)) found.set(hit.label, { ...hit, line: index + 1, symbol: word });
      }
    }
    for (const text of line.match(/[\u3400-\u9fff]{4,60}/g) ?? []) {
      if (query.includes(text)) found.set(text, { label: text, weight: 10, line: index + 1, symbol: text });
    }
    return found;
  });
  let best: Candidate | undefined;
  for (let i = 0; i < lines.length; i++) {
    if (!hits[i].size && !(named && /\w{3,}/.test(code[i]))) continue;
    const { from, to } = snippetAt(lines, i);
    const matches = new Map<string, Match>();
    for (let j = from; j <= to; j++)
      for (const [label, hit] of hits[j]) if (!matches.has(label)) matches.set(label, hit);
    const ordered = [...matches.values()].sort((a, b) => b.weight - a.weight);
    const weight = ordered.reduce((sum, hit) => sum + hit.weight, 0);
    if (!named && (weight < 6 || ordered[0].weight < 3)) continue;
    const clue = matches.size ? explain(code.slice(from, to + 1).join('\n'), from) : undefined;
    // Favor a visible control-flow clue over a keyword-only match with equal coverage.
    const score = weight + (named ? 16 : 0) + (clue ? 2 : 0);
    if (best && score <= best.score) continue;
    const labels = ordered.slice(0, 3).map((hit) => {
      const symbol = hit.symbol.slice(0, 32);
      return (
        'L' + hit.line + ' ' + symbol + (hit.symbol === hit.label ? '' : ' 对应「' + hit.label.slice(0, 24) + '」')
      );
    });
    const reason = (named ? '命中指定文件。' : '') + labels.join('，');
    best = {
      finding: clue?.finding,
      score,
      evidence: {
        path: file.path,
        start: from + 1,
        end: to + 1,
        snippet: lines.slice(from, to + 1).join('\n'),
        matchedLines: clue?.matchedLines ?? [...new Set(ordered.slice(0, 3).map((hit) => hit.line))],
        reason: clue?.reason ?? reason,
      },
    };
  }
  return best;
}

export function analyzeTrace(
  feedback: { content: string; category: string },
  files: SourceFile[],
  focus: string,
): Finding & { evidence: Evidence[] } {
  const keys = terms(feedback.content, feedback.category, focus);
  const query = focus + '\n' + feedback.content;
  const ranked = files
    .map((file) => bestInFile(file, keys, query))
    .filter((item): item is Candidate => !!item)
    .sort(
      (a, b) =>
        b.score - a.score || (a.evidence.path < b.evidence.path ? -1 : a.evidence.path > b.evidence.path ? 1 : 0),
    );
  const first = ranked[0];
  if (!first)
    return {
      hypothesis: '本次检索未找到能支撑归因的实现，原因尚不明确。',
      suggestion: '暂缓改动。核对业务仓库和线上版本，补充报错原文、接口或函数名后重新分析。',
      verification: '记录可复现的输入、操作步骤和实际结果，对照相同版本的运行日志确认执行路径。',
      evidence: [],
    };
  const evidence = ranked
    .filter((item) => item.score >= first.score / 2)
    .slice(0, 3)
    .map((item) => item.evidence);
  const branch = /\b(?:if|throw|catch|raise|except|switch)\b/.test(
    implementation(first.evidence.snippet.split('\n')).join('\n'),
  );
  return {
    evidence,
    ...(first.finding ?? {
      hypothesis: branch
        ? '片段中存在相关条件或异常处理，尚未确认反馈发生时是否走到该分支。'
        : '已定位到与反馈相关的实现，代码匹配尚不足以确认问题原因。',
      suggestion: branch
        ? '对照实际输入检查分支条件和返回值，在复现后修正异常路径并保留原有正常路径。'
        : '沿候选入口核对调用方的输入和返回结果，在确认偏离预期的步骤后再做局部修改。',
      verification: '用反馈中的操作复现问题，在候选行记录执行路径和结果，与正常输入对照。修改后对两组样例做回归测试。',
    }),
  };
}
