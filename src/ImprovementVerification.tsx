import { Check, ClipboardCheck, Pencil, RefreshCw } from 'lucide-react';
import { FormDialog } from './components/ui/form-dialog';
import { themeList } from '../shared/themes';
import { useEffect, useRef, useState } from 'react';
import { verificationConfig } from '../shared/verification';
import { improvementView, type Improvement } from '../shared/improvements';
import { z } from 'zod';
import { api } from './api';
import { Button } from './components/ui/button';
import { cn } from './lib/utils';
import { improvementNeedsAction } from './needs-action';
import { useActionCueNow } from './use-action-cue-now';
export function ImprovementVerification({
  item,
  onSaved,
  onDirty,
}: {
  item: Improvement;
  onSaved: (item: Improvement) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const dirty = useRef(false);
  const reportDirty = (value: boolean) => {
    dirty.current = value;
    onDirty(value);
  };
  function cancel() {
    if (busy || (dirty.current && !window.confirm('放弃未保存验证内容？'))) return;
    setEditing(false);
    setDeciding(false);
    reportDirty(false);
    setError('');
  }
  const controller = useRef(new AbortController());
  const refs = useRef<{ id: string; version: number }[]>([]);
  const round = useRef<number | undefined>(undefined);
  const [themes, setThemes] = useState<z.infer<typeof themeList>>([]);
  const [rechecking, setRechecking] = useState<'plan' | 'verification' | null>(null);
  const [config, setConfig] = useState<z.infer<typeof verificationConfig>>();
  const [editing, setEditing] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const version = useRef(item.version);
  const operation = useRef(crypto.randomUUID());
  const [readLoading, setReadLoading] = useState(true);
  const [readError, setReadError] = useState('');
  const [readAttempt, setReadAttempt] = useState(0);
  const quietRefresh = useRef(false);
  const seenAttempt = useRef(readAttempt);
  const windowFollow = useRef({ auto: '', touched: false });
  const acceptDecide = useRef(false);
  const now = useActionCueNow(
    item.review && !item.review.acceptedAt && !item.review.result ? [item.review.windowStart] : [],
  );
  useEffect(() => {
    const lifetime = new AbortController();
    controller.current = lifetime;
    return () => {
      controller.current.abort();
      reportDirty(false);
    };
  }, []);
  useEffect(() => {
    const reader = new AbortController();
    const signal = reader.signal;
    const retry = seenAttempt.current !== readAttempt;
    seenAttempt.current = readAttempt;
    const quiet = quietRefresh.current && !retry;
    if (!quiet) {
      setReadLoading(true);
      setReadError('');
    }
    void Promise.all([
      api('/verification/config', verificationConfig, { signal }),
      api('/themes', themeList, { signal }),
    ])
      .then(([c, t]) => {
        if (!signal.aborted) {
          setConfig(c);
          setThemes(t);
          setReadError('');
          quietRefresh.current = true;
        }
      })
      .catch((reason) => {
        if (!signal.aborted) setReadError(reason instanceof Error ? reason.message : '读取失败');
      })
      .finally(() => {
        if (!signal.aborted) setReadLoading(false);
      });
    return () => reader.abort();
  }, [item.version, readAttempt]);
  useEffect(() => {
    if (item.evidenceInsufficient) {
      // Revocation ends this request lifetime even when the shared item remains mounted.
      controller.current.abort();
      controller.current = new AbortController();
      setBusy(false);
      setEditing(false);
      setDeciding(false);
      reportDirty(false);
      setError('');
    }
  }, [item.evidenceInsufficient, item.version]);
  async function save(payload: object) {
    if (readLoading || readError) return;
    const signal = controller.current.signal;
    setBusy(true);
    setError('');
    try {
      const next = await api(`/improvements/${item.id}/verification`, improvementView, {
        signal,
        method: 'POST',
        body: JSON.stringify({ operationId: operation.current, version: version.current, ...payload }),
      });
      if (signal.aborted) return;
      onSaved(next);
      setEditing(false);
      setDeciding(false);
      reportDirty(false);
      operation.current = crypto.randomUUID();
    } catch (e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  function field(label: string, name: string, type = 'text', defaultValue = '') {
    return (
      <label>
        {label}
        <input aria-label={label} name={name} type={type} defaultValue={defaultValue} required maxLength={500} />
      </label>
    );
  }
  function beginEdit(kind: 'submit' | 'plan' | 'verification') {
    version.current = item.version;
    operation.current = crypto.randomUUID();
    windowFollow.current = { auto: '', touched: false };
    setRechecking(kind === 'submit' ? null : kind);
    setError('');
    reportDirty(false);
    setEditing(true);
  }
  function beginDecide(combined: boolean) {
    version.current = item.version;
    operation.current = crypto.randomUUID();
    round.current = item.review?.round;
    acceptDecide.current = combined;
    setError('');
    reportDirty(false);
    setDeciding(true);
  }
  const readUnavailable = readLoading || !!readError;
  const readStatus = readLoading ? (
    <p role="status">正在读取改进验证配置…</p>
  ) : readError ? (
    <div>
      <p role="alert">改进验证配置读取失败：{readError}。请重试。</p>
      <Button type="button" variant="outline" onClick={() => setReadAttempt((value) => value + 1)}>
        <RefreshCw className="icon" aria-hidden="true" />
        重新读取验证配置
      </Button>
    </div>
  ) : null;
  if (!config)
    return (
      <section className="verification-panel">
        <h3>改进验证</h3>
        {readStatus}
      </section>
    );
  if (!config.actor.configured)
    return (
      <section className="verification-panel">
        <h3>改进验证</h3>
        {readStatus}
        {!readUnavailable && <p className="muted">改进验证需配置改进验证人；历史记录不自动补签。</p>}
      </section>
    );
  const review = item.review;
  const self = config.actor.id;
  const eligible = config.verifiers.filter(
    (v) =>
      v.id !== self &&
      v.id !== item.executorId &&
      !item.priorExecutors?.includes(v.id) &&
      !item.reviews.some((r) => r.submittedBy === v.id),
  );
  const ownsAction = config.actor.capabilities.includes('execute') && self === item.owner;
  const beforeRelease = ['计划中', '执行中'].includes(item.status);
  const canSubmit = ownsAction && !item.executionPending && eligible.length > 0;
  const canRecheck = ownsAction && !item.executionPending && (beforeRelease || eligible.length > 0);
  const defaultVerifier = eligible.length === 1 ? eligible[0].id : '';
  const cue = improvementNeedsAction(item, config.actor, config.verifiers, now);
  const canVerify =
    !item.evidenceInsufficient &&
    review &&
    review.verifier === self &&
    config.actor.capabilities.includes('verify-improvement') &&
    self !== item.executorId &&
    self !== review.submittedBy &&
    !item.priorExecutors?.includes(self) &&
    !item.reviews.some((r) => r.submittedBy === self) &&
    !review.result &&
    item.status === '待验证';
  const windowStarted = !!review && now >= review.windowStart;
  return (
    <section className="verification-panel">
      <h3>改进验证</h3>
      {!editing && !deciding && readStatus}
      <p className="muted">当前：{config.actor.name}</p>
      {!review && !item.evidenceInsufficient && item.status === '计划中' && (
        <p>等待改进负责人确认计划。执行后可提交交付证据，邀请另一位成员验证。</p>
      )}
      {!review && !item.evidenceInsufficient && item.status === '执行中' && (
        <p>交付后，请改进负责人提交生效版本、证据和验证时间。</p>
      )}
      {error && !editing && !deciding && <p role="alert">{error}</p>}
      {!eligible.length && self === item.owner && <p className="notice warn">请先配置改进验证人，再提交安排。</p>}
      {review && (
        <div className="demand-card">
          <strong>验证轮次 {review.round}</strong>
          <p>
            执行：{item.executorId} · 证据提交：{review.submittedBy}
          </p>
          <p>改进验证人：{config.verifiers.find((v) => v.id === review.verifier)?.name ?? review.verifier}</p>
          <p>
            窗口：{new Date(review.windowStart).toLocaleString('zh-CN')} →{' '}
            {new Date(review.windowEnd).toLocaleString('zh-CN')}
          </p>
          <p>{review.acceptedAt ? '验证安排已接受' : '等待验证人接受安排'}</p>
          {review.result && (
            <p>
              改进验证：{review.result.pass ? '通过' : '未通过'} · {review.result.note} · {review.result.evidence}
            </p>
          )}
        </div>
      )}
      {item.evidenceInsufficient && canRecheck && (
        <span className={cn(cue.recheck && 'needs-action')}>
          <Button
            disabled={readUnavailable}
            onClick={() => {
              refs.current = themes
                .filter((t) => item.themeIds.includes(t.id))
                .map((t) => ({ id: t.id, version: t.version }));
              beginEdit(beforeRelease ? 'plan' : 'verification');
            }}
          >
            <RefreshCw className="icon" aria-hidden="true" />
            重新核对改进项
          </Button>
        </span>
      )}
      {!item.evidenceInsufficient && canSubmit && ['执行中', '待验证'].includes(item.status) && (
        <span className={cn(cue.arrangeVerification && 'needs-action')}>
          <Button disabled={readUnavailable} onClick={() => beginEdit('submit')}>
            <ClipboardCheck className="icon" aria-hidden="true" />
            安排改进验证
          </Button>
        </span>
      )}
      {canVerify && !review.acceptedAt && (
        <span className={cn(cue.acceptArrangement && 'needs-action')}>
          <Button
            disabled={busy || readUnavailable}
            onClick={() => {
              version.current = item.version;
              void save({ action: 'accept', round: review.round });
            }}
          >
            <Check className="icon" aria-hidden="true" />
            接受验证安排
          </Button>
        </span>
      )}
      {canVerify && !review.acceptedAt && windowStarted && (
        <span className={cn(cue.conclude && 'needs-action')}>
          <Button disabled={readUnavailable} onClick={() => beginDecide(true)}>
            <Pencil className="icon" aria-hidden="true" />
            接受安排并登记结论
          </Button>
        </span>
      )}
      {canVerify && !!review.acceptedAt && (
        <span className={cn(cue.conclude && 'needs-action')}>
          <Button disabled={readUnavailable} onClick={() => beginDecide(false)}>
            <Pencil className="icon" aria-hidden="true" />
            登记改进验证结论
          </Button>
        </span>
      )}
      {deciding && (
        <FormDialog
          title={acceptDecide.current ? '接受安排并登记结论' : '登记改进验证结论'}
          busy={busy}
          onClose={cancel}
        >
          {readStatus}
          {error && <p role="alert">{error}</p>}
          {acceptDecide.current && <p className="muted">提交即接受本轮验证安排并登记结论。</p>}
          <form
            className="governance-form"
            onChange={() => {
              operation.current = crypto.randomUUID();
              reportDirty(true);
            }}
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void save({
                action: acceptDecide.current ? 'accept-decide' : 'decide',
                round: round.current,
                pass: f.get('pass') === 'true',
                note: f.get('note'),
                evidence: f.get('evidence'),
              });
            }}
          >
            <label>
              改进验证结论
              <select aria-label="改进验证结论" name="pass" required>
                <option value="">请选择</option>
                <option value="true">通过</option>
                <option value="false">未通过，返回执行中</option>
              </select>
            </label>
            {field('实际核对结果', 'note')}
            {field('核对依据引用', 'evidence')}
            <div className="row">
              <Button type="submit" disabled={busy || readUnavailable}>
                <Check className="icon" aria-hidden="true" />
                {acceptDecide.current ? '接受安排并登记结论' : '登记改进验证结论'}
              </Button>
              <Button type="button" variant="ghost" disabled={busy} onClick={cancel}>
                取消
              </Button>
            </div>
          </form>
        </FormDialog>
      )}
      {item.reviews.length > 0 && (
        <details>
          <summary>历史验证轮次</summary>
          {item.reviews.map((r) => (
            <p key={r.round}>
              第 {r.round} 轮 · {r.result ? (r.result.pass ? '通过' : '未通过') : '未形成结论'} · {r.result?.note}
              {r.submission && (
                <span>
                  {' '}
                  · 生效 {r.submission.releaseVersion}（{new Date(r.submission.releasedAt).toLocaleString('zh-CN')}） ·
                  行动版本 {r.submission.improvementVersion} · {r.submission.evidence} · {r.submission.verification}
                </span>
              )}
            </p>
          ))}
        </details>
      )}
      {editing && (
        <FormDialog title={rechecking ? '重新核对改进项' : '安排改进验证'} busy={busy} onClose={cancel}>
          {readStatus}
          {error && <p role="alert">{error}</p>}
          <form
            className="governance-form"
            onChange={(e) => {
              operation.current = crypto.randomUUID();
              reportDirty(true);
              const target = e.target;
              if (!(target instanceof HTMLInputElement) || rechecking === 'plan') return;
              const form = e.currentTarget;
              const start = form.elements.namedItem('windowStart');
              if (!(start instanceof HTMLInputElement)) return;
              if (target.name === 'releasedAt') {
                if (!windowFollow.current.touched || start.value === windowFollow.current.auto) {
                  start.value = target.value;
                  windowFollow.current.auto = target.value;
                }
              } else if (target.name === 'windowStart' && target.value !== windowFollow.current.auto)
                windowFollow.current.touched = true;
            }}
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const context = rechecking
                ? {
                    title: f.get('title'),
                    description: f.get('description'),
                    reason: f.get('reason'),
                    themes: refs.current,
                  }
                : {};
              void save(
                rechecking === 'plan'
                  ? { action: 'recheck-plan', ...context, verification: f.get('verification') }
                  : {
                      action: rechecking ? 'recheck' : 'submit',
                      ...context,
                      releaseVersion: f.get('releaseVersion'),
                      releasedAt: new Date(String(f.get('releasedAt'))).getTime(),
                      evidence: f.get('evidence'),
                      verification: f.get('verification'),
                      verifier: f.get('verifier'),
                      windowStart: new Date(String(f.get('windowStart'))).getTime(),
                      windowEnd: new Date(String(f.get('windowEnd'))).getTime(),
                    },
              );
            }}
          >
            {rechecking && (
              <>
                <p>
                  {rechecking === 'plan'
                    ? `先复核关联主题，再核对行动说明与验证方式；保存后仍为${item.status}。`
                    : '先复核关联主题，再用当前依据提交改进验证。'}
                </p>
                {field('改进项标题', 'title', 'text', item.title)}
                {field('行动说明', 'description', 'text', item.description)}
                {field('行动重核原因', 'reason')}
              </>
            )}
            {field(rechecking === 'plan' ? '计划验证方式' : '本轮验证方式', 'verification', 'text', item.verification)}
            {rechecking !== 'plan' && (
              <>
                {field('本轮生效版本', 'releaseVersion')}
                {field('本轮生效时间', 'releasedAt', 'datetime-local')}
                {field('本轮执行证据引用', 'evidence')}
                <label>
                  改进验证人
                  <select name="verifier" aria-label="改进验证人" defaultValue={defaultVerifier} required>
                    <option value="">请选择</option>
                    {eligible.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="muted">不能是执行人或证据提交人</p>
                {field('验证窗口开始', 'windowStart', 'datetime-local')}
                {field('验证窗口结束', 'windowEnd', 'datetime-local')}
              </>
            )}
            <div className="row">
              <Button type="submit" disabled={busy || readUnavailable}>
                {rechecking === 'plan' ? '保存行动重核' : '提交验证安排'}
              </Button>
              <Button type="button" variant="ghost" disabled={busy} onClick={cancel}>
                取消
              </Button>
            </div>
          </form>
        </FormDialog>
      )}
    </section>
  );
}
