import { useState } from 'react';
import { Check, Search, SlidersHorizontal, ArrowUpRight } from 'lucide-react';

const phases = {
  主题: ['已确认', '处理中', '待验证', '已解决'],
  改进项: ['计划中', '执行中', '待验证', '已完成'],
};
type Kind = keyof typeof phases;

export function ProgressTrack({ kind, status }: { kind: Kind; status: string }) {
  const steps = phases[kind];
  const index = steps.indexOf(status);
  return (
    <ol className="progress-track" aria-label={kind + '进度'}>
      {steps.map((phase, i) => (
        <li key={phase} aria-current={index === i ? 'step' : undefined} data-passed={i < index}>
          <span>{i < index ? <Check /> : i + 1}</span>
          {phase}
        </li>
      ))}
    </ol>
  );
}

// Keep active drafts mounted even if the current record falls outside the filter.
export function useWorkflowIndex<T extends { id: string; title: string; status: string }>(
  kind: Kind,
  items: T[],
  selected: string,
) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const keyword = query.trim().toLocaleLowerCase();
  const byTitle = items.filter((item) => item.title.toLocaleLowerCase().includes(keyword));
  const results = byTitle.filter((item) => !status || item.status === status);
  const counts = phases[kind].map((phase) => ({
    phase,
    count: byTitle.filter((item) => item.status === phase).length,
  }));
  function reset() {
    setQuery('');
    setStatus('');
  }
  return {
    results,
    reset,
    tools: (
      <>
        <div className="index-tools">
          <label className="object-search">
            <Search />
            <input
              type="search"
              aria-label={'搜索' + kind}
              placeholder={'搜索' + kind}
              maxLength={200}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <label className="phase-filter">
            <SlidersHorizontal />
            <select aria-label={kind + '状态筛选'} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">全部状态 · {byTitle.length}</option>
              {counts.map(({ phase, count }) => (
                <option key={phase} value={phase}>
                  {phase} · {count}
                </option>
              ))}
            </select>
          </label>
        </div>
        {items.length > 0 && !results.length && (
          <p className="small-empty">
            没有匹配的{kind}，<button onClick={reset}>清空筛选</button>
          </p>
        )}
        {results.length > 0 &&
          selected &&
          items.some((t) => t.id === selected) &&
          !results.some((t) => t.id === selected) && (
            <p className="small-empty">
              当前详情不在筛选结果中，<button onClick={reset}>清空筛选</button>
            </p>
          )}
      </>
    ),
    overview: (
      <section className="overview">
        <div className="row">
          <h2>{kind}进度</h2>
          <span className="tag">
            {keyword ? '搜索结果 ' : ''}
            {byTitle.length} 项
          </span>
        </div>
        <p className="muted">{kind === '主题' ? '选择主题，查看假设与关联诉求。' : '选择改进项，查看计划与进度。'}</p>
        <div className="distribution">
          {counts.map(({ phase, count }) => (
            <button
              key={phase}
              aria-label={'筛选' + phase + '的' + kind}
              aria-pressed={phase === status}
              disabled={!count && phase !== status}
              onClick={() => setStatus(status === phase ? '' : phase)}
            >
              <span>{phase}</span>
              <span className="track">
                <i style={{ width: (count / Math.max(1, byTitle.length)) * 100 + '%' }} />
              </span>
              <strong>{count}</strong>
              <ArrowUpRight />
            </button>
          ))}
        </div>
      </section>
    ),
  };
}
