import { ChevronDown, CircleAlert, CircleCheck, LoaderCircle, RefreshCw } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { SyncResult } from '../shared/contracts';
import { Button } from './components/ui/button';

const date = (value: number) =>
  new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' }).format(value);
export const syncHasWarning = (result: SyncResult) =>
  result.outcome !== 'complete' || result.rejected > 0 || result.conflicts > 0;

export function SyncStatus({
  result,
  error,
  notice,
  syncing,
  disabled,
  onSync,
}: {
  result?: SyncResult | null;
  error: string;
  notice: string;
  syncing: boolean;
  disabled: boolean;
  onSync: () => void;
}) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (disclosure.current && !disclosure.current.contains(event.target as Node)) disclosure.current.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && disclosure.current?.open) {
        disclosure.current.open = false;
        disclosure.current.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  const warning = !!error || (!!result && syncHasWarning(result));
  const label = error
    ? '同步失败'
    : result?.outcome === 'partial'
      ? '部分同步失败'
      : result?.outcome === 'stopped'
        ? '读取已停止'
        : warning
          ? '同步有异常'
          : '同步完成';
  return (
    <div className="sync-controls">
      {(result || error) && (
        <details className={`sync-status ${warning ? 'sync-status-warning' : ''}`} ref={disclosure}>
          <summary className="icon-disclosure" aria-label={`最近同步结果：${label}`}>
            <span className="icon-label" role="status">
              {warning ? (
                <CircleAlert className="icon" aria-hidden="true" />
              ) : (
                <CircleCheck className="icon" aria-hidden="true" />
              )}
              {label}
            </span>
            {!error && result && (
              <time dateTime={new Date(result.finishedAt).toISOString()}>
                {new Intl.DateTimeFormat('zh-CN', {
                  timeZone: 'Asia/Shanghai',
                  hour: '2-digit',
                  minute: '2-digit',
                }).format(result.finishedAt)}
              </time>
            )}
            <ChevronDown className="icon" aria-hidden="true" />
          </summary>
          <div className="sync-status-panel">
            <h2>最近同步结果</h2>
            {error && <p role="alert">{error}</p>}
            {result && (
              <>
                <p className="muted">
                  {error ? '上次同步结果' : '同步时间'} · {date(result.finishedAt)}
                </p>
                <dl className="sync-counts">
                  {[
                    ['新增', result.added],
                    ['更新', result.updated],
                    ['跳过', result.skipped],
                    ['删除', result.deleted],
                    ['拒绝', result.rejected],
                    ['冲突', result.conflicts],
                  ].map(([label, count]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{count}</dd>
                    </div>
                  ))}
                </dl>
                {result.rejected > 0 && (
                  <p>
                    拒绝原因：字段无效 {result.invalid} 条，隐私检查 {result.sensitive} 条。
                  </p>
                )}
                {result.conflicts > 0 && <p>存在来源记录冲突，请核对来源内容。</p>}
                {result.outcome === 'partial' && <p>来源读取或分页检查失败，可重试同步。</p>}
                {result.outcome === 'stopped' && <p>读取已停止，本次同步未完成。</p>}
              </>
            )}
            {(error || result?.outcome === 'partial') && (
              <Button size="sm" variant="outline" disabled={disabled} onClick={onSync}>
                <RefreshCw className="icon" aria-hidden="true" />
                重试同步
              </Button>
            )}
          </div>
        </details>
      )}
      <Button disabled={disabled} onClick={onSync}>
        {syncing ? (
          <LoaderCircle className="icon icon-spin" aria-hidden="true" />
        ) : (
          <RefreshCw className="icon" aria-hidden="true" />
        )}
        {syncing ? '同步中…' : '同步反馈'}
      </Button>
      <div className={`sync-toast${notice ? ' is-visible' : ''}`} role="status">
        {notice}
      </div>
    </div>
  );
}
