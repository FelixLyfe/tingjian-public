import { traceReport } from '../../shared/trace';
import { z } from 'zod';
import samples from '../../shared/demo.json';
import { feedbackView, type Feedback } from '../../shared/contracts';
import { governanceView, type Governance } from '../../shared/governance';
import { roleCapabilities } from '../../shared/identity';
import { improvementView } from '../../shared/improvements';
import { themeRecord, type Theme } from '../../shared/themes';

export const product = { id: 'product', name: '产品负责人' };
export const engineer = { id: 'technical', name: '技术负责人' };
export const actor = { ...product, role: 'product' as const, capabilities: roleCapabilities.product, configured: true };
export const space = { id: 'sample', name: '文档协作', enabled: true };
export const workspace = z.object({
  started: z.number(),
  records: z.array(z.object({ row: feedbackView, governance: governanceView, trace: traceReport.optional(), analysisId: z.string().uuid() })),
  themes: z.array(themeRecord),
  improvements: z.array(improvementView),
});
export type State = z.infer<typeof workspace>;
export type RecordEntry = State['records'][number];
const hour = 3600000;

export function event(
  operationId: string,
  target: string,
  version: number,
  action: string,
  reason = '',
  revision = 1,
  at = Date.now(),
  who = product.name,
) {
  return { operationId, target, version, action, reason, revision, at, actor: who };
}

export function refreshRecord({ row, governance: g }: RecordEntry) {
  for (const d of g.demands) {
    d.status = !d.category || !d.severity || !d.owner || d.needsReview ? '待处理' : d.themeId ? '已归因' : '待归因';
  }
  const pending = !g.demands.length || g.demands.some((d) => d.status === '待处理');
  row.status = g.status = pending ? '待处理' : g.demands.some((d) => d.status === '待归因') ? '待归因' : '已归因';
  row.severity = g.severity = g.demands.flatMap((d) => (d.severity ? [d.severity] : [])).sort()[0] ?? null;
}

export function seed(now = Date.now()): State {
  const records = samples.map(({ summary, demands, ...sample }, i) => {
    const at = now - (i * 47 + 5) * 60000;
    const row = feedbackView.parse({
      ...sample,
      id: crypto.randomUUID(),
      space: space.id,
      source: 'demo',
      mode: 'synthetic',
      status: '待处理',
      revision: 1,
      needsReview: false,
      sourceStatus: null,
      occurredAt: at,
      updatedAt: at,
    });
    const governance: Governance = {
      version: 0,
      revision: 1,
      summary: '',
      status: '待处理',
      severity: null,
      audit: [],
      demands: [],
      decisions: [],
    };
    return { row, governance, analysisId: crypto.randomUUID() };
  });
  const db: State = { started: now, records, themes: [], improvements: [] };
  for (const entry of records) {
    const { row, governance: g } = entry;
    const scenario = cases.find((c) => c.id === row.recordId);
    if (!scenario) continue;
    const id = crypto.randomUUID();
    const themeId = scenario.theme ? crypto.randomUUID() : null;
    const at = now - 4 * hour;
    g.demands.push({
      id,
      text: row.content,
      evidence: row.content,
      category: '功能与体验',
      severity: scenario.severity,
      owner: product.id,
      notes: '',
      firstAssignedAt: at,
      needsReview: false,
      themeId,
      status: '待归因',
    });
    g.audit.push(event(crypto.randomUUID(), id, ++g.version, '识别诉求', '', 1, at));
    refreshRecord(entry);
    if (!themeId || !scenario.theme) continue;
    g.audit.push(event(crypto.randomUUID(), id, ++g.version, '关联主题', '', 1, at + 1));
    const operationId = crypto.randomUUID();
    const { title, hypothesis, action, verification, status } = scenario.theme;
    db.themes.push(
      themeRecord.parse({
        id: themeId,
        title,
        hypothesis,
        operationId,
        provenance: [row.id],
        version: 1,
        status: status === '计划中' ? '已确认' : '处理中',
        owner: product.id,
        evidenceInsufficient: false,
        audit: [event(operationId, themeId, 1, '确认主题', '', 1, at)],
      }),
    );
    const taskId = crypto.randomUUID();
    const audit = [event(crypto.randomUUID(), taskId, 1, '创建改进计划', '', 1, at + 10)];
    if (status !== '计划中')
      audit.push(event(crypto.randomUUID(), taskId, 2, '确认责任与计划', '', 1, at + 20, engineer.name));
    const delivery = {
      releaseVersion: 'v1.2.0',
      releasedAt: now - hour,
      evidence: '弱网场景回放 · 示例记录 09',
      verification,
    };
    const submitted = status === '待验证';
    if (submitted)
      audit.push(event(crypto.randomUUID(), taskId, 3, '提交交付证据', '', 1, now - hour / 2, engineer.name));
    db.improvements.push(
      improvementView.parse({
        id: taskId,
        title: action,
        description: row.content,
        version: audit.length,
        status,
        owner: engineer.id,
        themeIds: [themeId],
        plannedStart: at + 20,
        expectedAt: now + 48 * hour,
        executorId: status === '计划中' ? null : engineer.id,
        evidenceInsufficient: false,
        audit,
        ...(submitted
          ? {
              ...delivery,
              reviewRound: 1,
              review: {
                submission: { improvementVersion: 2, ...delivery },
                round: 1,
                submittedBy: engineer.id,
                submittedAt: now - hour / 2,
                verifier: product.id,
                windowStart: now - hour / 2,
                windowEnd: now + 24 * hour,
                acceptedBy: null,
                acceptedAt: null,
                result: null,
              },
            }
          : { verification, releaseVersion: '', releasedAt: null, evidence: '' }),
      }),
    );
  }
  return db;
}

