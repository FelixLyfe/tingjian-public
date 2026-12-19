import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  CodeXml,
  Copy,
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  ListChecks,
  LoaderCircle,
  type LucideIcon,
  RefreshCw,
  Send,
} from 'lucide-react';
import { z } from 'zod';
import type { Feedback } from '../shared/contracts';
import { traceQueue, traceView, type TraceAgent, type TraceReport, type TraceView } from '../shared/trace';
import { api, ApiError, productDemo } from './api';
import { Button } from './components/ui/button';
import { FormDialog } from './components/ui/form-dialog';
import './trace.css';

const changed = 'tingjian-trace-changed';
const endpoint = (id: string) => `/feedback/${id}/trace`;
const time = (at: number) =>
  new Date(at).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
const problem = (error: unknown) => (error instanceof Error ? error.message : '读取失败，请重试。');
const shortCommit = (commit: string) => (commit.startsWith('sample-') ? commit : commit.slice(0, 10));
const toolNames = { search: '检索代码', read: '读取源码', calls: '追踪调用', history: '查看变更' };
const toolUnits = { search: '处', read: '行', calls: '处', history: '条' };
const engineNames = { model: '大模型 Agent', demo: 'Agent 演示 · 合成代码', rules: '本地规则匹配' };
const engineOf = (repo: TraceView['repositories'][number]) => repo.engine ?? (repo.sample ? 'demo' : 'rules');
const reportEngine = ({ agent, repository }: TraceReport) =>
  agent
    ? engineNames[agent.mode] + (agent.mode === 'model' ? ' · ' + agent.model : '')
    : engineNames.rules + (repository.sample ? ' · 合成代码' : '');

export function TraceEntry({ feedback, technical }: { feedback: Feedback; technical: boolean }) {
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<{ status?: string; stale: boolean; enabled: boolean }>();
  useEffect(() => {
    const controller = new AbortController();
    let sequence = 0;
    async function read() {
      const current = ++sequence;
      try {
        const data = await api(endpoint(feedback.id), traceView, { signal: controller.signal });
        if (!controller.signal.aborted && current === sequence)
          setSummary({ status: data.report?.status, stale: data.stale, enabled: !!data.repositories.length });
      } catch {
        if (!controller.signal.aborted && current === sequence) setSummary(undefined);
      }
    }
    void read();
    window.addEventListener(changed, read);
    window.addEventListener('focus', read);
    return () => {
      controller.abort();
      window.removeEventListener(changed, read);
      window.removeEventListener('focus', read);
    };
  }, [feedback.id]);
  if (technical && !summary?.status && !open) return null;
  return (
    <>
      <button type="button" className="trace-launch" onClick={() => setOpen(true)}>
        <span className="trace-mark">
          <GitBranch />
        </span>
        <span className="trace-name">
          <strong>问题归因与代码溯源</strong>
          <small>
            {summary?.stale
              ? '仓库已变化，请重新核对'
              : (summary?.status ??
                (summary?.enabled === false
                  ? '当前空间未接入业务仓库'
                  : productDemo
                    ? engineNames.demo
                    : '对照业务实现，生成研发复核单'))}
          </small>
        </span>
        <span className="trace-go">
          {summary?.status ? '查看复核单' : summary?.enabled === false ? '接入说明' : '分析代码'}
          <ChevronRight />
        </span>
      </button>
      {open && <TraceDialog id={feedback.id} revision={feedback.revision} onClose={() => setOpen(false)} />}
    </>
  );
}

export function TraceQueue() {
  const [items, setItems] = useState<z.infer<typeof traceQueue>['items']>([]);
  const [selected, setSelected] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let sequence = 0;
    async function read() {
      if (document.hidden) return;
      const current = ++sequence;
      try {
        const data = await api('/traces/pending', traceQueue, { signal: controller.signal });
        if (controller.signal.aborted || current !== sequence) return;
        setItems(data.items);
        setFailed(false);
      } catch {
        if (!controller.signal.aborted && current === sequence) {
          setFailed(true);
          setItems([]);
        }
      }
    }
    void read();
    const timer = window.setInterval(read, 30000);
    window.addEventListener(changed, read);
    window.addEventListener('focus', read);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener(changed, read);
      window.removeEventListener('focus', read);
    };
  }, []);
  return (
    <>
      {failed && (
        <Button variant="ghost" onClick={() => window.dispatchEvent(new Event(changed))}>
          复核列表读取失败，重试
        </Button>
      )}
      {!!items.length && (
        <div className="trace-queue">
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <ListChecks />
            待研发复核 · {items.length}
            <ChevronRight />
          </button>
          {expanded &&
            items.map((item) => (
              <button type="button" key={item.feedbackId} onClick={() => setSelected(item.feedbackId)}>
                <span>
                  <strong>
                    {item.recordId} · {item.category}
                  </strong>
                  <small>
                    {item.repository} · {time(item.at)}
                  </small>
                </span>
                <ArrowRight />
              </button>
            ))}
        </div>
      )}
      {selected && <TraceDialog key={selected} id={selected} onClose={() => setSelected('')} />}
    </>
  );
}

