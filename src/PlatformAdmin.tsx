import { ArrowRightLeft, KeyRound, Plus, RefreshCw, Save, UserPlus } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { accountList, accountView, spaceList, membershipList, auditList, responsibilityList } from '../shared/platform';
import { roleLabels, roleCapabilities, type Role } from '../shared/identity';
import { PermissionChangeDialog, responsibilityLabel, type PermissionChange } from './PermissionChangeDialog';
import { okResult } from '../shared/contracts';
import type { z } from 'zod';
import { api } from './api';
import { Button } from './components/ui/button';
import { FormDialog } from './components/ui/form-dialog';
const capabilityLabels: Record<string, string> = {
  govern: '反馈分诊、归因与来源治理',
  'manage-theme': '主题与改进计划管理',
  'verify-improvement': '指定改进验证',
  'verify-theme': '指定主题验证',
  execute: '本人负责的改进实施与交付、来源同步',
  admin: '账号、空间、成员管理及显式责任交接',
};
function permissions(role: Role) {
  return roleCapabilities[role].map((c) => capabilityLabels[c]).join('；');
}
export function PlatformAdmin({ currentSpace }: { currentSpace: string }) {
  const [accounts, setAccounts] = useState<z.infer<typeof accountList>['accounts']>([]);
  const [spaces, setSpaces] = useState<z.infer<typeof spaceList>['spaces']>([]);
  const [members, setMembers] = useState<z.infer<typeof membershipList>['members']>([]);
  const [audit, setAudit] = useState<z.infer<typeof auditList>['items']>([]);
  const [candidates, setCandidates] = useState<z.infer<typeof membershipList>['members']>([]);
  const [responsibilities, setResponsibilities] = useState<z.infer<typeof responsibilityList>['items']>([]);
  const [space, setSpace] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [change, setChange] = useState<PermissionChange | null>(null);
  const [disableTarget, setDisableTarget] = useState<{ id: string; name: string } | null>(null);
  const [disableError, setDisableError] = useState('');
  const [accountQuery, setAccountQuery] = useState('');
  async function disableSpace() {
    if (!disableTarget || busy) return;
    setBusy(true);
    setDisableError('');
    try {
      await api(`/admin/spaces/${encodeURIComponent(disableTarget.id)}/disable`, okResult, {
        method: 'POST',
        body: '{}',
      });
      setDisableTarget(null);
      await refresh();
    } catch (reason) {
      setDisableError(reason instanceof Error ? reason.message : '停用失败，请重试');
    } finally {
      setBusy(false);
    }
  }
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const refreshVersion = useRef(0);
  async function refresh() {
    const version = ++refreshVersion.current;
    setLoading(true);
    setReady(false);
    setError('');
    try {
      const currentMembers = currentSpace
        ? api(`/admin/spaces/${encodeURIComponent(currentSpace)}/members`, membershipList)
        : Promise.resolve({ members: [] });
      const [a, s, l, r, c, m] = await Promise.all([
        api('/admin/accounts', accountList),
        api('/admin/spaces', spaceList),
        api('/admin/audit', auditList),
        api('/admin/responsibilities', responsibilityList, { headers: { 'x-tingjian-space': currentSpace } }),
        currentMembers,
        space === currentSpace
          ? currentMembers
          : space
            ? api(`/admin/spaces/${encodeURIComponent(space)}/members`, membershipList)
            : Promise.resolve({ members: [] }),
      ]);
      if (version !== refreshVersion.current) return;
      setAccounts(a.accounts);
      setSpaces(s.spaces);
      setAudit(l.items);
      setResponsibilities(r.items);
      setCandidates(c.members);
      setMembers(m.members);
      setReady(true);
    } finally {
      if (version === refreshVersion.current) setLoading(false);
    }
  }
  useEffect(() => {
    void refresh().catch((e) => setError(e.message));
    return () => {
      refreshVersion.current++;
    };
  }, [space, currentSpace]);
  function changeMember(accountId: string, role: 'product' | 'technical' | null) {
    const previous = members.find((m) => m.accountId === accountId);
    const path = `/admin/spaces/${encodeURIComponent(space)}/members`;
    if (!previous) {
      void run(() => post(path, { accountId, role }));
      return;
    }
    if (previous.role === role) return;
    setChange({
      accountId,
      space,
      path,
      body: { accountId, role },
      title: role ? '变更成员角色' : '移除空间成员',
      description: `${previous.name} · ${spaces.find((s) => s.id === space)?.name}：${roleLabels[previous.role]} → ${role ? roleLabels[role] : '移出空间（失去该空间访问权限）'}`,
    });
  }
  function changeAccount(accountId: string, body: { action: string; space?: string; role?: 'product' | 'technical' }) {
    const account = accounts.find((a) => a.id === accountId)!;
    const title =
      body.action === 'disable' ? '停用账号' : body.action === 'grant-admin' ? '授予超级管理员' : '撤销超级管理员';
    const detail =
      body.action === 'grant-admin'
        ? '变更后可管理平台并查看全部空间，原空间成员关系将移除，不能执行业务操作。'
        : body.action === 'disable'
          ? '变更后无法登录或访问任何空间。'
          : `变更后成为${spaces.find((s) => s.id === body.space)?.name}的${roleLabels[body.role!]}，失去平台管理和全局查看权限；其他已有空间成员关系仍保留。`;
    setChange({
      accountId,
      path: `/admin/accounts/${accountId}`,
      body,
      title,
      description: `${account.name}：${detail}`,
    });
  }
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }
  const post = (path: string, body: unknown) => api(path, okResult, { method: 'POST', body: JSON.stringify(body) });
  function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void run(async () => {
      await api('/admin/accounts', accountView, { method: 'POST', body: JSON.stringify(Object.fromEntries(data)) });
      form.reset();
    });
  }
  return (
    <section aria-label="平台管理" className="platform-workspace">
      <div className="page-heading">
        <div>
          <h1>平台管理</h1>
          <p>权限变更即时生效。在途责任需单独交接，业务内容仅可查看。</p>
        </div>
        <nav aria-label="管理导航">
          {['账号管理', '空间与成员', '在途责任'].map((name, i) => (
            <button
              key={name}
              aria-label={'前往' + name}
              onClick={() => {
                const section = document.getElementById('admin-' + i);
                section?.focus({ preventScroll: true });
                section?.scrollIntoView({ block: 'start' });
              }}
            >
              {name}
            </button>
          ))}
        </nav>
      </div>
      {error && <p role="alert">{error}</p>}
      <section aria-label="角色权限说明" className="platform-controls">
        <h2>角色与权限</h2>
        <ul>
          {(['super_admin', 'product', 'technical'] as const).map((role) => (
            <li key={role}>
              <strong>{roleLabels[role]}</strong>
              {role === 'super_admin' ? '查看全部空间业务' : '查看已授权空间业务'}；{permissions(role)}。
              {role === 'super_admin'
                ? '不能分诊、交付或代替改进验证与主题验证。'
                : '实际操作还需符合事项责任、独立改进验证和当前状态要求。'}
            </li>
          ))}
        </ul>
      </section>
      {loading && <p role="status">正在读取成员与权限…</p>}
      {!ready && !loading && (
        <Button onClick={() => void run(async () => {})}>
          <RefreshCw className="icon" aria-hidden="true" />
          重新读取权限
        </Button>
      )}
      <fieldset disabled={busy || loading || !ready} id="admin-0" tabIndex={-1} className="platform-controls">
        <legend>账号管理</legend>
        <form onSubmit={createAccount}>
          <label>
            账号
            <input name="username" required maxLength={100} autoComplete="off" />
          </label>
          <label>
            姓名
            <input name="name" required maxLength={100} />
          </label>
          <label>
            初始密码
            <input
              name="password"
              type="password"
              required
              minLength={16}
              maxLength={256}
              autoComplete="new-password"
              title="至少 16 个字符"
            />
          </label>
          <Button type="submit">
            <UserPlus className="icon" aria-hidden="true" />
            创建账号
          </Button>
        </form>
        <label className="account-search">
          查找账号
          <input
            type="search"
            value={accountQuery}
            placeholder="按姓名或账号查找"
            onChange={(e) => setAccountQuery(e.target.value)}
          />
        </label>
        <ul className="account-list">
          {accounts
            .filter((a) =>
              `${a.name} ${a.username}`.toLocaleLowerCase().includes(accountQuery.trim().toLocaleLowerCase()),
            )
            .map((a) => (
              <li key={a.id}>
                <strong>{a.name}</strong> · {a.username} · {a.administrator ? '超级管理员' : '业务账号'} ·{' '}
                {a.enabled ? '有效' : '已停用'}{' '}
                {a.enabled && (
                  <>
                    <Button variant="outline" onClick={() => changeAccount(a.id, { action: 'disable' })}>
                      停用 {a.username}
                    </Button>
                    {!a.administrator && (
                      <Button variant="outline" onClick={() => changeAccount(a.id, { action: 'grant-admin' })}>
                        授予管理员 {a.username}
                      </Button>
                    )}
                    <details className="account-password">
                      <summary>重置密码（{a.username}）</summary>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const form = e.currentTarget;
                          const d = new FormData(form);
                          void run(async () => {
                            await post(`/admin/accounts/${a.id}`, {
                              action: 'reset-password',
                              password: d.get('password'),
                            });
                            form.reset();
                          });
                        }}
                      >
                        <label>
                          新密码（{a.username}）
                          <input
                            name="password"
                            type="password"
                            minLength={16}
                            maxLength={256}
                            required
                            autoComplete="new-password"
                            title="至少 16 个字符"
                          />
                        </label>
                        <Button type="submit">
                          <KeyRound className="icon" aria-hidden="true" />
                          重置密码
                        </Button>
                      </form>
                    </details>
                    {a.administrator && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const d = new FormData(e.currentTarget);
                          changeAccount(a.id, {
                            action: 'revoke-admin',
                            space: String(d.get('space')),
                            role: d.get('role') === 'technical' ? 'technical' : 'product',
                          });
                        }}
                      >
                        <label>
                          降权目标空间
                          <select aria-label="降权目标空间" name="space" required>
                            {spaces
                              .filter((s) => s.enabled)
                              .map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label>
                          业务角色
                          <select aria-label="业务角色" name="role">
                            <option value="product">产品负责人</option>
                            <option value="technical">技术负责人</option>
                          </select>
                        </label>
                        <Button type="submit">撤销管理员 {a.username}</Button>
                      </form>
                    )}
                  </>
                )}
              </li>
            ))}
        </ul>
      </fieldset>
      <fieldset disabled={busy || loading || !ready} id="admin-1" tabIndex={-1} className="platform-controls">
        <legend>空间与成员</legend>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const d = new FormData(form);
            void run(async () => {
              await post('/admin/spaces', Object.fromEntries(d));
              form.reset();
            });
          }}
        >
          <label>
            空间标识
            <input name="id" required pattern="[a-z][a-z0-9-]*" maxLength={50} />
          </label>
          <label>
            空间名称
            <input name="name" required maxLength={100} />
          </label>
          <Button type="submit">
            <Plus className="icon" aria-hidden="true" />
            创建空间
          </Button>
        </form>
        <label>
          管理空间
          <select aria-label="管理空间" value={space} onChange={(e) => setSpace(e.target.value)}>
            <option value="">请选择</option>
            {spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.enabled ? '' : '（已停用）'}
              </option>
            ))}
          </select>
        </label>
        {space && (
          <>
            <Button
              variant="outline"
              disabled={!spaces.find((s) => s.id === space)?.enabled}
              onClick={() => {
                setDisableError('');
                setDisableTarget({ id: space, name: spaces.find((s) => s.id === space)?.name ?? space });
              }}
            >
              停用空间
            </Button>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const d = new FormData(e.currentTarget);
                changeMember(String(d.get('accountId')), d.get('role') === 'technical' ? 'technical' : 'product');
              }}
            >
              <label>
                成员
                <select aria-label="成员" name="accountId" required>
                  {accounts
                    .filter((a) => a.enabled && !a.administrator)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}（{a.username}）
                      </option>
                    ))}
                </select>
              </label>
              <label>
                成员角色
                <select aria-label="成员角色" name="role">
                  <option value="product">产品负责人</option>
                  <option value="technical">技术负责人</option>
                </select>
              </label>
              <Button type="submit">
                <Save className="icon" aria-hidden="true" />
                保存成员角色
              </Button>
            </form>
            <ul aria-label="空间成员权限">
              {members.map((m) => (
                <li key={m.accountId}>
                  <strong>{m.name}</strong> · 所属空间：{spaces.find((s) => s.id === space)?.name} ·{' '}
                  {roleLabels[m.role]} · {m.enabled ? '有效' : '已停用'}
                  <p>
                    可执行操作：
                    {!m.enabled
                      ? '无（账号已停用）'
                      : !spaces.find((s) => s.id === space)?.enabled
                        ? '历史业务查看、核对既有来源更正与删除（空间已停用）'
                        : `查看本空间业务；${permissions(m.role)}`}
                  </p>
                  <Button variant="ghost" onClick={() => changeMember(m.accountId, null)}>
                    移除成员 {m.name}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </fieldset>
      <fieldset disabled={busy || loading || !ready} id="admin-2" tabIndex={-1} className="platform-controls">
        <legend>当前查看空间的在途责任</legend>
        <p>通过“当前空间”切换业务空间；转交不代替交付或改进验证，接收人须重新确认承诺。</p>
        {responsibilities.length === 0 && <p>没有在途责任</p>}
        {responsibilities.map((r) => (
          <form
            key={`${r.kind}-${r.id}-${r.field}`}
            onSubmit={(e) => {
              e.preventDefault();
              const d = new FormData(e.currentTarget);
              void run(() =>
                post('/admin/transfers', {
                  operationId: crypto.randomUUID(),
                  kind: r.kind,
                  id: r.id,
                  version: r.version,
                  field: r.field,
                  recipient: d.get('recipient'),
                  reason: d.get('reason'),
                }),
              );
            }}
          >
            <span>
              {r.title} · {responsibilityLabel(r)} · 当前：
              {accounts.find((a) => a.id === r.accountId)?.name ?? r.accountId ?? '未分配'} ·{' '}
              {r.compatible ? '资格有效' : '需要交接'}
            </span>
            <label>
              接收人
              <select aria-label="接收人" name="recipient" required>
                <option value="">请选择</option>
                {accounts
                  .filter(
                    (a) =>
                      a.enabled &&
                      !a.administrator &&
                      a.id !== r.accountId &&
                      candidates.some((m) => m.accountId === a.id && m.role === r.expectedRole),
                  )
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}（{a.username}）
                    </option>
                  ))}
              </select>
            </label>
            <label>
              交接原因
              <input name="reason" required maxLength={300} />
            </label>
            <Button type="submit">
              <ArrowRightLeft className="icon" aria-hidden="true" />
              转交责任
            </Button>
          </form>
        ))}
      </fieldset>
      <details>
        <summary>管理审计（最近 500 条）</summary>
        <ul>
          {audit.map((a) => (
            <li key={a.id}>
              {new Date(a.occurredAt).toLocaleString()} · {a.actor} · {a.action} · {a.target} · {a.reason}
            </li>
          ))}
        </ul>
      </details>
      {disableTarget && (
        <FormDialog title="停用空间" busy={busy} onClose={() => setDisableTarget(null)}>
          <p>确认停用“{disableTarget.name}”？</p>
          <p>停用后阻止新接入和普通业务操作，已授权成员仍可读取历史；既有来源更正、删除及留存处理继续执行。</p>
          <p>在途责任不会自动转交。当前管理界面不提供重新启用入口。</p>
          {disableError && <p role="alert">{disableError}</p>}
          <div className="row">
            <Button variant="destructive" disabled={busy} onClick={() => void disableSpace()}>
              确认停用空间
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setDisableTarget(null)}>
              取消
            </Button>
          </div>
        </FormDialog>
      )}
      {change && (
        <PermissionChangeDialog change={change} onClose={() => setChange(null)} onSaved={() => run(async () => {})} />
      )}
    </section>
  );
}
