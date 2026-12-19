import { analyzeTrace } from './trace-analysis.js';
import { searchCode, traceCalls } from './trace-tools.js';
import { sampleRevision, type TraceAgent, type TraceSnapshot } from './trace.js';

// Synthetic product code. These strings are read as source text and never executed.
export const sampleFiles: Array<{ path: string; content: string }> = [
  {
    path: 'src/editor/saveDraft.ts',
    content: `import { drafts } from './api';

export async function saveDraft(id: string, text: string) {
  if (!navigator.onLine) return;
  await drafts.save(id, text);
}`,
  },
  {
    path: 'src/notifications/comments.ts',
    content: `export function notifyComment(comment: CommentEvent) {
  for (const member of comment.project.members) {
    if (member.id === comment.authorId) continue;
    sendNotification(member.id, comment.message);
  }
}`,
  },
  {
    path: 'src/sharing/copyLink.ts',
    content: `export async function copyLink(documentId: string) {
  const link = await sharing.createLink(documentId);
  await navigator.clipboard.writeText(link.url);
  toast('链接已复制');
}`,
  },
  {
    path: 'src/search/filters.ts',
    content: `export function openSearch() {
  const filters = { author: null, dateRange: null };
  return renderSearch(filters);
}`,
  },
  {
    path: 'src/export/printTable.ts',
    content: `export function printTable(pdf: PdfDocument, rows: TableRow[]) {
  let y = pdf.margin;
  for (const row of rows) {
    pdf.drawRow(row, y);
    y += row.height;
    if (y > pdf.pageHeight - pdf.margin) {
      pdf.addPage();
      y = pdf.margin;
    }
  }
}`,
  },
  {
    path: 'src/editor/resolveConflict.ts',
    content: `export async function saveRevision(change: Revision) {
  const result = await documents.save(change);
  if (result.status === 409) {
    return documents.save(change, { overwrite: true });
  }
  return result;
}`,
  },
  {
    path: 'src/documents/archive.ts',
    content: `export async function archiveDocument(id: string) {
  await documents.archive(id);
  refreshDocumentList();
}`,
  },
  {
    path: 'src/media/loadPreview.ts',
    content: `export async function loadPreview(container: HTMLElement, photo: Photo) {
  const image = new Image();
  image.src = photo.originalUrl;
  await image.decode();
  container.replaceChildren(image);
}`,
  },
  {
    path: 'src/editor/handleEdit.ts',
    content: `import { saveDraft } from './saveDraft';

export function handleEdit(id: string, text: string) {
  return saveDraft(id, text);
}`,
  },
  {
    path: 'src/workspace/editNote.ts',
    content: `import { handleEdit } from '../editor/handleEdit';

export function editNote(note: Note) {
  return handleEdit(note.id, note.text);
}`,
  },
];

export const sampleSnapshot: TraceSnapshot = { revision: sampleRevision, files: sampleFiles, truncated: false };

// These are scripted example changes, not commits from a real repository.
const examples: Record<string, [string, string]> = {
  saveDraft: ['离线时跳过远端写入', '  if (!navigator.onLine) return;'],
  saveRevision: ['版本冲突时自动覆盖', '    return documents.save(change, { overwrite: true });'],
  printTable: ['绘制表格后处理换页', '    if (y > pdf.pageHeight - pdf.margin) {'],
  loadPreview: ['原图解码后展示预览', '  await image.decode();'],
};

export function sampleInvestigation(feedback: { content: string; category: string }, focus: string) {
  const result = analyzeTrace(feedback, sampleFiles, focus);
  const agent: TraceAgent = { mode: 'demo', model: '合成示例', steps: [], calls: [], changes: [] };
  const first = result.evidence[0];
  const symbol = first && /function (\w+)/.exec(first.snippet)?.[1];
  const query = symbol || focus || feedback.content.slice(0, 40);
  agent.steps.push({ tool: 'search', input: query, count: searchCode(sampleSnapshot, query).length });
  for (const e of result.evidence) {
    agent.steps.push({ tool: 'read', input: `${e.path}:${e.start}-${e.end}`, count: e.end - e.start + 1 });
  }
  if (first && symbol) {
    agent.calls = traceCalls(sampleSnapshot, symbol).reverse();
    agent.steps.push({ tool: 'calls', input: symbol, count: agent.calls.length });
    const example = examples[symbol];
    if (example && first.snippet.includes(example[1])) {
      const line = first.start + first.snippet.split('\n').indexOf(example[1]);
      agent.changes.push({
        commit: 'sample-' + symbol,
        date: '2026-03-10T09:00:00Z',
        path: first.path,
        subject: example[0],
        patch: `@@ -${line - 1},0 +${line} @@\n+${example[1]}`,
      });
    }
    agent.steps.push({ tool: 'history', input: first.path, count: agent.changes.length });
  }
  return { ...result, agent };
}
