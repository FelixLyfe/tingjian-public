import { QuoteHeader } from './InboxParts';
import { Check, ArrowUpLeft, CircleAlert, LoaderCircle, RefreshCw, Sparkles } from 'lucide-react';
import { FormDialog } from './components/ui/form-dialog';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { governanceView, categories, type Governance } from '../shared/governance';
import { analysisView, type Analysis } from '../shared/analysis';
import type { Feedback } from '../shared/contracts';
import { api, productDemo } from './api';
import { Button } from './components/ui/button';
import { cn } from './lib/utils';
import { feedbackNeedsAction } from './needs-action';
const labels: Record<Analysis['status'], string> = {
  unconfigured: '模型未配置',
  not_allowed: '输入尚未获准',
  idle: '待分析',
  running: '分析中',
  valid: '待人工确认',
  failed: '分析失败',
  invalidated: '建议已失效',
};
const severities = ['P0', 'P1', 'P2', 'P3'] as const;
type Member = { id: string; name: string };
type Editor = {
  suggestion: 'summary' | number;
  analysisId: string;
  revision: number;
  version: number;
  text: string;
  category: string;
  targetId: string;
  severity: string;
  owner: string;
  reason: string;
};
function jumpTo(id: string) {
  const target = document.getElementById(id);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'nearest' });
}
function evidenceText(
  content: string,
  demands: { evidence: string }[],
  active: number,
  highlight: (i: number) => void,
) {
  const matches = demands
    .map(({ evidence }, i) => ({ start: evidence ? content.indexOf(evidence) : -1, evidence, i }))
    .sort((a, b) => a.start - b.start);
  let end = 0;
  const pieces: ReactNode[] = [];
  for (const { start, evidence, i } of matches) {
    if (start < end) continue;
    pieces.push(
      content.slice(end, start),
      <span
        key={i}
        id={'quote-' + i}
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            jumpTo('proposal-' + i);
          }
        }}
        className={cn('fragment', active === i && 'linked')}
        title={`查看建议 ${i + 1}`}
        aria-label={`${evidence}，查看建议 ${i + 1}`}
        onPointerEnter={() => highlight(i)}
        onPointerLeave={() => highlight(-1)}
        onFocus={() => highlight(i)}
        onBlur={() => highlight(-1)}
        onClick={() => jumpTo('proposal-' + i)}
      >
        {evidence}
      </span>,
    );
    end = start + evidence.length;
  }
  return [...pieces, content.slice(end)];
}
export function AnalysisPanel({
  trace,
  manualAction,
  feedback,
  governance,
  members = [],
  onSaved,
  onGoverned,
  onDirty,
  visible,
  disabled = false,
  canGovern = false,
}: {
  trace?: ReactNode;
  manualAction?: ReactNode;
  feedback: Feedback;
  governance?: Governance;
  members?: Member[];
  onSaved: () => void;
  onGoverned: (value: Governance) => void;
  onDirty: (value: boolean) => void;
  visible: boolean;
  disabled?: boolean;
  canGovern?: boolean;
}) {
  const [active, highlight] = useState(-1);
  const [editor, setEditor] = useState<Editor>();
  const draftChanged = useRef(false);
  const confirmation = useRef<{ body: string; operationId: string } | null>(null);
  const [value, setValue] = useState<Analysis>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const autoKey = `tingjian-analysis-start:${feedback.space}:${feedback.id}:${feedback.revision}`;
  const [autoBlocked, setAutoBlocked] = useState(() => !productDemo && sessionStorage.getItem(autoKey) === 'failed');
  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    let reading = false;
    async function read() {
      if (reading) return;
      reading = true;
      try {
        const result = await api(`/feedback/${feedback.id}/analysis`, analysisView, { signal: current.signal });
        if (!current.signal.aborted && !submitting.current) {
          setValue(result);
          if (result.id && !productDemo) {
            setAutoBlocked(false);
            sessionStorage.removeItem(autoKey);
          }
        }
      } catch (reason) {
        if (!current.signal.aborted) setError(reason instanceof Error ? reason.message : '建议读取失败');
      } finally {
        reading = false;
      }
    }
    void read();
    const timer = window.setInterval(read, 3000);
    return () => {
      current.abort();
      window.clearInterval(timer);
    };
  }, [feedback.id, feedback.revision]);
  async function analyze(automatic = false) {
    if (!value || submitting.current || disabled) return;
    const rerun = !automatic && !!value.id;
    if (rerun && !window.confirm('重新分析将再次消耗调用额度，继续？')) return;
    const signal = controller.current!.signal;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await api(`/feedback/${feedback.id}/analysis/start`, analysisView, {
        method: 'POST',
        signal,
        body: JSON.stringify({ operationId: crypto.randomUUID(), revision: feedback.revision, rerun, automatic }),
      });
      if (!signal.aborted) {
        setValue(next);
        setAutoBlocked(false);
        sessionStorage.removeItem(autoKey);
      }
    } catch (reason) {
      // An uncertain start is never automatically retried, even after reopening the detail.
      sessionStorage.setItem(autoKey, 'failed');
      if (!signal.aborted) {
        setAutoBlocked(true);
        setError(reason instanceof Error ? reason.message : '分析启动失败，请手动重试');
      }
    } finally {
      submitting.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    if (
      !visible ||
      disabled ||
      busy ||
      editor ||
      autoBlocked ||
      !value?.canAnalyze ||
      value.spaceBusy ||
      !['idle', 'invalidated'].includes(value.status) ||
      value.id
    )
      return;
    const timer = window.setTimeout(() => void analyze(true), 500);
    return () => window.clearTimeout(timer);
  }, [visible, disabled, busy, editor, autoBlocked, value, feedback.id, feedback.revision]);
  function open(suggestion: 'summary' | number) {
    if (!value?.id || !value.result || !governance) return;
    const proposal = typeof suggestion === 'number' ? value.result.demands[suggestion] : null;
    draftChanged.current = false;
    confirmation.current = null;
    setEditor({
      reason: '',
      suggestion,
      analysisId: value.id,
      revision: feedback.revision,
      version: governance.version,
      text: proposal?.text ?? value.result.summary,
      category: categories.find((c) => c === proposal?.category) ?? '',
      targetId: '',
      severity: '',
      owner: '',
    });
    onDirty(true);
    setError('');
  }
  function decisionFor(draft: Editor): 'adopt' | 'edit' {
    if (!value?.result) return 'edit';
    if (draft.suggestion === 'summary') return draft.text === value.result.summary ? 'adopt' : 'edit';
    const proposal = value.result.demands[draft.suggestion];
    return draft.text === proposal.text && (draft.category || null) === (proposal.category ?? null) ? 'adopt' : 'edit';
  }
  async function confirm(suggestion: 'summary' | number, decision: 'adopt' | 'edit' | 'ignore') {
    if (!value?.id || !governance) return;
    const draft = editor;
    setBusy(true);
    setError('');
    const payload = {
      revision: draft?.revision ?? feedback.revision,
      version: draft?.version ?? governance.version,
      analysisId: draft?.analysisId ?? value.id,
      suggestion,
      decision,
      reason: draft?.reason ?? '',
      ...(draft
        ? {
            text: draft.text,
            ...(typeof suggestion === 'number'
              ? {
                  category: draft.category || null,
                  severity: draft.severity || null,
                  owner: draft.owner || null,
                  ...(draft.targetId ? { targetId: draft.targetId } : {}),
                }
              : {}),
          }
        : {}),
    };
    const body = JSON.stringify(payload);
    if (confirmation.current?.body !== body) confirmation.current = { body, operationId: crypto.randomUUID() };
    try {
      const next = await api(`/feedback/${feedback.id}/analysis/confirm`, governanceView, {
        method: 'POST',
        signal: controller.current?.signal,
        body: JSON.stringify({ ...payload, operationId: confirmation.current.operationId }),
      });
      if (!controller.current?.signal.aborted) {
        confirmation.current = null;
        setEditor(undefined);
        onGoverned(next);
        onDirty(false);
        onSaved();
      }
    } catch (reason) {
      if (!controller.current?.signal.aborted) setError(reason instanceof Error ? reason.message : '确认失败');
    } finally {
      setBusy(false);
    }
  }
  function cancel() {
    if (!busy && (!draftChanged.current || window.confirm('放弃未保存的建议确认？'))) {
      setEditor(undefined);
      onDirty(false);
      setError('');
    }
  }
  function actions(suggestion: 'summary' | number) {
    const done = governance?.decisions.find((d) => d.analysisId === value?.id && d.suggestion === suggestion);
    if (done)
      return (
        <p className="decision">
          {done.decision === 'ignore' ? '已忽略' : '已人工确认'} · {done.actor}
        </p>
      );
    const label = suggestion === 'summary' ? '摘要' : `建议 ${suggestion + 1}`;
    return (
      <div className="row proposal-actions">
        <Button
          size="sm"
          aria-label={`确认${label}`}
          variant="outline"
          disabled={disabled || busy || !!editor || !governance}
          onClick={() => open(suggestion)}
        >
          <Check className="icon" />
          确认
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`忽略${label}`}
          className="weaker"
          disabled={disabled || busy || !!editor || !governance}
          onClick={() => confirm(suggestion, 'ignore')}
        >
          忽略
        </Button>
      </div>
    );
  }
  const settled =
    value?.status === 'valid' &&
    !!value.id &&
    !!value.result &&
    ['summary' as const, ...value.result.demands.map((_, index) => index)].every((suggestion) =>
      governance?.decisions.some((decision) => decision.analysisId === value.id && decision.suggestion === suggestion),
    );
  const statusLabel = busy
    ? '处理中'
    : value && value.spaceBusy && value.status !== 'running' && ['idle', 'invalidated'].includes(value.status)
      ? '等待其他反馈分析完成'
      : settled
        ? ''
        : value
          ? labels[value.status]
          : '';
  const target =
    editor && typeof editor.suggestion === 'number'
      ? governance?.demands.find((d) => d.id === editor.targetId)
      : undefined;
  const needsReason =
    !!editor &&
    typeof editor.suggestion === 'number' &&
    ((!editor.targetId && !!governance?.demands.length) ||
      (!!target?.owner && target.owner !== (editor.owner || null)));
  const reasonLabel = editor && !editor.targetId ? '补录诉求原因' : '重新分配原因';
  const actionCue = feedbackNeedsAction({
    canGovern,
    demands: [],
    analysis: value
      ? {
          status: value.status,
          canAnalyze: value.canAnalyze,
          spaceBusy: value.spaceBusy,
          autoBlocked,
          suggestions: value.result ? ['summary', ...value.result.demands.map((_, index) => index)] : [],
          decided:
            governance?.decisions
              .filter((decision) => decision.analysisId === value.id)
              .map((decision) => decision.suggestion) ?? [],
        }
      : null,
  });
  const proposals = value?.result?.demands ?? [];
  return (
    <>
      <section className="feedback-quote" aria-label="反馈原文">
        <QuoteHeader item={feedback} />
        <blockquote id="quote-body" tabIndex={-1}>
          {evidenceText(feedback.content, proposals, active, highlight)}
        </blockquote>
        {(manualAction || proposals.length > 0) && (
          <footer>
            <span>
              {proposals.some((d) => d.evidence && feedback.content.includes(d.evidence)) &&
                '点击高亮原文，定位分析建议'}
            </span>
            {manualAction}
          </footer>
        )}
      </section>
      {trace}
      <section className="governance analysis-panel" aria-label="AI 分析建议">
        <div className="row analysis-heading">
          <h3 className="icon-label">
            <Sparkles className="icon" aria-hidden="true" />
            AI 分析建议
          </h3>
          {value && (
            <>
              {(statusLabel || value.reason) && (
                <p className="analysis-state icon-label" role="status">
                  {busy || value.status === 'running' ? (
                    <LoaderCircle className="icon icon-spin" />
                  ) : value.status === 'failed' || value.status === 'invalidated' ? (
                    <CircleAlert className="icon" />
                  ) : null}
                  {statusLabel}
                  {value.reason ? `${statusLabel ? ' · ' : ''}${value.reason}` : ''}
                </p>
              )}
              <span className="grow" />
              <p className="muted calls">
                {productDemo
                  ? '预设建议 · 不调用模型'
                  : value.maxCalls !== null
                    ? `调用 ${value.calls} / ${value.maxCalls}`
                    : `累计调用 ${value.calls} 次`}
              </p>
              {!productDemo && (value.id || autoBlocked) && (
                <span className={cn(actionCue.retryAnalysis && 'needs-action')}>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={
                      disabled || !value.canAnalyze || value.spaceBusy || busy || !!editor || value.status === 'running'
                    }
                    onClick={() => void analyze()}
                  >
                    <RefreshCw className="icon" aria-hidden="true" />
                    {value.status === 'failed' || autoBlocked ? '重试分析' : '重新分析'}
                  </Button>
                </span>
              )}
            </>
          )}
        </div>
        {!value && !error && (
          <p className="muted" role="status">
            正在读取建议…
          </p>
        )}
        {value && (
          <>
            {(() => {
              if (productDemo) return null;
              const hint =
                value.status === 'unconfigured'
                  ? '模型通道尚未配置，可继续人工处理。'
                  : value.status === 'not_allowed'
                    ? '当前输入尚未获准用于模型分析，可继续人工处理。'
                    : disabled
                      ? canGovern
                        ? '请先完成或关闭当前表单。'
                        : '当前身份仅可查看已有建议，不能发起分析或采纳。'
                      : !value.canAnalyze
                        ? '当前无法发起分析，请核对上方原因；可继续人工处理。'
                        : value.status === 'failed' || autoBlocked
                          ? '自动分析已停止，请手动重试；可继续人工处理。'
                          : value.result
                            ? ''
                            : '打开详情后自动分析，切换反馈不中断；失败请手动重试。';
              return hint ? <p className="muted">{hint}</p> : null;
            })()}
            {value.result && (
              <div className="analysis-result">
                <div className={cn('summary-card', actionCue.suggestion('summary') && 'needs-action')}>
                  <div className="proposal-text">
                    <h4>摘要建议</h4>
                    <p>{value.result.summary || '待人工判断'}</p>
                  </div>
                  {actions('summary')}
                </div>
                {proposals.map((d, index) => (
                  <div
                    tabIndex={-1}
                    id={'proposal-' + index}
                    className={cn(
                      'demand-card',
                      actionCue.suggestion(index) && 'needs-action',
                      active === index && 'linked',
                    )}
                    key={index}
                    onFocus={() => highlight(index)}
                    onBlur={() => highlight(-1)}
                    onPointerEnter={() => highlight(index)}
                    onPointerLeave={() => highlight(-1)}
                  >
                    <div className="proposal-text">
                      <div className="row">
                        <span className="proposal-no">建议 {index + 1}</span>
                        <span className="category">
                          <span className="sr-only">分类建议：</span>
                          {d.category ?? '待人工判断'}
                        </span>
                      </div>
                      <strong>{d.text}</strong>
                      {d.evidence && (
                        <button
                          className="evidence"
                          title="回到原文"
                          onClick={() =>
                            jumpTo(document.getElementById('quote-' + index) ? 'quote-' + index : 'quote-body')
                          }
                        >
                          <span>
                            <span className="sr-only">正文依据：</span>
                            {d.evidence}
                          </span>
                          <ArrowUpLeft />
                        </button>
                      )}
                    </div>
                    {actions(index)}
                  </div>
                ))}
                {(value.result.overflow || proposals.length === 10) && (
                  <p className="notice warn">可能遗漏诉求，请补录。</p>
                )}
              </div>
            )}
          </>
        )}
        {editor && (
          <FormDialog
            title={editor.suggestion === 'summary' ? '确认摘要建议' : '确认诉求建议'}
            busy={busy}
            onClose={cancel}
          >
            {error && <p role="alert">{error}</p>}
            {typeof editor.suggestion === 'number' && value?.result?.demands[editor.suggestion] && (
              <p className="inline-source">正文依据 · {value.result.demands[editor.suggestion].evidence}</p>
            )}
            <form
              className="governance-form"
              onChange={() => {
                draftChanged.current = true;
              }}
              onSubmit={(event) => {
                event.preventDefault();
                void confirm(editor.suggestion, decisionFor(editor));
              }}
            >
              <label>
                人工确认内容
                <textarea
                  aria-label="人工确认内容"
                  maxLength={editor.suggestion === 'summary' ? 300 : 200}
                  value={editor.text}
                  onChange={(e) => setEditor({ ...editor, text: e.target.value })}
                />
              </label>
              {typeof editor.suggestion === 'number' && (
                <>
                  <label>
                    目标诉求
                    <select
                      aria-label="目标诉求"
                      value={editor.targetId}
                      onChange={(e) => {
                        const targetId = e.target.value;
                        const next = governance?.demands.find((d) => d.id === targetId);
                        setEditor({ ...editor, targetId, severity: next?.severity ?? '', owner: next?.owner ?? '' });
                      }}
                    >
                      <option value="">新增诉求</option>
                      {governance?.demands.map((d, i) => (
                        <option value={d.id} key={d.id}>
                          诉求 {i + 1} · {d.text || '待复核'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    人工分类
                    <select
                      aria-label="人工分类"
                      value={editor.category}
                      onChange={(e) => setEditor({ ...editor, category: e.target.value })}
                    >
                      <option value="">待人工判断</option>
                      {categories.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <div className="form-grid">
                    <label>
                      严重级别
                      <select
                        aria-label="严重级别"
                        value={editor.severity}
                        onChange={(e) => setEditor({ ...editor, severity: e.target.value })}
                      >
                        <option value="">未定级</option>
                        {severities.map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      诉求负责人
                      <select
                        aria-label="诉求负责人"
                        value={editor.owner}
                        onChange={(e) => setEditor({ ...editor, owner: e.target.value })}
                      >
                        <option value="">未分配</option>
                        {members.map((m) => (
                          <option value={m.id} key={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {needsReason && (
                    <label>
                      {reasonLabel}
                      <input
                        aria-label={reasonLabel}
                        required
                        maxLength={300}
                        value={editor.reason}
                        onChange={(e) => setEditor({ ...editor, reason: e.target.value })}
                      />
                    </label>
                  )}
                  <p className="muted">主题需另行关联。</p>
                </>
              )}
              <div className="row form-actions">
                <Button disabled={busy} type="submit">
                  <Check className="icon" aria-hidden="true" />
                  确认采纳
                </Button>
                <Button variant="ghost" type="button" disabled={busy} onClick={cancel}>
                  取消
                </Button>
              </div>
            </form>
          </FormDialog>
        )}
        {error && !editor && <p role="alert">{error}</p>}
      </section>
    </>
  );
}
