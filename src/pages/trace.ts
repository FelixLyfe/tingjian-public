import { sampleRepository, sampleRevision, traceAction, traceView } from '../../shared/trace';
import { sampleFiles } from '../../shared/trace-sample';
import { advanceTrace } from '../../shared/trace-workflow';
import { actor, type RecordEntry } from './state';

export function demoTrace(entry: RecordEntry, body?: unknown) {
  const view = traceView.parse({
    role: actor.role,
    feedback: entry.row,
    repositories: [sampleRepository],
    report: entry.trace ?? null,
    stale: false,
  });
  if (body === undefined) return view;
  const input = traceAction.parse(body);
  if (input.action === 'review') throw new Error('产品演示不提供研发身份。');
  entry.trace = advanceTrace(view, input, actor, { revision: sampleRevision, files: sampleFiles, truncated: false });
  return { ...view, report: entry.trace };
}