const cases: {
  id: string;
  severity: NonNullable<Feedback['severity']>;
  theme?: {
    title: string;
    hypothesis: string;
    action: string;
    verification: string;
    status: '计划中' | '执行中' | '待验证';
  };
}[] = [
  { id: 'demo-006', severity: 'P2' },
  {
    id: 'demo-007',
    severity: 'P1',
    theme: {
      title: '多人编辑冲突',
      hypothesis: '编辑冲突时未保留本地版本',
      action: '保留冲突副本',
      verification: '重放两人同时编辑的场景，核对两个版本能否分别恢复。',
      status: '执行中',
    },
  },
  {
    id: 'demo-008',
    severity: 'P2',
    theme: {
      title: '批量归档效率',
      hypothesis: '逐条归档增加了项目收尾的操作次数',
      action: '支持批量归档文档',
      verification: '选择多篇文档，检查归档数量以及撤销后的位置。',
      status: '计划中',
    },
  },
  {
    id: 'demo-009',
    severity: 'P2',
    theme: {
      title: '移动端图片预览',
      hypothesis: '原图加载完成前缺少占位预览',
      action: '优先加载缩略图',
      verification: '在弱网下打开含多张图片的文档，检查首屏预览。',
      status: '待验证',
    },
  },
];

export function suggestion(entry: RecordEntry) {
  const { row, analysisId } = entry;
  const sample = samples.find((s) => s.recordId === row.recordId)!;
  return {
    id: analysisId,
    status: 'valid',
    revision: row.revision,
    reason: '',
    model: 'sample',
    promptVersion: 'demo',
    taxonomyVersion: 'demo',
    at: row.updatedAt,
    durationMs: 0,
    usage: null,
    calls: 0,
    maxCalls: null,
    canAnalyze: false,
    spaceBusy: false,
    result: { summary: sample.summary, demands: sample.demands, overflow: false },
  };
}

export function describeTheme(db: State, theme: Theme) {
  const demands = db.records.flatMap(({ row, governance }) =>
    governance.demands
      .filter((d) => d.themeId === theme.id)
      .map((d) => ({ id: d.id, feedbackId: row.id, text: d.text, needsReview: d.needsReview })),
  );
  const sourceRefs = db.records
    .filter((r) => theme.provenance.includes(r.row.id))
    .map(({ row }) => ({ id: row.id, revision: row.revision }));
  return {
    ...theme,
    sourceRefs,
    demands,
    demandCount: demands.length,
    feedbackCount: new Set(demands.map((d) => d.feedbackId)).size,
  };
}

export function outcome(db: State, { row, governance }: RecordEntry) {
  const demands = governance.demands.map((d) => {
    const theme = db.themes.find((t) => t.id === d.themeId);
    const improvements = db.improvements
      .filter((a) => theme && a.themeIds.includes(theme.id))
      .map((a) => ({
        id: a.id,
        title: a.title,
        status: a.status,
        effective: a.status === '已完成' && !!a.review?.result?.pass,
        reviewRound: a.review?.round ?? null,
      }));
    const complete = d.status === '已归因' && theme?.status === '已解决' && !!theme.observation?.result?.pass;
    return {
      id: d.id,
      text: d.text,
      status: d.status,
      themeId: d.themeId,
      themeTitle: theme?.title ?? '',
      themeStatus: theme?.status ?? '',
      observationRound: theme?.observation?.round ?? null,
      complete,
      reason: complete
        ? '当前主题验证有效'
        : d.status !== '已归因'
          ? '诉求尚未完成当前归因或待复核'
          : '主主题尚未有效解决',
      improvements,
    };
  });
  return {
    feedbackId: row.id,
    revision: row.revision,
    demands,
    complete: !!demands.length && demands.every((d) => d.complete),
    themeCount: new Set(demands.flatMap((d) => (d.themeId ? [d.themeId] : []))).size,
    improvementCount: new Set(demands.flatMap((d) => d.improvements.map((a) => a.id))).size,
  };
}
