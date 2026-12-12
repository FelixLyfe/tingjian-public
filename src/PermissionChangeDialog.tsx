import { Check, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { z } from 'zod';
import { responsibilityList, spaceList } from '../shared/platform';
import { roleLabels } from '../shared/identity';
import { okResult } from '../shared/contracts';
import { api } from './api';
import { Button } from './components/ui/button';
import { FormDialog } from './components/ui/form-dialog';

export type PermissionChange = {
  accountId: string;
  title: string;
  description: string;
  path: string;
  body: unknown;
  space?: string;
};
type Responsibility = z.infer<typeof responsibilityList>['items'][number];
export function responsibilityLabel(item: Responsibility) {
  if (item.kind === 'feedback') return '反馈诉求负责人';
  if (item.kind === 'theme') return item.field === 'owner' ? '主题负责人' : '主题验证人';
  return item.field === 'execution' ? '改进执行负责人' : '改进验证人';
}

export function PermissionChangeDialog({ change, onClose, onSaved }: {
  change: PermissionChange; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const [groups, setGroups] = useState<{ space: string; name: string; items: Responsibility[] }[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setGroups(null); setError('');
    async function load() {
      const { spaces } = await api('/admin/spaces', spaceList);
      const selected = change.space ? spaces.filter(s => s.id === change.space) : spaces;
      if (change.space && !selected.length) throw new Error('目标空间已不可用，请关闭后刷新页面');
      const result = await Promise.all(selected.map(async space => {
        const result = await api('/admin/responsibilities', responsibilityList, { headers: { 'x-tingjian-space': space.id } });
        return { space: space.id, name: space.name, items: result.items.filter(item => item.accountId === change.accountId) };
      }));
      if (!cancelled) setGroups(result);
    }
    void load().catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : '责任清单读取失败'); });
    return () => { cancelled = true; };
  }, [change, attempt]);
  async function save() {
    if (!groups || busy) return;
    setBusy(true); setError('');
    try {
      await api(change.path, okResult, { method: 'POST', body: JSON.stringify(change.body) });
    } catch (e) {
      setError(e instanceof Error ? e.message : '权限变更失败'); setBusy(false); return;
    }
    onClose();
    await onSaved();
  }
  const count = groups?.reduce((total, group) => total + group.items.length, 0);
  return <FormDialog title={change.title} busy={busy} onClose={onClose}>
    <p>{change.description}</p>
    <p>变更后登录立即失效，须重新登录；责任不自动转交，业务结论不变。</p>
    {!groups && !error && <p role="status">正在读取受影响的在途责任…</p>}
    {groups && <section aria-label="受影响的在途责任">
      <h3>当前账号在{change.space ? groups[0]?.name : '全部空间'}的在途责任：{count} 项</h3>
      {count === 0 ? <p>当前没有在途责任。</p> : <>
        <p className="notice warn">有在途事项仍可立即撤权，失去资格的责任需另行交接。</p>
        {groups.filter(group => group.items.length).map(group => <div key={group.space}>
          <h4>{group.name}</h4><ul>{group.items.map(item => <li key={`${item.kind}-${item.id}-${item.field}`}>
            {item.title} · {responsibilityLabel(item)} · 需要{roleLabels[item.expectedRole]}
          </li>)}</ul>
        </div>)}
      </>}
      <p className="muted">后续变动请在在途责任区核对。</p>
    </section>}
    {error && <p role="alert">{error}</p>}
    <div className="row">
      <Button disabled={!groups || busy} onClick={() => void save()}><Check className="icon" aria-hidden="true"/>确认变更</Button>
      {!groups && error && <Button variant="outline" onClick={() => setAttempt(n => n + 1)}><RefreshCw className="icon" aria-hidden="true"/>重新读取责任</Button>}
      <Button variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
    </div>
  </FormDialog>;
}
