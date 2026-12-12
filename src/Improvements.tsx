import { ProgressTrack, useWorkflowIndex } from './WorkflowIndex';
import { ArrowLeft, Check, Pencil, Plus, Save, Tags } from 'lucide-react';
import { useObjectNavigation } from './lib/object-navigation';
import { FormDialog } from './components/ui/form-dialog';
import { ImprovementVerification } from './ImprovementVerification';
import { verificationConfig } from '../shared/verification';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { improvementList, improvementView, type Improvement } from '../shared/improvements';
import { themeList } from '../shared/themes';
import { governanceConfig } from '../shared/governance';
import { api, ApiError } from './api';
import { Button } from './components/ui/button';
import { cn } from './lib/utils';
import { actionCueClass, improvementNeedsAction } from './needs-action';
import { dateInput, editedTime } from './lib/datetime';
import { useWorkflowDraft } from './lib/workflow-draft';
import { useActionCueNow } from './use-action-cue-now';
const date = (time: number) => new Date(time).toLocaleString('zh-CN');
export function ImprovementsWorkspace({
  initialTheme,
  initialId,
  restore,
  onDirty,
  onOpenTheme,
}: {
  initialId?: string;
  initialTheme?: string;
  restore?: { id: string; scroll: number } | null;
  onDirty: (value: boolean) => void;
  onOpenTheme: (themeId: string, improvementId: string) => void;
}) {
  const dirty = useRef({ create: false, plan: false, verification: false });
  function reportDirty(form: keyof typeof dirty.current, flag: boolean) {
    dirty.current[form] = flag;
    onDirty(Object.values(dirty.current).some(Boolean));
  }
  function clearDirty() {
    dirty.current = { create: false, plan: false, verification: false };
    onDirty(false);
  }
  useEffect(() => () => onDirty(false), []);
  const createDraft = useWorkflowDraft<Record<string, number>>((flag) => reportDirty('create', flag));
  const planDraft = useWorkflowDraft<{
    id: string;
    version: number;
    kind: 'plan' | 'verification' | 'confirm-plan';
    plannedStart: number;
    expectedAt: number;
  }>((flag) => reportDirty('plan', flag));
  const autoCreated = useRef(false);
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [actorId, setActorId] = useState('');
  const [cueConfig, setCueConfig] = useState<z.infer<typeof verificationConfig> | null>(null);
  const [items, setItems] = useState<Improvement[]>([]);
  const [themes, setThemes] = useState<z.infer<typeof themeList>>([]);
  const now = useActionCueNow(
    items.flatMap((item) =>
      item.review && !item.review.acceptedAt && !item.review.result ? [item.review.windowStart] : [],
    ),
  );
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const navigation = useObjectNavigation(initialId);
  const { selected, select: setSelected } = navigation;
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [readError, setReadError] = useState('');
  const [configError, setConfigError] = useState('');
  const [configAttempt, setConfigAttempt] = useState(0);
  const [choosingTheme, setChoosingTheme] = useState(false);
  const themeTrigger = useRef<HTMLButtonElement>(null);
  const restored = useRef(false);
  const creating = createDraft.active;
  const editor = planDraft.basis?.kind === 'confirm-plan' ? null : (planDraft.basis?.kind ?? null);
  const busy = createDraft.busy || planDraft.busy;
  const themeDependencies = (values: z.infer<typeof themeList>) =>
    values.map((t) => ({ id: `theme:${t.id}`, version: t.version, revoked: t.evidenceInsufficient }));
  function beginCreate(values = themes) {
    createDraft.begin(
      Object.fromEntries(values.map((t) => [t.id, t.version])),
      themeDependencies(values.filter((t) => t.id === initialTheme)),
    );
    setError('');
  }
  useEffect(() => {
    const controller = new AbortController();
    let reading = false;
    let configLoaded = false;
    let configStarted = false;
    setConfigError('');
    async function readConfig() {
      try {
        const [v, g] = await Promise.all([
          api('/verification/config', verificationConfig, { signal: controller.signal }),
          api('/governance/config', governanceConfig, { signal: controller.signal }),
        ]);
        if (controller.signal.aborted) return;
        setCueConfig(v);
        setCapabilities(v.actor.capabilities);
        setActorId(v.actor.id);
        setMembers(g.enabled ? g.executors : []);
        setConfigError('');
        configLoaded = true;
      } catch (e) {
        if (controller.signal.aborted) return;
        const denied = e instanceof ApiError && (e.status === 401 || e.status === 403);
        if (denied) configLoaded = false;
        if (denied || !configLoaded) {
          setCueConfig(null);
          setCapabilities([]);
          setMembers([]);
          setConfigError(e instanceof Error ? e.message : '改进权限读取失败');
        }
      }
    }
    async function read() {
      if (reading) return;
      reading = true;
      const configRead = !configStarted || configLoaded ? readConfig() : Promise.resolve();
      configStarted = true;
      try {
        const [nextItems, nextThemes] = await Promise.all([
          api('/improvements', improvementList, { signal: controller.signal }),
          api('/themes', themeList, { signal: controller.signal }),
        ]);
        if (controller.signal.aborted) return;
        const dependencies = themeDependencies(nextThemes);
        const creationRevoked = createDraft.reconcile(dependencies);
        const planRevoked = planDraft.reconcile([
          ...dependencies,
          ...nextItems.map((i) => ({ id: `improvement:${i.id}`, version: i.version, revoked: i.evidenceInsufficient })),
        ]);
        if (creationRevoked || planRevoked) setError('主题依据已撤去，相关草稿已清除，请重新核对。');
        setReadError('');
        setItems(nextItems);
        setThemes(nextThemes);
        if (initialTheme && !autoCreated.current) {
          autoCreated.current = true;
          beginCreate(nextThemes);
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setReadError(reason instanceof Error ? reason.message : '读取失败');
          if (reason instanceof ApiError && [401, 403, 404, 410].includes(reason.status)) {
            setItems([]);
            setThemes([]);
            createDraft.close();
            planDraft.close();
            clearDirty();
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
    };
  }, [refresh, configAttempt]);
  const current = items.find((item) => item.id === selected);
  const improvementCue = current
    ? improvementNeedsAction(current, cueConfig?.actor ?? null, cueConfig?.verifiers ?? [], now)
    : null;
  useEffect(() => {
    if (!restore || current?.id !== restore.id || restored.current) return;
    const frame = requestAnimationFrame(() => {
      restored.current = true;
      themeTrigger.current?.focus({ preventScroll: true });
      window.scrollTo(0, restore.scroll);
    });
    return () => cancelAnimationFrame(frame);
  }, [restore, current?.id]);
  function openRelatedTheme() {
    if (!current) return;
    if (current.themeIds.length === 1) onOpenTheme(current.themeIds[0], current.id);
    else setChoosingTheme(true);
  }
  function beginPlan(kind: 'plan' | 'verification' | 'confirm-plan') {
    if (!current) return;
    planDraft.begin(
      {
        id: current.id,
        version: current.version,
        kind,
        plannedStart: current.plannedStart,
        expectedAt: current.expectedAt,
      },
      [
        { id: `improvement:${current.id}`, version: current.version, revoked: current.evidenceInsufficient },
        ...themeDependencies(themes.filter((t) => current.themeIds.includes(t.id))),
      ],
    );
    setError('');
  }
  function transition(payload: object) {
    return planDraft.submit(
      ({ basis, operationId, signal }) =>
        api(`/improvements/${basis.id}/transition`, improvementView, {
          method: 'POST',
          signal,
          body: JSON.stringify({ operationId, version: basis.version, ...payload }),
        }),
      (result) => setItems((old) => old.map((v) => (v.id === result.id ? result : v))),
    );
  }
  function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const ids = data.getAll('theme');
    void createDraft.submit(
      ({ basis, dependencies, operationId, signal }) =>
        api('/improvements', improvementView, {
          method: 'POST',
          signal,
          body: JSON.stringify({
            operationId,
            themes: ids.map((value) => {
              const id = String(value);
              return { id, version: basis[id] ?? dependencies.find((ref) => ref.id === `theme:${id}`)?.version };
            }),
            title: data.get('title'),
            description: data.get('description'),
            owner: data.get('owner'),
            plannedStart: new Date(String(data.get('plannedStart'))).getTime(),
            expectedAt: new Date(String(data.get('expectedAt'))).getTime(),
            verification: data.get('verification'),
          }),
        }),
      (result) => {
        index.reset();
        if (!editor && !dirty.current.plan && !dirty.current.verification) setSelected(result.id);
        setRefresh((v) => v + 1);
      },
    );
  }
  function field(label: string, name: string, type = 'text', maxLength = 500, defaultValue = '') {
    return (
      <label>
        {label}
        {type === 'textarea' ? (
          <textarea aria-label={label} name={name} required maxLength={maxLength} />
        ) : (
          <input
            aria-label={label}
            name={name}
            type={type}
            defaultValue={defaultValue}
            required
            maxLength={maxLength}
          />
        )}
      </label>
    );
  }
  function cancelEditor() {
    if (planDraft.cancel('放弃未保存修改？')) setError('');
  }
  function cancelCreate() {
    createDraft.cancel('放弃未保存改进项？');
  }
  const index = useWorkflowIndex('改进项', items, selected);
  return (
    <section className="objects-workspace">
      <div className="row">
        <h1>改进项</h1>
        <Button disabled={creating || !members.length} onClick={() => beginCreate()}>
          <Plus className="icon" aria-hidden="true" />
          新建改进项
        </Button>
      </div>
      {configError && (
        <div role="alert">
          {configError}
          <Button variant="outline" onClick={() => setConfigAttempt((n) => n + 1)}>
            重新读取改进权限
          </Button>
        </div>
      )}
      {(error || planDraft.error || readError) && !creating && !editor && (
        <p role="alert">{error || planDraft.error || readError}</p>
      )}
      {creating && (
        <FormDialog title="新建改进项" busy={busy} onClose={cancelCreate}>
          {(error || readError) && <p role="alert">{error || readError}</p>}
          <form
            className="governance-form"
            onChange={(event) => {
              const ids = new FormData(event.currentTarget).getAll('theme');
              createDraft.change(themeDependencies(themes.filter((t) => ids.includes(t.id))));
            }}
            onSubmit={create}
          >
            <fieldset disabled={createDraft.busy} style={{ display: 'contents' }}>
              {createDraft.error && <p role="alert">{createDraft.error}</p>}
              <fieldset>
                <legend>关联问题主题（可多选）</legend>
                {themes
                  .filter((t) => !t.evidenceInsufficient)
                  .map((t) => (
                    <label className="checkbox-label" key={t.id}>
                      <input type="checkbox" name="theme" value={t.id} defaultChecked={t.id === initialTheme} />
                      {t.title}
                    </label>
                  ))}
              </fieldset>
              {field('改进项标题', 'title', 'text', 120)}
              {field('行动说明', 'description', 'textarea', 1000)}
              <label>
                改进负责人
                <select aria-label="改进负责人" name="owner" required>
                  <option value="">请选择</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="form-grid">
                {field('计划开始时间', 'plannedStart', 'datetime-local')}
                {field('预计生效时间', 'expectedAt', 'datetime-local')}
              </div>
              {field('计划验证方式', 'verification', 'textarea')}
              <div className="row">
                <Button type="submit" disabled={busy}>
                  <Save className="icon" aria-hidden="true" />
                  保存改进计划
                </Button>
                <Button variant="ghost" type="button" disabled={busy} onClick={cancelCreate}>
                  取消
                </Button>
              </div>
            </fieldset>
          </form>
        </FormDialog>
      )}
      <div className="objects-grid" data-detail-open={navigation.detailOpen}>
        <div className="object-list">
          {index.tools}
          {!items.length && <p className="small-empty">暂无改进项</p>}
          {index.results.map((item) => (
            <button
              className={cn(
                'demand-card object-button',
                actionCueClass(
                  improvementNeedsAction(item, cueConfig?.actor ?? null, cueConfig?.verifiers ?? [], now).list,
                  item.id === selected,
                ),
              )}
              key={item.id}
              ref={(element) => navigation.rowRef(item.id, element)}
              aria-pressed={item.id === selected}
              onClick={() => {
                if (item.id === selected && navigation.detailOpen) return;
                if ((editor || dirty.current.verification) && !window.confirm('放弃未保存修改？')) return;
                planDraft.close();
                reportDirty('verification', false);
                setSelected(item.id);
              }}
            >
              <strong>{item.title}</strong>
              <span data-phase={item.status}>
                {item.status} · {item.themeIds.length} 个主题
              </span>
            </button>
          ))}
        </div>
        <article className="object-detail" aria-label="改进项详情" data-empty={!items.length}>
          <button
            ref={navigation.back}
            className="mobile-back object-back"
            onClick={() => {
              if ((editor || dirty.current.verification) && !window.confirm('放弃未保存修改？')) return;
              planDraft.close();
              reportDirty('verification', false);
              navigation.returnToList();
            }}
          >
            <ArrowLeft className="icon" aria-hidden="true" />
            返回改进项列表
          </button>
          {current ? (
            <>
              <h2>{current.title}</h2>
              <span className="tag">{current.status}</span>
              <ProgressTrack kind="改进项" status={current.status} />
              <p>{current.description}</p>
              <div className="delivery-info">
                <p>
                  <span>改进负责人</span>
                  {members.find((m) => m.id === current.owner)?.name ??
                    (cueConfig?.actor.id === current.owner ? cueConfig.actor.name : current.owner)}
                </p>
                <p>
                  <span>计划时间</span>
                  {date(current.plannedStart)} → {date(current.expectedAt)}
                </p>
                <p>
                  <span>验证方式</span>
                  {current.verification || '依据已变更，待复核'}
                </p>
                {current.evidenceInsufficient && <p className="notice warn">证据不足，已清除旧依据派生内容。</p>}
                <div className="theme-link">
                  <Button
                    ref={themeTrigger}
                    variant="outline"
                    disabled={!current.themeIds.length}
                    onClick={openRelatedTheme}
                  >
                    <Tags className="icon" aria-hidden="true" />
                    查看关联主题
                  </Button>
                  {choosingTheme && (
                    <FormDialog title="查看关联主题" onClose={() => setChoosingTheme(false)}>
                      <div className="related-theme-options">
                        {current.themeIds.map((id) => (
                          <Button
                            variant="outline"
                            key={id}
                            disabled={!themes.some((t) => t.id === id)}
                            onClick={() => onOpenTheme(id, current.id)}
                          >
                            {themes.find((t) => t.id === id)?.title ?? '主题不可用'}
                          </Button>
                        ))}
                      </div>
                    </FormDialog>
                  )}
                  <span>
                    {current.themeIds.map((id) => themes.find((t) => t.id === id)?.title ?? '主题不可用').join('、')}
                  </span>
                </div>
                {current.releaseVersion && (
                  <>
                    <p>
                      <span>生效版本</span>
                      {current.releaseVersion} · {current.releasedAt !== null ? date(current.releasedAt) : ''}
                    </p>
                    <p>
                      <span>证据引用</span>
                      {current.evidence}
                    </p>
                  </>
                )}
              </div>
              {(!current.evidenceInsufficient || current.executionPending) &&
                (members.length > 0 || capabilities.includes('execute')) && (
                  <div className="row">
                    {(current.status === '计划中' || current.executionPending) &&
                      capabilities.includes('execute') &&
                      actorId === current.owner && (
                        <span className={cn(improvementCue?.confirmPlan && 'needs-action')}>
                          <Button
                            disabled={busy}
                            onClick={() => {
                              if (
                                window.confirm(
                                  current.evidenceInsufficient
                                    ? '确认接手责任？确认后仍须重核依据。'
                                    : '确认接受责任与计划并开始执行？',
                                )
                              ) {
                                beginPlan('confirm-plan');
                                void transition({ action: 'confirm-plan', accepted: true });
                              }
                            }}
                          >
                            <Check className="icon" aria-hidden="true" />
                            {current.evidenceInsufficient ? '确认接手责任' : '确认责任与计划'}
                          </Button>
                        </span>
                      )}
                    {!current.evidenceInsufficient &&
                      capabilities.includes('execute') &&
                      actorId === current.owner &&
                      ['计划中', '执行中'].includes(current.status) && (
                        <Button
                          variant="outline"
                          onClick={() => {
                            beginPlan('plan');
                          }}
                        >
                          <Pencil className="icon" aria-hidden="true" />
                          变更计划
                        </Button>
                      )}
                  </div>
                )}
              {editor && (
                <FormDialog title={editor === 'plan' ? '变更计划' : '提交待验证'} busy={busy} onClose={cancelEditor}>
                  {(error || readError) && <p role="alert">{error || readError}</p>}
                  <form
                    className="governance-form"
                    onChange={() => planDraft.change()}
                    onSubmit={(event) => {
                      event.preventDefault();
                      const data = new FormData(event.currentTarget);
                      void transition(
                        editor === 'plan'
                          ? {
                              action: 'edit-plan',
                              plannedStart: editedTime(data.get('plannedStart'), planDraft.basis!.plannedStart),
                              expectedAt: editedTime(data.get('expectedAt'), planDraft.basis!.expectedAt),
                              reason: data.get('reason'),
                            }
                          : {
                              action: 'submit-verification',
                              releaseVersion: data.get('releaseVersion'),
                              releasedAt: new Date(String(data.get('releasedAt'))).getTime(),
                              evidence: data.get('evidence'),
                              verification: data.get('verification'),
                            },
                      );
                    }}
                  >
                    <fieldset disabled={planDraft.busy} style={{ display: 'contents' }}>
                      {planDraft.error && <p role="alert">{planDraft.error}</p>}
                      {editor === 'plan' ? (
                        <>
                          {field(
                            '计划开始时间',
                            'plannedStart',
                            'datetime-local',
                            500,
                            dateInput(planDraft.basis!.plannedStart),
                          )}
                          {field(
                            '预计生效时间',
                            'expectedAt',
                            'datetime-local',
                            500,
                            dateInput(planDraft.basis!.expectedAt),
                          )}
                          {field('计划变更原因', 'reason', 'textarea', 300)}
                        </>
                      ) : (
                        <>
                          {field('生效版本', 'releaseVersion', 'text', 100)}
                          {field('生效时间', 'releasedAt', 'datetime-local')}
                          {field('证据引用', 'evidence', 'textarea')}
                          {field('验证方式', 'verification', 'textarea')}
                        </>
                      )}
                      <div className="row">
                        <Button type="submit" disabled={busy}>
                          <Save className="icon" aria-hidden="true" />
                          保存修改
                        </Button>
                        <Button type="button" variant="ghost" disabled={busy} onClick={cancelEditor}>
                          取消
                        </Button>
                      </div>
                    </fieldset>
                  </form>
                </FormDialog>
              )}
              <ImprovementVerification
                key={current.id}
                item={current}
                onDirty={(flag) => reportDirty('verification', flag)}
                onSaved={(next) => setItems((old) => old.map((i) => (i.id === next.id ? next : i)))}
              />
              <details>
                <summary>操作记录</summary>
                {current.audit.map((a) => (
                  <p key={a.operationId}>
                    {a.actor} · {a.action} · {date(a.at)} {a.reason}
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
