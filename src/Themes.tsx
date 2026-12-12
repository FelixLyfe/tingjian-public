import { ProgressTrack, useWorkflowIndex } from './WorkflowIndex';
import { ArrowUpRight, ArrowLeft, Check, Plus } from 'lucide-react';
import { useObjectNavigation } from './lib/object-navigation';
import { FormDialog } from './components/ui/form-dialog';
import { ThemeObservation } from './ThemeObservation';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { themeList, themeView } from '../shared/themes';
import { governanceConfig } from '../shared/governance';
import { verificationConfig } from '../shared/verification';
import { cn } from './lib/utils';
import { actionCueClass, themeNeedsAction, themeReadyToObserve } from './needs-action';
import { improvementList, type Improvement } from '../shared/improvements';
import { useActionCueNow } from './use-action-cue-now';
import { feedbackBasis, type Feedback } from '../shared/contracts';
import { api, ApiError } from './api';
import { Button } from './components/ui/button';
import { useWorkflowDraft } from './lib/workflow-draft';
export type ThemeView = z.infer<typeof themeView>;
export function ThemeForm({
  feedback,
  onCreated,
  onDirty,
  onBusyChange,
  onInvalidated,
  attribution,
  submitLabel,
  showLinkHint = true,
}: {
  onInvalidated?: () => void;
  onBusyChange?: (busy: boolean) => void;
  feedback: Feedback | undefined;
  onCreated: (value: ThemeView) => void;
  onDirty: (value: boolean) => void;
  attribution?: { demandId: string; version: number; reason: string };
  submitLabel?: string;
  showLinkHint?: boolean;
}) {
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const [configError, setConfigError] = useState('');
  const [configAttempt, setConfigAttempt] = useState(0);
  const [configLoading, setConfigLoading] = useState(true);
  const draft = useWorkflowDraft<{ feedbackId: string; revision: number }>(onDirty);
  const started = useRef(false);
  useEffect(() => {
    const dependencies = feedback ? [{ id: feedback.id, version: feedback.revision, invalidateOnChange: true }] : [];
    if (!started.current && feedback) {
      started.current = true;
      draft.begin({ feedbackId: feedback.id, revision: feedback.revision }, dependencies);
    } else if (draft.reconcile(dependencies)) onInvalidated?.();
  }, [feedback?.id, feedback?.revision]);
  useEffect(() => {
    onBusyChange?.(draft.busy);
    return () => onBusyChange?.(false);
  }, [draft.busy]);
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
        setConfigError('');
        setConfigLoading(true);
        started = true;
      }
      try {
        const next = await api('/governance/config', governanceConfig, { signal: controller.signal });
        if (stopped) return;
        setMembers(next.canManageThemes ? next.members : []);
        setConfigError('');
        loaded = true;
      } catch (reason) {
        if (stopped || controller.signal.aborted) return;
        const denied = reason instanceof ApiError && (reason.status === 401 || reason.status === 403);
        if (denied) {
          loaded = false;
          setMembers([]);
        }
        if (denied || !loaded) setConfigError(reason instanceof Error ? reason.message : '主题权限读取失败');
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
  }, [configAttempt]);
  if (!draft.active) return <p>暂无可用依据，请重新选择当前反馈。</p>;
  return (
    <form
      className="governance-form"
      onChange={() => draft.change()}
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void draft.submit(
          ({ basis, operationId, signal }) =>
            api('/themes', themeView, {
              method: 'POST',
              signal,
              body: JSON.stringify({
                ...basis,
                operationId,
                title: form.get('title'),
                hypothesis: form.get('hypothesis'),
                owner: form.get('owner'),
                confirmed: true,
                ...(attribution
                  ? {
                      attribution: {
                        demandId: attribution.demandId,
                        version: attribution.version,
                        reason: attribution.reason,
                      },
                    }
                  : {}),
              }),
            }),
          onCreated,
        );
      }}
    >
      <fieldset disabled={draft.busy} style={{ display: 'contents' }}>
        {showLinkHint && !attribution && <p className="muted">创建主题后需另行关联诉求。</p>}
        {configLoading && <p role="status">正在读取主题负责人…</p>}
        {configError && (
          <div role="alert">
            {configError}
            <Button type="button" variant="outline" onClick={() => setConfigAttempt((n) => n + 1)}>
              重新读取主题负责人
            </Button>
          </div>
        )}
        <label>
          主题标题
          <input aria-label="主题标题" name="title" required maxLength={120} />
        </label>
        <label>
          问题假设
          <textarea aria-label="问题假设" name="hypothesis" required maxLength={500} />
        </label>
        <label>
          主题负责人
          <select aria-label="主题负责人" name="owner" required>
            <option value="">请选择</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        {draft.error && <p role="alert">{draft.error}</p>}
        <Button type="submit" disabled={draft.busy || configLoading || !!configError || !members.length}>
          <Check className="icon" aria-hidden="true" />
          {submitLabel ?? '确认并创建主题'}
        </Button>
      </fieldset>
    </form>
  );
}
export function ThemesWorkspace({
  onOpenFeedback,
  onDirty,
  initialId,
  onCreateImprovement,
}: {
  onOpenFeedback: (id: string) => void;
  onDirty: (value: boolean) => void;
  initialId?: string;
  onCreateImprovement: (id: string) => void;
}) {
  const [canManage, setCanManage] = useState(false);
  const [cueConfig, setCueConfig] = useState<z.infer<typeof verificationConfig> | null>(null);
  const [configError, setConfigError] = useState('');
  const [configAttempt, setConfigAttempt] = useState(0);
  const createDirty = useRef(false);
  const dirty = useRef(false);
  const reportDirty = (value: boolean) => {
    dirty.current = value;
    onDirty(value || createDirty.current);
  };
  const reportCreateDirty = (value: boolean) => {
    createDirty.current = value;
    onDirty(value || dirty.current);
  };
  const [createBusy, setCreateBusy] = useState(false);
  function cancelCreate() {
    if (createBusy || (createDirty.current && !window.confirm('放弃未保存主题？'))) return;
    setCreating(false);
    reportCreateDirty(false);
  }
  const [items, setItems] = useState<ThemeView[]>([]);
  const [improvements, setImprovements] = useState<Improvement[]>([]);
  const now = useActionCueNow(items.flatMap((theme) => (theme.observation ? [theme.observation.windowEnd] : [])));
  const navigation = useObjectNavigation(initialId);
  const { selected, select: setSelected } = navigation;
  const [feedbacks, setFeedbacks] = useState<Feedback[]>([]);
  const [origin, setOrigin] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const createOpen = useRef(creating);
  createOpen.current = creating;
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let reading = false;
    let configLoaded = false;
    let cueLoaded = false;
    let configStarted = false;
    setConfigError('');
    async function readConfig() {
      try {
        const governance = await api('/governance/config', governanceConfig, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setCanManage(governance.canManageThemes);
        setConfigError('');
        configLoaded = true;
      } catch (e) {
        if (controller.signal.aborted) return;
        const denied = e instanceof ApiError && (e.status === 401 || e.status === 403);
        if (denied) configLoaded = false;
        if (denied || !configLoaded) {
          setCanManage(false);
          setConfigError(e instanceof Error ? e.message : '主题权限读取失败');
        }
      }
      if (controller.signal.aborted) return;
      try {
        const verification = await api('/verification/config', verificationConfig, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setCueConfig(verification);
        cueLoaded = true;
      } catch (e) {
        if (controller.signal.aborted) return;
        const denied = e instanceof ApiError && (e.status === 401 || e.status === 403);
        if (denied) cueLoaded = false;
        if (denied || !cueLoaded) setCueConfig(null);
      }
    }
    async function read() {
      if (reading) return;
      reading = true;
      const configRead = !configStarted || configLoaded ? readConfig() : Promise.resolve();
      configStarted = true;
      try {
        const [nextThemes, nextFeedback, nextImprovements] = await Promise.all([
          api('/themes', themeList, { signal: controller.signal }),
          api('/feedback/basis', feedbackBasis, { signal: controller.signal }),
          api('/improvements', improvementList, { signal: controller.signal }),
        ]);
        if (controller.signal.aborted) return;
        setReadError('');
        setItems(nextThemes);
        setFeedbacks(nextFeedback.items);
        setImprovements(nextImprovements);
        setOrigin((previous) =>
          createOpen.current || nextFeedback.items.some((f) => f.id === previous)
            ? previous
            : (nextFeedback.items[0]?.id ?? ''),
        );
      } catch (reason) {
        if (!controller.signal.aborted) {
          setReadError(reason instanceof Error ? reason.message : '读取失败');
          if (reason instanceof ApiError && [401, 403, 404, 410].includes(reason.status)) {
            setItems([]);
            setFeedbacks([]);
            setImprovements([]);
            setCreating(false);
            createDirty.current = false;
            reportDirty(false);
          }
        }
      } finally {
        await configRead;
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
  }, [refresh, configAttempt]);
  const current = items.find((t) => t.id === selected);
  const basis = feedbacks.find((f) => f.id === origin);
  const index = useWorkflowIndex('主题', items, selected);
  return (
    <section className="objects-workspace">
      <div className="row">
        <h1>问题主题</h1>
        <Button onClick={() => setCreating(true)} disabled={creating || !canManage}>
          <Plus className="icon" aria-hidden="true" />
          新建主题
        </Button>
      </div>
      {configError && (
        <div role="alert">
          {configError}
          <Button variant="outline" onClick={() => setConfigAttempt((n) => n + 1)}>
            重新读取主题权限
          </Button>
        </div>
      )}
      {(error || readError) && <p role="alert">{error || readError}</p>}
      {creating && (
        <FormDialog title="新建主题" busy={createBusy} onClose={cancelCreate}>
          {readError && <p role="alert">{readError}</p>}
          <label className="basis-select">
            依据反馈
            <select
              aria-label="依据反馈"
              disabled={createBusy}
              value={origin}
              onChange={(event) => {
                if (!createDirty.current || window.confirm('切换依据将清空未保存主题，继续？')) {
                  reportCreateDirty(false);
                  setOrigin(event.target.value);
                }
              }}
            >
              {feedbacks.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.recordId} · {f.content.slice(0, 40)}
                  {f.content.length > 40 ? '…' : ''}
                </option>
              ))}
            </select>
          </label>
          {basis && (
            <section className="demand-source" aria-label="主题依据反馈">
              <p className="caption">
                {basis.recordId} · 当前脱敏正文 · 修订 {basis.revision}
              </p>
              <blockquote tabIndex={0}>{basis.content}</blockquote>
            </section>
          )}
          <ThemeForm
            key={origin}
            feedback={basis}
            onInvalidated={() => {
              setCreating(false);
              reportCreateDirty(false);
              setError('来源已更正或删除，相关草稿已清除。请重新核对。');
            }}
            onBusyChange={setCreateBusy}
            onDirty={reportCreateDirty}
            onCreated={(value) => {
              setCreating(false);
              index.reset();
              setSelected(value.id);
              setRefresh((v) => v + 1);
            }}
          />
          <Button variant="ghost" disabled={createBusy} onClick={cancelCreate}>
            取消
          </Button>
        </FormDialog>
      )}
      <div className="objects-grid" data-detail-open={navigation.detailOpen}>
        <div className="object-list">
          {index.tools}
          {!items.length && <p className="small-empty">暂无已确认主题</p>}
          {index.results.map((t) => (
            <button
              className={cn(
                'demand-card object-button',
                actionCueClass(
                  themeNeedsAction(
                    t,
                    cueConfig?.actor ?? null,
                    cueConfig?.themeVerifiers.map((verifier) => verifier.id) ?? [],
                    now,
                    themeReadyToObserve(improvements, t.id),
                  ).list,
                  selected === t.id,
                ),
              )}
              key={t.id}
              ref={(element) => navigation.rowRef(t.id, element)}
              aria-pressed={t.id === selected}
              onClick={() => {
                if (t.id === selected && navigation.detailOpen) return;
                if (dirty.current && !window.confirm('放弃未保存主题内容？')) return;
                reportDirty(false);
                setSelected(t.id);
              }}
            >
              <strong>{t.title}</strong>
              <span data-phase={t.status}>
                {t.status} · {t.feedbackCount} 条反馈 · {t.demandCount} 项诉求
              </span>
              {t.evidenceInsufficient && <span>证据不足，待复核</span>}
            </button>
          ))}
        </div>
        <article className="object-detail" aria-label="主题详情" data-empty={!items.length}>
          <button
            ref={navigation.back}
            className="mobile-back object-back"
            onClick={() => {
              if (dirty.current && !window.confirm('放弃未保存主题内容？')) return;
              reportDirty(false);
              navigation.returnToList();
            }}
          >
            <ArrowLeft className="icon" aria-hidden="true" />
            返回主题列表
          </button>
          {current ? (
            <>
              <h2>{current.title}</h2>
              <ProgressTrack kind="主题" status={current.status} />
              <p>{current.hypothesis || '原依据已撤去，请重新核对。'}</p>
              <p className="muted">
                {current.status} · 版本 {current.version}
              </p>
              {current.evidenceInsufficient && <p className="notice warn">证据不足，不能判定已解决。</p>}
              {current.status === '已确认' && <p className="muted">关联改进项开始执行后自动转为处理中</p>}
              <div className="row">
                <Button
                  disabled={current.evidenceInsufficient || !canManage}
                  onClick={() => onCreateImprovement(current.id)}
                >
                  <Plus className="icon" aria-hidden="true" />
                  新建改进项
                </Button>
              </div>
              <h3>关联诉求</h3>
              {current.demands.map((d) => (
                <Button
                  className="feedback-reference"
                  key={d.id}
                  variant="outline"
                  onClick={() => onOpenFeedback(d.feedbackId)}
                >
                  {d.text || '待复核诉求'} · 查看反馈
                  <ArrowUpRight className="icon" aria-hidden="true" />
                </Button>
              ))}
              <ThemeObservation
                key={current.id}
                theme={current}
                now={now}
                onDirty={reportDirty}
                onSaved={() => setRefresh((v) => v + 1)}
              />
              <details>
                <summary>操作记录</summary>
                {current.audit.map((a) => (
                  <p key={a.operationId}>
                    {a.actor} · {a.action} · {new Date(a.at).toLocaleString('zh-CN')}
                  </p>
                ))}
              </details>
            </>
          ) : (
            index.overview
          )}
        </article>
      </div>
    </section>
  );
}
