import { sampleRepository, sampleRevision, traceAction, traceView } from '../../shared/trace';
import { sampleSnapshot, sampleInvestigation } from '../../shared/trace-sample';
import { advanceTrace } from '../../shared/trace-workflow';
import { actor, type RecordEntry } from './state';

export function demoTrace(entry: RecordEntry, body?: unknown) {
  const view = traceView.parse({
    role: actor.role,
    feedback: entry.row,
    repositories: [sampleRepository],
    report: entry.trace ?? null,
    stale: !!entry.trace && entry.trace.commit !== sampleRevision,
  });
  if (body === undefined) return view;
  const input = traceAction.parse(body);
  if (input.action === 'review') throw new Error('产品演示不提供研发身份。');
  const analysis = input.action === 'analyze' ? sampleInvestigation(view.feedback, input.focus) : undefined;
  entry.trace = advanceTrace(view, input, actor, sampleSnapshot, analysis);
  return { ...view, report: entry.trace, stale: false };
}
