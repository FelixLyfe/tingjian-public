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
];
