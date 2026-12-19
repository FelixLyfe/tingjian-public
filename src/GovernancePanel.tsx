import { ArrowLeft, Check, Copy, Link2, LoaderCircle, Pencil, Plus, RefreshCw, Save } from 'lucide-react';
import { FormDialog } from './components/ui/form-dialog';
import { AnalysisPanel } from './AnalysisPanel';
import { ThemeForm, type ThemeView } from './Themes';
import { themeList } from '../shared/themes';
import { feedbackOutcome } from '../shared/outcomes';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { governanceConfig, governanceView, type Governance, type Demand } from '../shared/governance';
import type { Feedback } from '../shared/contracts';
import { api, ApiError } from './api';
import { Button } from './components/ui/button';
import { cn } from './lib/utils';
import { feedbackNeedsAction } from './needs-action';

type Draft = {
  id: string;
  text: string;
  evidence: string;
  category: string;
  severity: string;
  owner: string;
  notes: string;
  reason: string;
};
type Outcome = z.infer<typeof feedbackOutcome>;
function demandProgress(demands: Demand[]) {
  const present = (['已归因', '待归因', '待处理'] as const).flatMap((status) => {
    const count = demands.filter((demand) => demand.status === status).length;
    return count ? [`${count} 条${status}`] : [];
  });
  return present.length > 1 ? present.join('，') : '';
}
export function GovernancePanel({
  feedback,
  onSaved,
  onDirty,
  trace,
  detailVisible,
  onTheme,
  onImprovement,
}: {
  feedback: Feedback;
  trace?: React.ReactNode;
  detailVisible: boolean;
  onSaved: () => void;
  onDirty: (dirty: boolean) => void;
  onTheme: (id: string, focus?: string) => void;
  onImprovement: (id: string, focus?: string) => void;
}) {
  const [aiEditing, setAiEditing] = useState(false);
  const [themes, setThemes] = useState<ThemeView[]>([]);
  const [linking, setLinking] = useState('');
  const [themeId, setThemeId] = useState('');
  const [linkReason, setLinkReason] = useState('');
  const [creatingDemand, setCreatingDemand] = useState(false);
  const themeDraftDirty = useRef(false);
  const linkDirtyBeforeTheme = useRef(false);
  const [themeBusy, setThemeBusy] = useState(false);
  const [creatingTheme, setCreatingTheme] = useState(false);
  const [value, setValue] = useState<Governance>();
  const [config, setConfig] = useState<z.infer<typeof governanceConfig>>();
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState('');
  const [configAttempt, setConfigAttempt] = useState(0);
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [outcome, setOutcome] = useState<Outcome>();
  const [outcomeError, setOutcomeError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const dirty = useRef(false);
  const current = useRef(value);
  current.current = value;
  const draftBase = useRef<{ version: number; revision: number } | null>(null);
  const operation = useRef(crypto.randomUUID());
  function close() {
    draftBase.current = null;
    setDraft(undefined);
    setLinking('');
    setCreatingTheme(false);
    dirty.current = false;
    onDirty(false);
  }
  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;
    let reading = false;
    let loaded = false;
    let started = false;
    async function read() {
      if (reading) return;
      reading = true;
      if (!started) {
        setConfigLoading(true);
        setConfigError('');
        started = true;
      }
      try {
        const next = await api('/governance/config', governanceConfig, { signal: controller.signal });
        if (stopped) return;
        setConfig(next);
        setConfigError('');
        loaded = true;
      } catch (reason) {
        if (stopped || controller.signal.aborted) return;
        const denied = reason instanceof ApiError && (reason.status === 401 || reason.status === 403);
        if (denied) {
          loaded = false;
          setConfig(undefined);
        }
        if (denied || !loaded) setConfigError(reason instanceof Error ? reason.message : '处理配置读取失败');
      } finally {
        reading = false;
        if (!stopped) setConfigLoading(false);
      }
    }
    void read();
    const timer = window.setInterval(() => {
      if (loaded) void read();
    }, 3000);
    return () => {
      stopped = true;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [feedback.id, configAttempt]);
  useEffect(() => {
    const controller = new AbortController();
    let reading = false;
    async function read() {
      if (reading) return;
      reading = true;
      try {
        const next = await api(`/feedback/${feedback.id}/governance`, governanceView, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (current.current && next.version < current.current.version) return;
        if (current.current && next.revision !== current.current.revision) {
          setValue(next);
          close();
          onSaved();
        } else if (dirty.current && current.current && next.version !== current.current.version)
          setError('记录已更新，草稿未保存。请取消后重新核对。');
        else if (!dirty.current) setValue(next);
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && [401, 404, 410].includes(reason.status)) {
          close();
          setValue(undefined);
          onSaved();
        }
        setError(reason instanceof Error ? reason.message : '人工结果读取失败');
      } finally {
        reading = false;
      }
    }
    void read();
    const timer = window.setInterval(read, 3000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      onDirty(false);
    };
  }, [feedback.id]);
  useEffect(() => {
    const controller = new AbortController();
    let reading = false;
    async function read() {
      if (reading) return;
      reading = true;
      try {
        const next = await api(`/feedback/${feedback.id}/outcome`, feedbackOutcome, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setOutcome(next);
          setOutcomeError('');
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setOutcome(undefined);
          setOutcomeError(reason instanceof Error ? reason.message : '有效结果暂不可用');
        }
      } finally {
        reading = false;
      }
    }
    void read();
    const timer = window.setInterval(read, 3000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [feedback.id]);
  async function startLink(d: Demand) {
    if (dirty.current && !window.confirm('放弃未保存修改？')) return;
    close();
    setError('');
    try {
      setThemes(await api('/themes', themeList));
      draftBase.current = value ? { version: value.version, revision: value.revision } : null;
      operation.current = crypto.randomUUID();
      setLinking(d.id);
      setThemeId(d.themeId ?? '');
      setLinkReason('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '主题读取失败');
    }
  }
  async function attribute() {
    if (!value) return;
    const theme = themes.find((t) => t.id === themeId);
    if (!theme) return;
    setBusy(true);
    try {
      setValue(
        await api(`/feedback/${feedback.id}/attribution`, governanceView, {
          method: 'POST',
          body: JSON.stringify({
            operationId: operation.current,
            revision: draftBase.current?.revision ?? value.revision,
            version: draftBase.current?.version ?? value.version,
            demandId: linking,
            themeId,
            themeVersion: theme.version,
            reason: linkReason,
          }),
        }),
      );
      close();
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '归因失败');
    } finally {
      setBusy(false);
    }
  }
  function edit(d?: Demand) {
    if (dirty.current && !window.confirm('有未保存修改，放弃并继续？')) return;
    draftBase.current = value ? { version: value.version, revision: value.revision } : null;
    operation.current = crypto.randomUUID();
    setCreatingDemand(!d);
    setCopyStatus('');
    setDraft({
      id: d?.id ?? crypto.randomUUID(),
      text: d?.text ?? '',
      evidence: d?.evidence ?? '',
      category: d?.category ?? '',
      severity: d?.severity ?? '',
      owner: d?.owner ?? '',
      notes: d?.notes ?? '',
      reason: '',
    });
    setError('');
  }
  async function copySource() {
    try {
      await navigator.clipboard.writeText(feedback.content);
      setCopyStatus('正文已复制');
    } catch {
      setCopyStatus('复制失败，请选择正文手动复制。');
    }
  }
  function change(key: keyof Draft, text: string) {
    setDraft((previous) => (previous ? { ...previous, [key]: text } : previous));
    dirty.current = true;
    onDirty(true);
    operation.current = crypto.randomUUID();
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || !value) return;
    setBusy(true);
    setError('');
    const { reason, ...input } = draft;
    try {
      const next = await api(`/feedback/${feedback.id}/governance`, governanceView, {
        method: 'POST',
        body: JSON.stringify({
          operationId: operation.current,
          revision: draftBase.current?.revision ?? value.revision,
          version: draftBase.current?.version ?? value.version,
          reason,
          demand: {
            ...input,
            category: input.category || null,
            severity: input.severity || null,
            owner: input.owner || null,
          },
        }),
      });
      setValue(next);
      close();
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }
  function backToAttribution() {
    if (themeBusy || (themeDraftDirty.current && !window.confirm('放弃主题草稿并返回关联？'))) return;
    setCreatingTheme(false);
    dirty.current = linkDirtyBeforeTheme.current;
    onDirty(dirty.current);
  }
  function cancelDemand() {
    if (!busy && !themeBusy && (!dirty.current || window.confirm('放弃未保存修改？'))) close();
  }
  const demandCue = feedbackNeedsAction({
    canGovern: !!config?.enabled,
    demands: (value?.demands ?? []).map((demand) => ({ id: demand.id, status: demand.status })),
  });
  const demandForm = draft && (
    <form className="governance-form" onSubmit={save}>
      <label>
        诉求表述
        <input
          aria-label="诉求表述"
          autoFocus
          required
          maxLength={200}
          value={draft.text}
          onChange={(e) => change('text', e.target.value)}
        />
      </label>
      <details className="demand-source" open>
        <summary>当前脱敏正文</summary>
        <p className="caption">
          {feedback.kind === 'complaint' ? '投诉' : '建议'} · {feedback.recordId} · 修订 {feedback.revision}
        </p>
        <blockquote>{feedback.content}</blockquote>
        <div className="row">
          <Button type="button" variant="ghost" size="sm" onClick={copySource}>
            <Copy className="icon" aria-hidden="true" />
            复制正文
          </Button>
          <span role="status">{copyStatus}</span>
        </div>
      </details>
      <label>
        正文依据
        <textarea
          aria-label="正文依据"
          required
          maxLength={300}
          value={draft.evidence}
          onChange={(e) => change('evidence', e.target.value)}
        />
      </label>
      <div className="form-grid">
        <label>
          人工分类
          <select aria-label="人工分类" value={draft.category} onChange={(e) => change('category', e.target.value)}>
            <option value="">待人工判断</option>
            {draft.category && !config?.categories.some((c) => c === draft.category) && (
              <option>{draft.category}</option>
            )}
            {config?.categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          严重级别
          <select aria-label="严重级别" value={draft.severity} onChange={(e) => change('severity', e.target.value)}>
            <option value="">未定级</option>
            {['P0', 'P1', 'P2', 'P3'].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      <label>
        诉求负责人
        <select aria-label="诉求负责人" value={draft.owner} onChange={(e) => change('owner', e.target.value)}>
          <option value="">未分配</option>
          {config?.members.map((m) => (
            <option value={m.id} key={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        处理备注
        <textarea
          aria-label="处理备注"
          maxLength={1000}
          value={draft.notes}
          onChange={(e) => change('notes', e.target.value)}
        />
      </label>
      <label>
        补录或变更原因
        <input
          aria-label="补录或变更原因"
          maxLength={300}
          value={draft.reason}
          onChange={(e) => change('reason', e.target.value)}
        />
      </label>
      <div className="row form-actions">
        <Button type="submit" disabled={busy}>
          {busy ? (
            <LoaderCircle className="icon icon-spin" aria-hidden="true" />
          ) : (
            <Save className="icon" aria-hidden="true" />
          )}
          {busy ? '保存中…' : '保存诉求'}
        </Button>
        <Button
          variant="ghost"
          type="button"
          disabled={busy}
          onClick={() => {
            if (!dirty.current || window.confirm('放弃未保存修改？')) close();
          }}
        >
          取消
        </Button>
      </div>
    </form>
  );
  const identifyDemand = (!draft || creatingDemand) && (
    <span className={cn(demandCue.identifyDemand && 'needs-action')}>
      <Button
        variant={value?.demands.length ? 'outline' : 'default'}
        disabled={!config?.enabled || aiEditing || !!draft}
        onClick={() => edit()}
      >
        <Plus className="icon" aria-hidden="true" />
        识别新诉求
      </Button>
    </span>
  );
  return (
    <>
      <AnalysisPanel
        trace={trace}
        manualAction={value && !value.demands.length ? identifyDemand : null}
        feedback={feedback}
        visible={detailVisible}
        governance={value}
        members={config?.members}
        onSaved={onSaved}
        onGoverned={setValue}
        canGovern={!!config?.enabled}
        disabled={!!draft || !!linking || !config?.enabled}
        onDirty={(flag) => {
          setAiEditing(flag);
          dirty.current = flag;
          onDirty(flag);
        }}
      />
      <section className="governance" aria-label="人工诉求处理">
        <div className="row">
          <h3 tabIndex={-1}>人工诉求处理</h3>
        </div>
        {outcomeError ? (
          <p role="alert" className="notice warn">
            {outcomeError}
          </p>
        ) : outcome ? (
          <p className="notice">{outcome.complete ? '问题改进闭环成立' : '尚未形成问题改进闭环'}</p>
        ) : null}
        {!!value?.demands.length && <p className="muted">已归因不等于已解决；各诉求须有有效主归因和验证依据。</p>}
        {configLoading && <p role="status">正在读取处理权限与分类…</p>}
        {configError && (
          <div className="notice warn">
            <p role="alert">处理配置读取失败：{configError}。请重试。</p>
            <Button
              variant="outline"
              size="sm"
              disabled={configLoading}
              onClick={() => setConfigAttempt((value) => value + 1)}
            >
              <RefreshCw className="icon" aria-hidden="true" />
              重新读取处理配置
            </Button>
          </div>
        )}
        {error && !draft && !linking && (
          <p role="alert" className="notice warn">
            {error}
          </p>
        )}
        {!value ? (
          <p role="status">正在读取人工结果…</p>
        ) : (
          <>
            {value.summary && <p>人工摘要：{value.summary}</p>}
            {(() => {
              const progress = demandProgress(value.demands);
              return progress ? <p>{progress}</p> : null;
            })()}
            {!value.demands.length && <p className="muted">尚未识别诉求</p>}
            {value.demands.map((d, index) => {
              const result = outcome?.demands.find((item) => item.id === d.id);
              const themeId = result?.themeId ?? d.themeId;
              const themeFocus = `theme-${d.id}`;
              return (
                <div className={cn('demand-card', demandCue.demand(d.id) && 'needs-action')} key={d.id}>
                  <div className="row">
                    <strong>
                      诉求 {index + 1} · {d.text || '来源已更正，请重新确认'}
                    </strong>
                    <span className="tag">{d.status}</span>
                  </div>
                  <p className="muted">
                    {d.category ?? '待人工判断'} · {d.severity ?? '未定级'} ·{' '}
                    {config?.members.find((m) => m.id === d.owner)?.name ?? '未分配'}
                  </p>
                  {d.evidence && <p>依据：{d.evidence}</p>}
                  {d.notes && <p>备注：{d.notes}</p>}
                  {d.needsReview && <p className="notice warn">来源已更正，当前结果待复核。</p>}
                  {result?.reason && result.reason !== '当前主题验证有效' && <p className="muted">{result.reason}</p>}
                  {themeId ? (
                    <div className="demand-outcome-action">
                      <Button
                        size="sm"
                        variant="outline"
                        data-return-focus={themeFocus}
                        onClick={() => onTheme(themeId, themeFocus)}
                      >
                        主主题 {result?.themeTitle || '…'}
                      </Button>
                      {result && (
                        <span className="muted">
                          · {result.themeStatus}
                          {!result.complete && result.themeStatus === '已解决' ? ' · 历史结论当前无效' : ''}
                        </span>
                      )}
                    </div>
                  ) : (
                    result && <p className="muted">尚未关联主主题</p>
                  )}
                  {(result?.improvements ?? []).map((a) => {
                    const focus = `improvement-${a.id}`;
                    return (
                      <div key={a.id} className="demand-outcome-action">
                        <Button
                          size="sm"
                          variant="ghost"
                          data-return-focus={focus}
                          onClick={() => onImprovement(a.id, focus)}
                        >
                          改进项 {a.title}
                        </Button>
                        <span className="muted">
                          · {a.status}
                          {a.effective ? '，当前验证有效' : '，尚未通过有效验证'}
                        </span>
                      </div>
                    );
                  })}
                  <div className="row">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!config?.enabled || busy || aiEditing}
                      onClick={() => edit(d)}
                    >
                      <Pencil className="icon" aria-hidden="true" />
                      编辑诉求 {index + 1}
                    </Button>
                    {['待归因', '已归因'].includes(d.status) && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!config?.enabled || busy || aiEditing}
                        onClick={() => startLink(d)}
                      >
                        <Link2 className="icon" aria-hidden="true" />
                        关联主题 {index + 1}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
            {linking && (
              <FormDialog
                title={creatingTheme ? '新建主题' : '关联主题'}
                busy={busy || themeBusy}
                onClose={cancelDemand}
              >
                {error && (
                  <p role="alert" className="notice warn">
                    {error}
                  </p>
                )}
                {creatingTheme ? (
                  <>
                    {value.demands.find((d) => d.id === linking)?.themeId && (
                      <label>
                        归因变更原因
                        <input
                          aria-label="归因变更原因"
                          value={linkReason}
                          maxLength={300}
                          onChange={(e) => {
                            setLinkReason(e.target.value);
                            operation.current = crypto.randomUUID();
                            dirty.current = true;
                            onDirty(true);
                          }}
                        />
                      </label>
                    )}
                    <ThemeForm
                      feedback={feedback}
                      attribution={{
                        demandId: linking,
                        version: draftBase.current?.version ?? value.version,
                        reason: linkReason,
                      }}
                      submitLabel="新建主题并设为主归因"
                      showLinkHint={false}
                      onBusyChange={setThemeBusy}
                      onDirty={(flag) => {
                        themeDraftDirty.current = flag;
                        dirty.current = linkDirtyBeforeTheme.current || flag;
                        onDirty(dirty.current);
                      }}
                      onCreated={async () => {
                        try {
                          setValue(await api(`/feedback/${feedback.id}/governance`, governanceView));
                        } catch {
                          /* 已落库，关闭后由轮询刷新 */
                        }
                        close();
                        onSaved();
                      }}
                    />
                    <Button variant="ghost" disabled={themeBusy} onClick={backToAttribution}>
                      <ArrowLeft className="icon" aria-hidden="true" />
                      返回关联主题
                    </Button>
                  </>
                ) : (
                  <div className="governance-form">
                    <label>
                      主问题主题
                      <select
                        aria-label="主问题主题"
                        value={themeId}
                        onChange={(e) => {
                          setThemeId(e.target.value);
                          operation.current = crypto.randomUUID();
                          dirty.current = true;
                          onDirty(true);
                        }}
                      >
                        <option value="">选择已确认主题</option>
                        {themes
                          .filter((t) => !t.evidenceInsufficient && ['已确认', '处理中'].includes(t.status))
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.title}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      归因变更原因
                      <input
                        aria-label="归因变更原因"
                        value={linkReason}
                        maxLength={300}
                        onChange={(e) => {
                          setLinkReason(e.target.value);
                          operation.current = crypto.randomUUID();
                          dirty.current = true;
                          onDirty(true);
                        }}
                      />
                    </label>
                    <div className="row form-actions">
                      <Button disabled={busy || !themeId} onClick={attribute}>
                        <Check className="icon" aria-hidden="true" />
                        确认主归因
                      </Button>
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          linkDirtyBeforeTheme.current = dirty.current;
                          themeDraftDirty.current = false;
                          setCreatingTheme(true);
                        }}
                      >
                        <Plus className="icon" aria-hidden="true" />
                        新建主题
                      </Button>
                      <Button variant="ghost" disabled={busy} onClick={cancelDemand}>
                        取消
                      </Button>
                    </div>
                  </div>
                )}
              </FormDialog>
            )}
            {!!value?.demands.length && identifyDemand}
            {draft && (
              <FormDialog title={creatingDemand ? '识别新诉求' : '编辑诉求'} busy={busy} onClose={cancelDemand}>
                {error && (
                  <p role="alert" className="notice warn">
                    {error}
                  </p>
                )}
                {demandForm}
              </FormDialog>
            )}
            <details className="secondary-disclosure">
              <summary>操作记录（{value.audit.length}）</summary>
              {value.audit
                .slice()
                .reverse()
                .map((a) => (
                  <p className="audit-row" key={a.operationId}>
                    {new Date(a.at).toLocaleString('zh-CN')} · {a.actor} · {a.action}
                    {a.reason ? ` · ${a.reason}` : ''}
                    {a.changes &&
                      Object.entries(a.changes).map(([key, pair]) => (
                        <span key={key}>
                          {' '}
                          ·{' '}
                          {(
                            { category: '分类', severity: '级别', owner: '负责人', themeId: '主主题' } as Record<
                              string,
                              string
                            >
                          )[key] ?? key}
                          ：{pair?.[0] ?? '无'} → {pair?.[1] ?? '无'}
                        </span>
                      ))}
                  </p>
                ))}
            </details>
          </>
        )}
      </section>
    </>
  );
}
