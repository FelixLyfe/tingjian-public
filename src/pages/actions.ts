import { demoTrace } from './trace';
import type { z } from 'zod';
import { confirmAnalysis } from '../../shared/analysis';
import { demandInput, saveDemand } from '../../shared/governance';
import { attributionInput, createTheme, themeRecord } from '../../shared/themes';
import { createImprovement, improvementView } from '../../shared/improvements';
import { observationAction, reviewAction } from '../../shared/verification';
import {
  describeTheme,
  engineer,
  event,
  product,
  refreshRecord,
  suggestion,
  type RecordEntry,
  type State,
} from './state';

function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function checkVersion(target: { version: number }, input: { version: number }) {
  requireValue(target.version === input.version, '记录已更新，请重新核对。');
}

function save(entry: RecordEntry, data: z.infer<typeof demandInput>, reason: string) {
  const { row, governance: g } = entry;
  const old = g.demands.find((d) => d.id === data.id);
  requireValue(row.content.includes(data.evidence), '依据必须来自当前正文。');
  requireValue(
    !data.owner || (data.owner === product.id && data.category && data.severity),
    '请先确认分类和严重级别，再分配负责人。',
  );
  if ((!old && g.demands.length) || (old?.owner && old.owner !== data.owner))
    requireValue(reason, '补录或重新分配须填写原因。');
  if (old?.severity && old.severity <= 'P1')
    requireValue(data.severity && data.severity <= old.severity, '本阶段不支持 P0/P1 降级。');
  if (old) Object.assign(old, data, { firstAssignedAt: old.firstAssignedAt ?? (data.owner ? Date.now() : null) });
  else
    g.demands.push({
      ...data,
      themeId: null,
      status: '待处理',
      needsReview: false,
      firstAssignedAt: data.owner ? Date.now() : null,
    });
}

function reviewFeedback(entry: RecordEntry, manual: boolean, body: unknown) {
  const { row, governance: g, analysisId } = entry;
  const input = manual ? saveDemand.parse(body) : confirmAnalysis.parse(body);
  if (g.audit.some((e) => e.operationId === input.operationId)) return g;
  checkVersion(g, input);
  requireValue(input.revision === row.revision, '反馈已更新。');
  let action: string;
  let targetId: string | null = null;
  if ('demand' in input) {
    targetId = input.demand.id;
    action = g.demands.some((d) => d.id === targetId) ? '编辑诉求' : '识别诉求';
    save(entry, input.demand, input.reason);
  } else {
    requireValue(analysisId === input.analysisId, '请重新核对当前建议。');
    const { decision, suggestion: key } = input;
    if (g.decisions.some((d) => d.suggestion === key && d.analysisId === analysisId)) return g;
    const result = suggestion(entry).result;
    if (decision !== 'ignore') {
      if (key === 'summary') g.summary = input.text ?? result.summary;
      else {
        const proposal = result.demands[key];
        const old = g.demands.find((d) => d.id === input.targetId);
        requireValue(proposal && (!input.targetId || old), '建议或目标诉求不可用。');
        targetId = old?.id ?? crypto.randomUUID();
        save(
          entry,
          demandInput.parse({
            id: targetId,
            text: input.text ?? proposal.text,
            evidence: proposal.evidence,
            category: input.category ?? null,
            severity: input.severity ?? null,
            owner: input.owner ?? null,
            notes: old?.notes ?? '',
          }),
          input.reason,
        );
      }
    }
    g.decisions.push({ analysisId, suggestion: key, decision, targetId, actor: product.name, at: Date.now() });
    action =
      { adopt: '采纳', edit: '修改后确认', ignore: '忽略' }[decision] +
      (key === 'summary' ? ' AI 摘要' : ' AI 建议 ' + (key + 1));
  }
  g.audit.push(event(input.operationId, targetId ?? row.id, ++g.version, action, input.reason));
  refreshRecord(entry);
  return g;
}

function attribute(db: State, entry: RecordEntry, input: z.infer<typeof attributionInput>) {
  const { row, governance: g } = entry;
  if (g.audit.some((e) => e.operationId === input.operationId)) return g;
  checkVersion(g, input);
  const demand = g.demands.find((d) => d.id === input.demandId);
  const theme = db.themes.find((t) => t.id === input.themeId);
  requireValue(input.revision === row.revision && demand && demand.status !== '待处理', '请先完成诉求分诊与分配。');
  requireValue(
    theme && theme.version === input.themeVersion && ['已确认', '处理中'].includes(theme.status),
    '该主题暂时无法接受归因。',
  );
  if (demand.themeId === theme.id) return g;
  requireValue(!demand.themeId || input.reason, '变更主归因需要填写原因。');
  demand.themeId = theme.id;
  if (!theme.provenance.includes(row.id)) theme.provenance.push(row.id);
  g.audit.push(event(input.operationId, demand.id, ++g.version, '关联主题 · ' + theme.title, input.reason));
  refreshRecord(entry);
  return g;
}

function newTheme(db: State, body: unknown) {
  const input = createTheme.parse(body);
  const entry = db.records.find((r) => r.row.id === input.feedbackId);
  requireValue(
    entry && entry.row.revision === input.revision && input.owner === product.id,
    '请选择当前反馈和主题负责人。',
  );
  const existing = db.themes.find((t) => t.operationId === input.operationId);
  if (existing) return describeTheme(db, existing);
  const id = crypto.randomUUID();
  const theme = themeRecord.parse({
    ...input,
    id,
    status: '已确认',
    version: 1,
    evidenceInsufficient: false,
    provenance: [entry.row.id],
    audit: [event(input.operationId, id, 1, '确认主题')],
  });
  db.themes.unshift(theme);
  if (input.attribution)
    attribute(db, entry, {
      ...input.attribution,
      revision: input.revision,
      operationId: input.operationId,
      themeId: id,
      themeVersion: 1,
    });
  return describeTheme(db, theme);
}