const codeBlock = (source: string, language = '') => {
  const fence = '`'.repeat(Math.max(3, ...(source.match(/`+/g) ?? []).map((run) => run.length + 1)));
  return [fence + language, source, fence].join('\n');
};
function handoff(feedback: TraceView['feedback'], report: TraceReport) {
  const { agent } = report;
  const evidence = report.evidence
    .map((e) => [`${e.path}#L${e.start}-L${e.end}`, e.reason, codeBlock(e.snippet)].join('\n'))
    .join('\n\n');
  return [
    `# ${feedback.recordId} · 研发复核单（${report.status}）`,
    feedback.content,
    `${report.repository.name} @ ${report.commit} · 反馈修订 ${report.revision}`,
    reportEngine(report),
    report.focus && '排查线索　' + report.focus,
    '## 原因假设',
    report.hypothesis,
    '## 代码依据',
    evidence,
    '## 改动建议',
    report.suggestion,
    '## 回归验证',
    report.verification,
    agent?.steps.length && '## 排查过程',
    agent?.steps
      .map((s, i) => `${i + 1}. ${toolNames[s.tool]} · ${s.input} · ${s.count} ${toolUnits[s.tool]}`)
      .join('\n'),
    agent?.calls.length && '## 调用链（静态分析）',
    ...(agent?.calls.map((c) =>
      [`${c.caller} (${c.path}#L${c.line}) → ${c.callee} (${c.targetPath}#L${c.targetLine})`, codeBlock(c.text)].join(
        '\n',
      ),
    ) ?? []),
    agent?.changes.length && '## Git 变更片段',
    ...(agent?.changes.map((c) =>
      [`${c.date} · ${c.commit} · ${c.subject}`, c.path, codeBlock(c.patch, 'diff')].join('\n'),
    ) ?? []),
    report.history.some((h) => h.note && h.commit === report.commit) && '## 复核记录',
    ...report.history
      .filter((h) => h.note && h.commit === report.commit)
      .map((h) => `${h.actor} · ${h.status}　${h.note}`),
  ]
    .filter(Boolean)
    .join('\n\n');
}

function InvestigationRow({
  icon: Icon,
  title,
  label,
  children,
}: {
  icon: LucideIcon;
  title: string;
  label: string;
  children: ReactNode;
}) {
  const heading = (
    <>
      <Icon />
      {title}
      <small>{label}</small>
    </>
  );
  return children ? (
    <details>
      <summary tabIndex={0} className="icon-disclosure">
        {heading}
        <ChevronDown />
      </summary>
      {children}
    </details>
  ) : (
    <div className="icon-label">{heading}</div>
  );
}

function Investigation({ agent }: { agent: TraceAgent }) {
  const { steps, calls, changes } = agent;
  return (
    <section className="trace-investigation" aria-label="排查记录">
      <InvestigationRow icon={ListChecks} title="排查过程" label={`${steps.length} 次工具调用`}>
        {!!steps.length && (
          <ol className="trace-steps">
            {steps.map((step, i) => (
              <li key={i}>
                <span>
                  {i + 1}. {toolNames[step.tool]}
                </span>
                <code>{step.input}</code>
                <span>
                  {step.count} {toolUnits[step.tool]}
                </span>
              </li>
            ))}
          </ol>
        )}
      </InvestigationRow>
      <InvestigationRow
        icon={GitBranch}
        title="调用链"
        label={
          calls.length
            ? `静态分析 · ${calls.length} 处调用`
            : steps.some((s) => s.tool === 'calls' && s.count > 0)
              ? '本次未引用'
              : steps.some((s) => s.tool === 'calls')
                ? '未找到可核对的调用'
                : '本次未追踪'
        }
      >
        {!!calls.length && (
          <ol className="trace-calls">
            {calls.map((call, i) => (
              <li key={i}>
                <div>
                  <strong>{call.caller}</strong>
                  <code>
                    {call.path}#L{call.line}
                  </code>
                </div>
                <ArrowRight aria-label="调用" />
                <div>
                  <strong>{call.callee}</strong>
                  <code>
                    {call.targetPath}#L{call.targetLine}
                  </code>
                </div>
                <code>{call.text}</code>
              </li>
            ))}
          </ol>
        )}
      </InvestigationRow>
      <InvestigationRow
        icon={GitCommitHorizontal}
        title="Git 变更"
        label={
          changes.length
            ? `${changes.length} 条变更片段`
            : steps.some((s) => s.tool === 'history' && s.count > 0)
              ? '本次未引用'
              : steps.some((s) => s.tool === 'history')
                ? '未找到相关记录'
                : '本次未查询'
        }
      >
        {!!changes.length && (
          <div className="trace-changes">
            {changes.map(({ commit, date, path, subject, patch }, i) => (
              <details key={i}>
                <summary tabIndex={0} className="icon-disclosure">
                  <span>
                    <strong>{subject || '未填写提交说明'}</strong>
                    <code title={date}>
                      {shortCommit(commit)} · {date.slice(0, 10)} · {path}
                    </code>
                  </span>
                  <ChevronDown />
                </summary>
                <div className="trace-source trace-diff">
                  <header>
                    <GitCommitHorizontal />
                    <code>{commit}</code>
                  </header>
                  <pre tabIndex={0} aria-label={path + ' 变更片段'}>
                    <code>
                      {(patch || '当前记录未提供代码差异').split('\n').map((line, j) => (
                        <span key={j} data-sign={line[0]}>
                          <span>{line}</span>
                        </span>
                      ))}
                    </code>
                  </pre>
                </div>
              </details>
            ))}
          </div>
        )}
      </InvestigationRow>
    </section>
  );
}

function Evidence({ report }: { report: TraceReport }) {
  return (
    <>
      <div className="trace-repo">
        <span>
          <GitBranch />
          {report.repository.name}
        </span>
        <span title={report.commit}>
          <GitCommitHorizontal />
          {shortCommit(report.commit)}
        </span>
        <span>{reportEngine(report)}</span>
        <span>检索范围 {report.scanned} 个文件</span>
        <b data-status={report.status}>{report.status}</b>
      </div>
      {report.truncated && (
        <p className="trace-caution">仅分析了符合类型、大小和脱敏条件的部分文件。可补充文件名缩小范围。</p>
      )}
      {report.focus && <p className="muted">排查线索　{report.focus}</p>}
      <section className="trace-hypothesis">
        <h3>{report.evidence.length ? '原因假设' : '暂时无法归因'}</h3>
        <p>{report.hypothesis}</p>
      </section>
      {report.agent && <Investigation agent={report.agent} />}
      {report.evidence.map((e, i) => (
        <section className="trace-evidence" key={e.path + e.start}>
          <h3>代码依据 {String(i + 1).padStart(2, '0')}</h3>
          <p>{e.reason}</p>
          <div className="trace-source">
            <header>
              <FileCode2 />
              <code>{e.path}</code>
              <span>
                L{e.start}–{e.end}
              </span>
            </header>
            <pre tabIndex={0} aria-label={e.path + ' 代码片段'}>
              <code>
                {e.snippet.split('\n').map((line, j) => (
                  <span key={j} className={e.matchedLines.includes(e.start + j) ? 'trace-hit' : ''}>
                    <i aria-hidden="true">{e.start + j}</i>
                    <span>{line}</span>
                  </span>
                ))}
              </code>
            </pre>
          </div>
        </section>
      ))}
      <section className="trace-plan">
        <div>
          <h3>{report.evidence.length ? '改动建议' : '补充线索'}</h3>
          <p>{report.suggestion}</p>
        </div>
        <div>
          <h3>验证方法</h3>
          <p>{report.verification}</p>
        </div>
      </section>
      {report.history.length > 1 && (
        <section className="trace-log">
          <h3>复核记录</h3>
          {[...report.history].reverse().map((e) => (
            <div key={e.operationId}>
              <small>
                {e.actor} · {time(e.at)} · {e.repository} @ {shortCommit(e.commit)}
              </small>
              <p>
                <strong>{e.status}</strong>
                {e.note ? '　' + e.note : ''}
              </p>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

export function TraceDialog({ id, revision, onClose }: { id: string; revision?: number; onClose: () => void }) {
  const [view, setView] = useState<TraceView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [repository, setRepository] = useState('');
  const [focus, setFocus] = useState('');
  const [note, setNote] = useState('');
  const [copy, setCopy] = useState('');
  const [decision, setDecision] = useState('');
  const [conflict, setConflict] = useState(false);
  const pending = useRef<{ key: string; body: string } | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);
  const { report, feedback, role, stale } = view ?? {};
  const selected = view?.repositories.find((r) => r.id === repository) ?? view?.repositories[0];
  const engine = selected ? engineOf(selected) : 'rules';
  const canRun = role === 'product' && (report?.status !== '待研发复核' || stale);
  const canReview = role === 'technical' && report?.status === '待研发复核';
  const canSubmit = role === 'product' && report?.status === '草稿' && !stale;

  useEffect(() => {
    if (error) root.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  useEffect(() => {
    const controller = new AbortController();
    abort.current = controller;
    setView(undefined);
    setError('');
    setConflict(false);
    api(endpoint(id), traceView, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        if (revision && data.feedback.revision !== revision) throw new Error('原文已更新，请刷新反馈。');
        setView(data);
        setRepository(data.report?.repository.id ?? data.repositories[0]?.id ?? '');
        setFocus(data.report?.focus ?? '');
        setNote('');
        setDecision('');
        setCopy('');
        setEditing(!data.report);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(problem(reason));
      });
    return () => abort.current?.abort();
  }, [id, revision, attempt]);

  async function save(action: 'analyze' | 'submit' | 'review') {
    if (!view || busy || (action === 'analyze' && !selected)) return;
    const input = {
      action,
      revision: view.feedback.revision,
      version: report?.version ?? 0,
      ...(action === 'analyze'
        ? { repositoryId: selected?.id, engine, focus }
        : action === 'submit'
          ? { note }
          : { decision, note }),
    };
    const key = JSON.stringify(input);
    if (pending.current?.key !== key)
      pending.current = { key, body: JSON.stringify({ ...input, operationId: crypto.randomUUID() }) };
    const controller = new AbortController();
    abort.current = controller;
    const signal = controller.signal;
    setBusy(true);
    setError('');
    setCopy('');
    try {
      const result = await api(endpoint(id), traceView, { method: 'POST', body: pending.current.body, signal });
      if (signal?.aborted) return;
      pending.current = undefined;
      setView(result);
      setEditing(false);
      if (action !== 'analyze') setNote('');
      setDecision('');
      window.dispatchEvent(new Event(changed));
      root.current?.closest('.form-dialog-content')?.scrollTo({ top: 0 });
    } catch (reason) {
      if (signal?.aborted) return;
      if (reason instanceof ApiError && [403, 404, 409, 410].includes(reason.status)) {
        setConflict(true);
        if (reason.status !== 409) setView(undefined);
      }
      setError(problem(reason));
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }
  const canStop = busy && editing && engine === 'model';
  function stop() {
    abort.current?.abort();
    setBusy(false);
    setConflict(true);
    setError('已请求停止排查。已发送的请求可能计费，请重新读取最新状态。');
  }
  function close() {
    if (canStop) return stop();
    if (busy) return;
    if ((note.trim() || (editing && focus !== (report?.focus ?? ''))) && !window.confirm('放弃未提交的排查内容？'))
      return;
    onClose();
  }
  return (
    <FormDialog title="问题归因与代码溯源" onClose={close} busy={busy && !canStop}>
      <div className="trace-dialog" ref={root}>
        {!view && !error && <p role="status">正在核对仓库与反馈版本…</p>}
        {view && feedback && (
          <>
            <section className="trace-original">
              <small>
                {feedback.category}　# {feedback.recordId} · 修订 {feedback.revision}
              </small>
              <p>{feedback.content}</p>
            </section>
            {!view.repositories.length ? (
              <p>当前空间还没有业务仓库。请由部署人员在服务端配置 TRACE_REPOSITORIES，指定允许查阅的本地 Git 仓库。</p>
            ) : editing && canRun ? (
              <form
                className="governance-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (engine !== 'model') void save('analyze');
                }}
              >
                <label>
                  业务代码仓库
                  <select disabled={busy} value={selected?.id ?? ''} onChange={(e) => setRepository(e.target.value)}>
                    {view.repositories.map((repo) => (
                      <option key={repo.id} value={repo.id}>
                        {repo.name}
                        {repo.sample ? ' · 合成示例' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  排查线索（选填）
                  <input
                    disabled={busy}
                    value={focus}
                    onChange={(e) => setFocus(e.target.value)}
                    maxLength={120}
                    placeholder="函数名、文件名或报错原文"
                  />
                </label>
                <div className="trace-help" id="trace-engine">
                  <strong className="icon-label">
                    <GitBranch />
                    {engineNames[engine]}
                  </strong>
                  {engine === 'model' ? (
                    <p>
                      Agent 会将反馈原文、分类、排查线索、候选文件路径、从 HEAD 检索到的代码片段、调用关系和相关 Git
                      变更发送给已配置的模型。请确认这些内容可共享，并移除敏感信息。
                    </p>
                  ) : engine === 'demo' ? (
                    <p>
                      在示例仓库中模拟 Agent 检索代码、追踪调用链和查询 Git
                      变更。仅使用合成数据，不调用外部模型。请勿输入真实客户信息。
                    </p>
                  ) : (
                    <p>按关键词匹配当前 HEAD 中的代码，不含未提交修改，不调用大模型。请勿填写密钥或个人信息。</p>
                  )}
                  <p>只读排查，原因假设和改动建议需由研发复核。</p>
                </div>
                {report && <p className="trace-caution">重新分析会替换当前代码依据，保留最近的复核记录。</p>}
                <div className="trace-actions">
                  {busy && (
                    <span className="trace-progress" role="status">
                      {engine === 'model' ? 'Agent 正在排查，可能需要多次模型调用。' : '正在核对代码依据…'}
                    </span>
                  )}
                  {canStop && (
                    <Button type="button" variant="outline" onClick={stop}>
                      停止排查
                    </Button>
                  )}
                  {report && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        setFocus(report.focus);
                        setRepository(report.repository.id);
                        setEditing(false);
                        setError('');
                      }}
                    >
                      返回复核单
                    </Button>
                  )}
                  <Button
                    type={engine === 'model' ? 'button' : 'submit'}
                    onClick={engine === 'model' ? () => void save('analyze') : undefined}
                    aria-describedby="trace-engine"
                    disabled={busy || conflict || !selected}
                  >
                    {busy ? <LoaderCircle className="icon-spin" /> : <CodeXml />}
                    {busy ? '正在分析…' : engine === 'model' ? '发送并开始分析' : '开始分析'}
                  </Button>
                </div>
              </form>
            ) : report ? (
              <>
                {stale && (
                  <p className="trace-caution" role="status">
                    仓库版本已变化或不可用。旧依据仅供查阅，请重新分析后再确认。
                  </p>
                )}
                <Evidence report={report} />
                {report.status === '待研发复核' && !canReview && (
                  <p className="trace-help" role="status">
                    {productDemo
                      ? '已模拟提交。复核单仅保存在本标签页，不会通知真实研发。'
                      : '已进入技术负责人的待复核列表。研发确认前，请将原因视为假设。'}
                  </p>
                )}
                {(canSubmit || canReview) && (
                  <div className="governance-form">
                    {canReview && (
                      <label>
                        复核结论
                        <select value={decision} onChange={(e) => setDecision(e.target.value)}>
                          <option value="">请选择</option>
                          <option value="confirm" disabled={stale}>
                            确认归因与建议
                          </option>
                          <option value="return">退回补充</option>
                        </select>
                      </label>
                    )}
                    <label>
                      {canReview ? '复核意见（必填）' : '给研发的补充说明（选填）'}
                      <textarea
                        rows={2}
                        maxLength={800}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder={
                          canReview ? '填写复现结果、修正意见或退回原因' : '例如复现步骤、影响范围和版本信息'
                        }
                      />
                    </label>
                  </div>
                )}
                <div className="trace-actions">
                  {canRun && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setError('');
                        setEditing(true);
                        setCopy('');
                        root.current?.closest('.form-dialog-content')?.scrollTo({ top: 0 });
                      }}
                    >
                      <RefreshCw />
                      重新分析
                    </Button>
                  )}
                  {!!report.evidence.length && (
                    <Button
                      variant="outline"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(handoff(feedback, report));
                          setCopy('复核单已复制');
                        } catch {
                          setCopy('无法访问剪贴板，请手动复制。');
                        }
                      }}
                    >
                      <Copy />
                      复制复核单
                    </Button>
                  )}
                  {canSubmit && (
                    <Button disabled={busy || conflict} onClick={() => void save('submit')}>
                      <Send />
                      {productDemo ? '模拟提交研发' : '提交研发复核'}
                    </Button>
                  )}
                  {canReview && (
                    <Button
                      disabled={!note.trim() || !decision || busy || conflict}
                      onClick={() => void save('review')}
                    >
                      <Check />
                      提交复核结论
                    </Button>
                  )}
                </div>
                {copy && (
                  <p className="muted" role="status">
                    {copy}
                  </p>
                )}
              </>
            ) : (
              <p>目前还没有提交给研发的复核单。</p>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="trace-caution">
            {error}{' '}
            {(!view || conflict) && (
              <Button variant="outline" size="sm" onClick={() => setAttempt(attempt + 1)}>
                重新读取
              </Button>
            )}
          </p>
        )}
      </div>
    </FormDialog>
  );
}
