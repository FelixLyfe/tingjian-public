import { ChevronDown, ChevronUp, Lightbulb, MessageSquareWarning, Clock3 } from 'lucide-react';
import type { Feedback } from '../shared/contracts';

const date = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
function kind(item: Feedback) {
  return item.kind === 'suggestion' ? (
    <span className="kind suggestion">
      <Lightbulb />
      建议
    </span>
  ) : (
    <span className="kind complaint">
      <MessageSquareWarning />
      投诉
    </span>
  );
}
function priority(item: Feedback) {
  return (
    <span className="priority" data-level={item.severity ?? 'unset'}>
      {item.severity ?? '未定级'}
    </span>
  );
}
function Excerpt({ text, query }: { text: string; query: string }) {
  const start = text.toLowerCase().indexOf(query.toLowerCase());
  if (!query || start < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, start + query.length)}</mark>
      {text.slice(start + query.length)}
    </>
  );
}
export function FeedbackRow({ item, query }: { item: Feedback; query: string }) {
  return (
    <>
      <span className="row row-heading">
        <strong>{item.category || '未分类'}</strong>
        {kind(item)}
        <time>{date.format(item.occurredAt)}</time>
      </span>
      <h3>
        <Excerpt text={item.content} query={query} />
      </h3>
      <footer>
        <span className="mono"># {item.recordId}</span>
        {priority(item)}
        {item.needsReview && <span className="tag orange">待复核</span>}
      </footer>
    </>
  );
}

export function ReadingHeader({
  item,
  index,
  total,
  onMove,
}: {
  item: Feedback;
  index: number;
  total: number;
  onMove: (step: number) => void;
}) {
  return (
    <div className="detail-meta">
      <div className="row detail-id">
        <h2>反馈 {item.recordId}</h2>
        <span className="status-tag" data-status={item.status}>
          {item.status}
        </span>
        {priority(item)}
      </div>
      <div className="move-buttons">
        <span>
          {index + 1} / {total}
        </span>
        <button
          className="icon-btn"
          title="上一条 (K)"
          aria-label="上一条反馈"
          disabled={index <= 0}
          onClick={() => onMove(-1)}
        >
          <ChevronUp />
        </button>
        <button
          className="icon-btn"
          title="下一条 (J)"
          aria-label="下一条反馈"
          disabled={index < 0 || index + 1 >= total}
          onClick={() => onMove(1)}
        >
          <ChevronDown />
        </button>
      </div>
    </div>
  );
}
export function QuoteHeader({ item }: { item: Feedback }) {
  return (
    <header className="quote-header">
      <h3>{item.category || '未分类'}</h3>
      {kind(item)}
      <time>
        <Clock3 />
        {date.format(item.occurredAt)}
      </time>
    </header>
  );
}