function newImprovement(db: State, body: unknown) {
  const input = createImprovement.parse(body);
  const existing = db.improvements.find((a) => a.audit[0]?.operationId === input.operationId);
  if (existing) return existing;
  requireValue(input.owner === engineer.id && input.expectedAt >= input.plannedStart, '请核对执行人与计划时间。');
  const themeIds = input.themes.map((ref) => {
    const t = db.themes.find((t) => t.id === ref.id);
    requireValue(t && ref.version === t.version && ['已确认', '处理中'].includes(t.status), '请重新核对所选主题。');
    return t.id;
  });
  const id = crypto.randomUUID();
  const task = improvementView.parse({
    ...input,
    id,
    themeIds,
    version: 1,
    status: '计划中',
    releaseVersion: '',
    releasedAt: null,
    evidence: '',
    evidenceInsufficient: false,
    audit: [event(input.operationId, id, 1, '创建改进计划')],
  });
  db.improvements.unshift(task);
  return task;
}

function verifyImprovement(db: State, id: string, body: unknown) {
  const task = db.improvements.find((a) => a.id === id);
  const input = reviewAction.parse(body);
  requireValue(task && 'round' in input, '产品负责人仅可验收交付。');
  if (task.audit.some((a) => a.operationId === input.operationId)) return task;
  checkVersion(task, input);
  const r = task.review;
  requireValue(
    task.status === '待验证' && r && r.verifier === product.id && input.round === r.round && !r.result,
    '当前轮次无法验收。',
  );
  const at = Date.now();
  if (input.action !== 'decide') {
    requireValue(!r.acceptedAt, '本轮已接受安排。');
    r.acceptedAt = at;
    r.acceptedBy = product.id;
  }
  let action = '接受验证安排';
  if (input.action !== 'accept') {
    requireValue(r.acceptedBy === product.id && at >= r.windowStart, '请先接受安排并等待验证窗口开始。');
    r.result = { actor: product.id, at, pass: input.pass, note: input.note, evidence: input.evidence };
    task.status = input.pass ? '已完成' : '执行中';
    action = input.pass ? '验收通过' : '退回执行';
  }
  task.audit.push(event(input.operationId, id, ++task.version, action));
  return task;
}

function observeTheme(db: State, id: string, body: unknown) {
  const theme = db.themes.find((t) => t.id === id);
  const input = observationAction.parse(body);
  requireValue(theme, '主题不存在。');
  if (theme.audit.some((a) => a.operationId === input.operationId)) return describeTheme(db, theme);
  checkVersion(theme, input);
  const at = Date.now();
  let action = '安排主题验证';
  if (input.action === 'start') {
    requireValue(theme.status === '处理中' && input.verifier === product.id, '请核对主题状态和验证人。');
    for (const ref of input.improvements) {
      const item = db.improvements.find((a) => a.id === ref.id);
      requireValue(
        item &&
          item.version === ref.version &&
          item.themeIds.includes(id) &&
          item.status === '已完成' &&
          item.releasedAt !== null &&
          item.releasedAt <= input.windowStart,
        '需在所选改进生效后开始观察。',
      );
    }
    requireValue(input.windowEnd > input.windowStart, '结束时间必须晚于开始时间。');
    if (theme.observation) theme.observations.push(theme.observation);
    const basis = db.records
      .filter((r) => theme.provenance.includes(r.row.id))
      .map(({ row, governance }) => ({ id: row.id, revision: row.revision, governanceVersion: governance.version }));
    theme.observation = {
      ...input,
      round: ++theme.observationRound,
      hypothesis: theme.hypothesis,
      basis,
      startedAt: at,
      startedBy: product.id,
      submission: null,
      result: null,
      valid: true,
    };
    theme.status = '待验证';
  } else {
    const obs = theme.observation;
    requireValue(
      input.action === 'conclude' &&
        theme.status === '待验证' &&
        obs &&
        obs.verifier === product.id &&
        obs.round === input.round &&
        !obs.result,
      '当前轮次无法登记结论。',
    );
    requireValue(at >= obs.windowEnd, '请等待观察窗口结束。');
    obs.submission = { actor: product.id, at, note: input.note, evidence: input.evidence };
    obs.result = { ...obs.submission, pass: input.pass };
    theme.status = input.pass ? '已解决' : '处理中';
    action = input.pass ? '主题验证通过' : '主题验证未通过';
  }
  theme.audit.push(event(input.operationId, id, ++theme.version, action));
  return describeTheme(db, theme);
}

// Only operations available to the product owner are implemented by the static demo.
export function write(db: State, path: string, body: unknown) {
  if (path === '/themes') return newTheme(db, body);
  if (path === '/improvements') return newImprovement(db, body);
  const [, resource, id, ...rest] = path.split('/');
  const endpoint = rest.join('/');
  if (resource === 'themes' && endpoint === 'verification') return observeTheme(db, id, body);
  if (resource === 'improvements' && endpoint === 'verification') return verifyImprovement(db, id, body);
  const entry = db.records.find((r) => r.row.id === id);
  if (resource === 'feedback' && entry) {
    if (endpoint === 'trace') return demoTrace(entry, body);
    if (endpoint === 'attribution') return attribute(db, entry, attributionInput.parse(body));
    if (endpoint === 'governance' || endpoint === 'analysis/confirm')
      return reviewFeedback(entry, endpoint === 'governance', body);
  }
  throw new Error('该操作不在产品演示范围内。');
}
