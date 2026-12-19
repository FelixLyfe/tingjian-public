import {
  ArrowLeft,
  ChevronDown,
  CircleAlert,
  CircleStop,
  Inbox,
  Info,
  RefreshCw,
  Search,
  Trash2,
  Database,
  MousePointerClick,
} from 'lucide-react';
import { spaceList } from '../shared/platform';

import { Workspace } from './Workspace';

import { ThemesWorkspace } from './Themes';
import { TraceEntry, TraceQueue, TraceDialog } from './TracePanel';
import { GovernancePanel } from './GovernancePanel';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { z } from 'zod';
import {
  feedbackList,
  feedbackPageSize,
  feedbackStatus,
  feedbackView,
  okResult,
  sessionView,
  sourceStateView,
  syncResult,
  type Feedback,
} from '../shared/contracts';
import { api, ApiError, demoAPI, productDemo, selectSpace } from './api';
import { Button } from './components/ui/button';
import { SignIn } from './SignIn';
import { SyncStatus, syncHasWarning } from './SyncStatus';
import { FeedbackRow, ReadingHeader } from './InboxParts';

const date = (value: number) =>
  new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' }).format(value);
const modeNames = { synthetic: '合成数据', snapshot: '本地快照', api: '来源接口' };
// An open tab can outlive a deployment. Keep navigation available if its old chunk is gone.
function missingPage() {
  return {
    default: () => (
      <div role="alert" className="empty">
        页面资源暂时不可用，请检查连接或刷新版本。<Button onClick={() => window.location.reload()}>刷新页面</Button>
      </div>
    ),
  };
}
const ImprovementsWorkspace = lazy(() =>
  import('./Improvements').then((m) => ({ default: m.ImprovementsWorkspace })).catch(missingPage),
);
const PlatformAdmin =
  import.meta.env.MODE === 'pages'
    ? null
    : lazy(() => import('./PlatformAdmin').then((m) => ({ default: m.PlatformAdmin })).catch(missingPage));
export function App() {
  const [tourTrace, setTourTrace] = useState('');
  const [view, setView] = useState<'inbox' | 'themes' | 'improvements' | 'admin'>('inbox');
  const [lookupTheme, setLookupTheme] = useState('');
  const [lookupImprovement, setLookupImprovement] = useState('');
  const [themeReturn, setThemeReturn] = useState<{ id: string; scroll: number } | null>(null);
  const [improvementRestore, setImprovementRestore] = useState<{ id: string; scroll: number } | null>(null);
  function openAssociatedTheme(themeId: string, improvementId: string) {
    if (!mayLeave()) return;
    setThemeReturn({ id: improvementId, scroll: window.scrollY });
    setImprovementRestore(null);
    setLookupTheme(themeId);
    setLookupImprovement(improvementId);
    setInitialTheme('');
    setView('themes');
  }
  function returnToImprovement() {
    if (!themeReturn || !mayLeave()) return;
    setLookupImprovement(themeReturn.id);
    setImprovementRestore(themeReturn);
    setThemeReturn(null);
    setInitialTheme('');
    setView('improvements');
  }
  const [returnPoint, setReturnPoint] = useState<{
    window: number;
    list: number;
    detail: number;
    focus: string;
  } | null>(null);
  function lookup(kind: 'themes' | 'improvements', id: string, focus = '') {
    if (!mayLeave()) return;
    setThemeReturn(null);
    setImprovementRestore(null);
    setReturnPoint({
      window: window.scrollY,
      list: document.querySelector('.feedback-list')?.scrollTop ?? 0,
      detail: document.querySelector('.detail')?.scrollTop ?? 0,
      focus,
    });
    setLookupTheme(kind === 'themes' ? id : '');
    setLookupImprovement(kind === 'improvements' ? id : '');
    setInitialTheme('');
    setView(kind);
  }
  function returnFromLookup() {
    if (!mayLeave() || !returnPoint) return;
    const position = returnPoint;
    setThemeReturn(null);
    setImprovementRestore(null);
    setView('inbox');
    setReturnPoint(null);
    requestAnimationFrame(() => {
      document.querySelector('.feedback-list')?.scrollTo(0, position.list);
      document.querySelector('.detail')?.scrollTo(0, position.detail);
      window.scrollTo(0, position.window);
      let tries = 0;
      const focusHeading = () =>
        document.querySelector<HTMLElement>('[aria-label="人工诉求处理"] h3')?.focus({ preventScroll: true });
      const restore = () => {
        const preferred = position.focus
          ? document.querySelector<HTMLElement>(`[data-return-focus="${CSS.escape(position.focus)}"]`)
          : null;
        if (preferred) {
          preferred.focus({ preventScroll: true });
          return true;
        }
        if (++tries > 30) {
          focusHeading();
          return true;
        }
        return false;
      };
      if (!restore()) {
        const timer = window.setInterval(() => {
          if (restore()) window.clearInterval(timer);
        }, 100);
      }
    });
  }
  const [initialTheme, setInitialTheme] = useState('');
  const dirty = useRef(false);
  function navigate(next: 'inbox' | 'themes' | 'improvements' | 'admin') {
    if (mayLeave()) {
      setView(next);
      setLookupTheme('');
      setLookupImprovement('');
      setThemeReturn(null);
      setImprovementRestore(null);
      setReturnPoint(null);
      setInitialTheme('');
      dirty.current = false;
    }
  }
  const [discard, setDiscard] = useState(0);
  function mayLeave() {
    if (!dirty.current) return true;
    if (!window.confirm('有未保存修改，放弃并继续？')) return false;
    dirty.current = false;
    setDiscard((v) => v + 1);
    return true;
  }
  useEffect(() => {
    const clear = () => {
      setSession(null);
      setItems([]);
      setDetail(null);
      setSourceState(null);
      setSelected('');
      setMobileDetail(false);
      setView('inbox');
      setPage(0);
      focusRequest.current = '';
      setPaging({ hasPrev: false, hasNext: false });
      setReturnPoint(null);
      setLookupTheme('');
      setLookupImprovement('');
      setThemeReturn(null);
      setImprovementRestore(null);
    };
    window.addEventListener('tingjian-session-changed', clear);
    return () => window.removeEventListener('tingjian-session-changed', clear);
  }, []);
  useEffect(() => {
    const before = (event: BeforeUnloadEvent) => {
      if (dirty.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', before);
    return () => window.removeEventListener('beforeunload', before);
  }, []);
  const [spaces, setSpaces] = useState<z.infer<typeof spaceList>['spaces']>([]);
  const [session, setSession] = useState<z.infer<typeof sessionView> | null>(null);
  useEffect(() => {
    if (session)
      void api('/spaces', spaceList)
        .then((v) => setSpaces(v.spaces))
        .catch(() => {});
  }, [session]);
  const [checking, setChecking] = useState(true);
  const [loggingIn, setLoggingIn] = useState(false);
  const loginPending = useRef(false);
  useEffect(() => {
    document.title = `听谏 · ${!session && !productDemo ? '登录' : { inbox: '反馈收件箱', themes: '问题主题', improvements: '改进项', admin: '平台管理' }[view]}`;
  }, [session, view]);
  const [error, setError] = useState('');
  const [errorAction, setErrorAction] = useState<'read' | 'sync' | 'logout' | 'stop' | 'clear' | 'remove'>('read');
  const [sourceState, setSourceState] = useState<z.infer<typeof sourceStateView> | null>(null);
  const [sourceBusy, setSourceBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [queryDraft, setQueryDraft] = useState('');
  const [status, setStatus] = useState('待处理');
  const [kindFilter, setKindFilter] = useState<'' | Feedback['kind']>('');
  const [counts, setCounts] = useState({ 全部: 0, 待处理: 0, 待归因: 0, 已归因: 0 });
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [paging, setPaging] = useState({ hasPrev: false, hasNext: false });
  const focusRequest = useRef('');
  const skipPage = useRef<number | null>(null);
  const keepEmpty = useRef(false);
  const listGeneration = useRef(0);
  const queryTimer = useRef<number | undefined>(undefined);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const backRef = useRef<HTMLButtonElement>(null);
  const listScroll = useRef(0);
  const [items, setItems] = useState<Feedback[]>([]);
  const [selected, setSelected] = useState('');
  const [detail, setDetail] = useState<Feedback | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [syncNotice, setSyncNotice] = useState('');
  useEffect(() => {
    setSyncError('');
    setSyncNotice('');
  }, [session?.space, session?.actor?.id]);
  useEffect(() => {
    if (!syncNotice) return;
    const timer = window.setTimeout(() => setSyncNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [syncNotice]);
  const [message, setMessage] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [mobileDetail, setMobileDetail] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const sourceMenu = useRef<HTMLDetailsElement>(null);
  const detailPane = useRef<HTMLElement>(null);
  const mobileListTop = useRef(0);
  useEffect(() => {
    if (!sourceOpen) return;
    const menu = sourceMenu.current;
    function outside(event: PointerEvent) {
      if (menu && !menu.contains(event.target as Node)) menu.open = false;
    }
    function escape(event: KeyboardEvent) {
      if (menu && event.key === 'Escape') {
        menu.open = false;
        menu.querySelector('summary')?.focus();
      }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [sourceOpen]);
  useEffect(() => {
    detailPane.current?.scrollTo(0, 0);
  }, [selected]);
  const [wideViewport, setWideViewport] = useState(() => !window.matchMedia('(max-width: 620px)').matches);
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const media = window.matchMedia('(max-width: 620px)');
    const resize = () => setWideViewport(!media.matches);
    const visibility = () => setPageVisible(document.visibilityState === 'visible');
    media.addEventListener('change', resize);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      media.removeEventListener('change', resize);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  function fail(reason: unknown, action: typeof errorAction = 'read') {
    if (reason instanceof ApiError && reason.status === 410) {
      setItems([]);
      setDetail(null);
      setSelected('');
      setMobileDetail(false);
    }
    if (reason instanceof ApiError && reason.status === 401) {
      setSession(null);
      setItems([]);
      setDetail(null);
      setMobileDetail(false);
    }
    setErrorAction(action);
    setError(reason instanceof Error ? reason.message : '操作失败，请重试');
  }
  useEffect(() => {
    const deadline = sourceState?.expiresAt;
    if (!session || !deadline) return;
    let timer: number;
    function checkDeadline() {
      if (deadline! > Date.now()) {
        timer = window.setTimeout(checkDeadline, Math.min(deadline! - Date.now(), 60000));
        return;
      }
      setItems([]);
      setDetail(null);
      setSelected('');
      setMobileDetail(false);
      reloadSlice();
    }
    checkDeadline();
    return () => window.clearTimeout(timer);
  }, [session, sourceState?.expiresAt]);
  useEffect(() => {
    let active = true;
    api('/session', sessionView)
      .then((value) => {
        if (active) setSession(value);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!session) return;
    const focus = focusRequest.current;
    focusRequest.current = '';
    if (!focus && skipPage.current === page) {
      skipPage.current = null;
      return;
    }
    skipPage.current = null;
    const controller = new AbortController();
    const generation = ++listGeneration.current;
    setLoading(true);
    setError('');
    api('/source', sourceStateView, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setSourceState(value);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) fail(reason);
      });
    const params = new URLSearchParams({
      q: query,
      ...(status ? { status } : {}),
      ...(kindFilter ? { kind: kindFilter } : {}),
    });
    if (focus) params.set('focus', focus);
    else if (page > 0) params.set('page', String(page));
    api(`/feedback?${params}`, feedbackList, { signal: controller.signal })
      .then((value) => {
        if (controller.signal.aborted || generation !== listGeneration.current) return;
        setItems(value.items);
        setCounts(value.counts);
        setTotal(value.total);
        setPaging({ hasPrev: value.hasPrev, hasNext: value.hasNext });
        if (focus && value.page !== page) skipPage.current = value.page;
        setPage(value.page);
        setSelected((previous) => {
          if (!value.matched || (previous && !value.items.some((item) => item.id === previous))) {
            keepEmpty.current = true;
            return '';
          }
          if (previous) return previous;
          if (keepEmpty.current) return '';
          return value.items[0]?.id ?? '';
        });
      })
      .catch((reason) => {
        if (controller.signal.aborted || generation !== listGeneration.current) return;
        if (focus && reason instanceof ApiError && (reason.status === 400 || reason.status === 404)) {
          keepEmpty.current = true;
          setSelected('');
          if (page === 0) setRefresh((value) => value + 1);
          else setPage(0);
          return;
        }
        fail(reason);
      })
      .finally(() => {
        if (generation === listGeneration.current) setLoading(false);
      });
    return () => controller.abort();
  }, [session, refresh, query, status, kindFilter, page]);
  function reloadSlice() {
    setRefresh((value) => value + 1);
  }
  useEffect(() => {
    setDetail(null);
    if (!session || !selected) return;
    const controller = new AbortController();
    api(`/feedback/${selected}`, feedbackView, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setDetail(value);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) fail(reason);
      });
    return () => controller.abort();
  }, [session, selected, refresh]);
  useEffect(() => {
    if (mobileDetail && window.matchMedia('(max-width: 620px)').matches) backRef.current?.focus();
  }, [mobileDetail]);
  function applyFilter(nextQuery: string, nextStatus: string, nextKind: '' | Feedback['kind']) {
    if (nextQuery === query && nextStatus === status && nextKind === kindFilter) return;
    setQuery(nextQuery);
    setStatus(nextStatus);
    setKindFilter(nextKind);
    setPage(0);
    if (selected) focusRequest.current = selected;
    else {
      keepEmpty.current = true;
      focusRequest.current = '';
    }
  }
  function changePage(next: number) {
    if (!mayLeave()) return;
    window.clearTimeout(queryTimer.current);
    focusRequest.current = '';
    setPage(next);
  }
  function changeQuery(value: string) {
    if (!mayLeave()) return;
    setQueryDraft(value);
    window.clearTimeout(queryTimer.current);
    queryTimer.current = window.setTimeout(() => applyFilter(value, status, kindFilter), 300);
  }
  function changeStatus(value: string) {
    if (!mayLeave()) return false;
    window.clearTimeout(queryTimer.current);
    if (value !== status || queryDraft !== query) applyFilter(queryDraft, value, kindFilter);
    return true;
  }
  function changeKind(value: '' | Feedback['kind']) {
    if (!mayLeave()) return;
    window.clearTimeout(queryTimer.current);
    applyFilter(queryDraft, status, value);
  }
  function openDetail(id: string) {
    if (!mayLeave()) return;
    keepEmpty.current = false;
    listScroll.current = window.scrollY;
    mobileListTop.current = document.querySelector('.feedback-list')?.scrollTop ?? 0;
    setSelected(id);
    setMobileDetail(true);
  }
  function move(step: number) {
    const current = items.findIndex((row) => row.id === selected);
    const target = items[current < 0 ? (step > 0 ? 0 : items.length - 1) : current + step];
    if (!target || loading || !mayLeave()) return;
    setSelected(target.id);
    if (wideViewport) rowRefs.current.get(target.id)?.scrollIntoView({ block: 'nearest' });
    else {
      setMobileDetail(true);
      window.scrollTo(0, 0);
    }
  }
  async function demoLogin(role: string) {
    if (loginPending.current) return;
    loginPending.current = true;
    setLoggingIn(true);
    setError('');
    try {
      const response = await fetch('/demo/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tingjian-request': '1' },
        body: JSON.stringify({ role }),
      });
      if (!response.ok)
        throw Error(response.status === 429 ? '切换过于频繁，请稍后重试。' : '请使用本地演示命令生成的地址。');
      sessionStorage.removeItem('tingjian-space');
      const next = await api('/session', sessionView);
      if (next.space) sessionStorage.setItem('tingjian-space', next.space);
      setSession(next);
    } catch (reason) {
      fail(reason);
    } finally {
      loginPending.current = false;
      setLoggingIn(false);
    }
  }
  function returnToList() {
    if (!mayLeave()) return;
    setMobileDetail(false);
    requestAnimationFrame(() => {
      document.querySelector('.feedback-list')?.scrollTo(0, mobileListTop.current);
      rowRefs.current.get(selected)?.focus({ preventScroll: true });
      window.scrollTo(0, listScroll.current);
    });
  }
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loginPending.current) return;
    loginPending.current = true;
    setLoggingIn(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      setSession(
        await api('/login', sessionView, {
          method: 'POST',
          body: JSON.stringify({ username: form.get('username'), password: form.get('password') }),
        }),
      );
    } catch (reason) {
      fail(reason);
    } finally {
      loginPending.current = false;
      setLoggingIn(false);
    }
  }
  async function sync() {
    if (!mayLeave()) return;
    setSyncing(true);
    setError('');
    setSyncError('');
    setSyncNotice('');
    try {
      const result = await api('/sync', syncResult, { method: 'POST' });
      setSourceState((previous) => (previous ? { ...previous, result } : previous));
      if (!syncHasWarning(result)) setSyncNotice(`同步完成：新增 ${result.added} 条，更新 ${result.updated} 条`);
      setMessage('');
      reloadSlice();
    } catch (reason) {
      setSyncError(reason instanceof Error ? reason.message : '同步失败，请重试');
      if (reason instanceof ApiError && [401, 410].includes(reason.status)) fail(reason, 'sync');
    } finally {
      setSyncing(false);
    }
  }
  async function logout() {
    if (!mayLeave()) return;
    try {
      await api('/logout', okResult, { method: 'POST' });
      setSession(null);
      setMobileDetail(false);
      setItems([]);
      setDetail(null);
      setSourceState(null);
      setSelected('');
      setView('inbox');
      setReturnPoint(null);
      setLookupTheme('');
      setLookupImprovement('');
      setThemeReturn(null);
      setImprovementRestore(null);
      setError('');
    } catch (reason) {
      fail(reason, 'logout');
    }
  }
  async function endDemo(clear: boolean) {
    if (clear && !window.confirm('清除已读取的反馈并停止读取？原文件保留。')) return;
    setSourceBusy(true);
    setError('');
    try {
      await api(`/source/${clear ? 'clear' : 'stop'}`, okResult, {
        method: 'POST',
        ...(clear ? { body: JSON.stringify({ confirmation: '清除已读反馈' }) } : {}),
      });
      if (clear) {
        setItems([]);
        setDetail(null);
        setSelected('');
        setMobileDetail(false);
      }
      setMessage(clear ? '已读取的反馈已清除，读取已停止' : '读取已停止');
      reloadSlice();
    } catch (reason) {
      fail(reason, clear ? 'clear' : 'stop');
    } finally {
      setSourceBusy(false);
    }
  }
  async function removeFeedback() {
    const target = detail;
    if (!target || !window.confirm('清除此反馈？不会写回来源系统，且无法从旧快照恢复。')) return;
    setSourceBusy(true);
    setError('');
    try {
      await api(`/feedback/${target.id}`, okResult, {
        method: 'DELETE',
        body: JSON.stringify({ confirmation: '清除此反馈', revision: target.revision }),
      });
      setItems((value) => value.filter((item) => item.id !== target.id));
      setDetail(null);
      keepEmpty.current = true;
      setSelected('');
      setMobileDetail(false);
      setMessage('反馈已清除，未写回来源系统。');
      reloadSlice();
    } catch (reason) {
      if (reason instanceof ApiError && (reason.status === 409 || reason.status === 404)) {
        setMessage(reason.message);
        reloadSlice();
      } else fail(reason, 'remove');
    } finally {
      setSourceBusy(false);
    }
  }
  async function followSaved() {
    if (!selected) {
      reloadSlice();
      return;
    }
    try {
      const item = await api(`/feedback/${selected}`, feedbackView);
      if (item.status !== status) {
        window.clearTimeout(queryTimer.current);
        setQueryDraft(query);
        setStatus(item.status);
        focusRequest.current = item.id;
        setPage(0);
        setRefresh((value) => value + 1);
        return;
      }
    } catch (reason) {
      fail(reason);
    }
    reloadSlice();
  }
  function retry() {
    if (errorAction === 'remove') void removeFeedback();
    else if (errorAction === 'sync') void sync();
    else if (errorAction === 'logout') void logout();
    else if (errorAction === 'stop' || errorAction === 'clear') void endDemo(errorAction === 'clear');
    else reloadSlice();
  }
  const modeLabel = sourceState ? modeNames[sourceState.mode] : '正在读取来源';
  if (!session && productDemo)
    return (
      <main className="empty" role="status">
        {checking ? (
          '正在准备演示工作台…'
        ) : (
          <>
            演示资源加载失败。<Button onClick={() => location.reload()}>重新载入</Button>
          </>
        )}
      </main>
    );
  if (!session)
    return <SignIn checking={checking} pending={loggingIn} error={error} onLogin={login} onDemo={demoLogin} />;
  return (
    <Workspace
      view={view}
      session={session}
      spaces={spaces}
      total={counts['全部']}
      mode={modeLabel}
      logout={logout}
      onTour={async (step) => {
        if (!demoAPI || !mayLeave()) return;
        window.clearTimeout(queryTimer.current);
        if (step === 'review' || step === 'trace') {
          const { items } = await api('/feedback', feedbackList);
          const first = items.find((item) => item.recordId === 'demo-001');
          if (!first) return;
          if (step === 'trace') setTourTrace(first.id);
          navigate('inbox');
          setQuery('');
          setQueryDraft('');
          setKindFilter('');
          setStatus(first.status);
          focusRequest.current = first.id;
          keepEmpty.current = false;
          setSelected(first.id);
          setMobileDetail(true);
          setPage(0);
          reloadSlice();
          detailPane.current?.scrollTo(0, 0);
        } else {
          const { demoTarget } = await demoAPI;
          const id = demoTarget(step);
          navigate(step);
          if (step === 'themes') setLookupTheme(id);
          else setLookupImprovement(id);
          reloadSlice();
        }
        window.scrollTo(0, 0);
      }}
      navigate={navigate}
      onSpace={(id) => {
        if (mayLeave()) selectSpace(id);
      }}
      onMove={move}
      items={items}
      onOpen={openDetail}
      source={
        <details
          ref={sourceMenu}
          className="source-tools"
          onToggle={(event) => setSourceOpen(event.currentTarget.open)}
        >
          <summary className="icon-disclosure">
            <Database className="icon" />
            来源数据
            <ChevronDown className="icon" aria-hidden="true" />
          </summary>
          {sourceOpen && (
            <div>
              {spaces.find((s) => s.id === session.space)?.enabled === false && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={
                    !session.actor?.capabilities.some((c) => c === 'govern' || c === 'execute') ||
                    sourceBusy ||
                    sourceState?.stopped
                  }
                  onClick={async () => {
                    try {
                      await api('/source/reconcile', syncResult, { method: 'POST' });
                      reloadSlice();
                    } catch (e) {
                      fail(e, 'read');
                    }
                  }}
                >
                  核对既有来源更正与删除
                </Button>
              )}
              <p>最近完整读取：{sourceState?.lastSuccessAt ? date(sourceState.lastSuccessAt) : '尚未完成'}</p>
              <p>最近尝试：{sourceState?.lastAttemptAt ? date(sourceState.lastAttemptAt) : '尚未读取'}</p>
              <Button
                variant="outline"
                size="sm"
                disabled={!session.actor?.capabilities.includes('govern') || sourceBusy || sourceState?.stopped}
                onClick={() => endDemo(false)}
              >
                <CircleStop className="icon" aria-hidden="true" />
                停止读取
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={!session.actor?.capabilities.includes('govern') || sourceBusy}
                onClick={() => endDemo(true)}
              >
                <Trash2 className="icon" aria-hidden="true" />
                清除已读反馈
              </Button>
            </div>
          )}
        </details>
      }
      sync={
        <SyncStatus
          result={sourceState?.result}
          error={syncError}
          notice={syncNotice}
          syncing={syncing || !!sourceState?.syncing}
          disabled={
            !session.actor?.capabilities.some((c) => c === 'govern' || c === 'execute') ||
            syncing ||
            !!sourceState?.stopped ||
            !!sourceState?.syncing
          }
          onSync={() => void sync()}
        />
      }
    >
      {view === 'themes' && themeReturn && (
        <Button variant="outline" onClick={returnToImprovement}>
          <ArrowLeft className="icon" aria-hidden="true" />
          返回改进项
        </Button>
      )}
      {view !== 'inbox' && returnPoint && (
        <Button variant="outline" onClick={returnFromLookup}>
          <ArrowLeft className="icon" aria-hidden="true" />
          返回反馈
        </Button>
      )}
      {PlatformAdmin && view === 'admin' ? (
        <Suspense
          fallback={
            <p className="empty" role="status">
              正在载入平台管理…
            </p>
          }
        >
          <PlatformAdmin currentSpace={session.space} />
        </Suspense>
      ) : view === 'improvements' ? (
        <Suspense
          fallback={
            <p className="empty" role="status">
              正在载入改进项…
            </p>
          }
        >
          <ImprovementsWorkspace
            initialId={lookupImprovement}
            restore={improvementRestore}
            key={refresh}
            initialTheme={initialTheme}
            onDirty={(v) => {
              dirty.current = v;
            }}
            onOpenTheme={openAssociatedTheme}
          />
        </Suspense>
      ) : view === 'themes' ? (
        <ThemesWorkspace
          initialId={lookupTheme}
          onCreateImprovement={(id) => {
            if (!mayLeave()) return;
            setInitialTheme(id);
            setLookupImprovement('');
            setThemeReturn(null);
            setImprovementRestore(null);
            setView('improvements');
          }}
          key={refresh}
          onDirty={(v) => {
            dirty.current = v;
          }}
          onOpenFeedback={async (id) => {
            if (!mayLeave()) return;
            try {
              const item = await api(`/feedback/${id}`, feedbackView);
              window.clearTimeout(queryTimer.current);
              setQuery('');
              setQueryDraft('');
              setKindFilter('');
              setStatus(item.status);
              setSelected(id);
              keepEmpty.current = false;
              focusRequest.current = id;
              setPage(0);
              setRefresh((value) => value + 1);
              setMobileDetail(true);
              setView('inbox');
            } catch (reason) {
              fail(reason);
            }
          }}
        />
      ) : (
        <>
          {sourceState?.stopped && (
            <div className="notice warn" role="status">
              <CircleAlert className="icon" aria-hidden="true" />
              已停止读取，旧快照不会重新导入。
            </div>
          )}
          {error && (
            <div className="notice bad" role="alert">
              <CircleAlert className="icon" aria-hidden="true" />
              {error}
              <Button variant="ghost" size="sm" onClick={retry}>
                <RefreshCw className="icon" aria-hidden="true" />
                重试
              </Button>
            </div>
          )}
          {message && (
            <div className="sync-message icon-label" role="status">
              <Info className="icon" aria-hidden="true" />
              {message}
            </div>
          )}

          <div className={'mail-layout' + (mobileDetail ? ' reading' : '')}>
            <div className="search-toolbar">
              <fieldset className="kind-filter">
                <legend>反馈类型</legend>
                {(
                  [
                    ['', '全部'],
                    ['complaint', '投诉'],
                    ['suggestion', '建议'],
                  ] as const
                ).map(([value, label]) => (
                  <label key={label}>
                    <input
                      type="radio"
                      name="feedback-kind"
                      value={value}
                      checked={kindFilter === value}
                      onChange={() => changeKind(value)}
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
              <label className="search">
                <span className="icon-label">
                  <Search className="icon" aria-hidden="true" />
                </span>
                <input
                  type="search"
                  aria-label="搜索反馈"
                  placeholder="搜索正文或来源分类"
                  maxLength={200}
                  value={queryDraft}
                  onChange={(event) => changeQuery(event.target.value)}
                />
                <kbd>/</kbd>
              </label>
            </div>
            <div className="tabs" role="tablist" aria-label="反馈处理状态">
              {feedbackStatus.options.map((value) => (
                <button
                  key={value}
                  id={`feedback-tab-${value}`}
                  aria-controls="feedback-results"
                  role="tab"
                  tabIndex={status === value ? 0 : -1}
                  aria-selected={status === value}
                  onKeyDown={(event) => {
                    const options = feedbackStatus.options;
                    const index = options.indexOf(value);
                    const next =
                      event.key === 'ArrowRight'
                        ? options[(index + 1) % options.length]
                        : event.key === 'ArrowLeft'
                          ? options[(index + options.length - 1) % options.length]
                          : event.key === 'Home'
                            ? options[0]
                            : event.key === 'End'
                              ? options[options.length - 1]
                              : undefined;
                    if (next) {
                      event.preventDefault();
                      if (changeStatus(next)) {
                        const buttons =
                          event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                        buttons?.[options.indexOf(next)]?.focus();
                      }
                    }
                  }}
                  className={`tab ${status === value ? 'active' : ''}`}
                  onClick={() => changeStatus(value)}
                >
                  {value} <span className="count">{counts[value]}</span>
                </button>
              ))}
            </div>
            <div className="slice-tools">
              <span className="slice-count">
                {loading
                  ? '正在加载…'
                  : total === 0
                    ? `${status} 共 0 条`
                    : `${status} 第 ${page * feedbackPageSize + 1}–${page * feedbackPageSize + items.length} 条，共 ${total} 条`}
              </span>
              <span className="row">
                {paging.hasPrev && (
                  <Button type="button" size="sm" variant="outline" onClick={() => changePage(page - 1)}>
                    上一页
                  </Button>
                )}
                {paging.hasNext && (
                  <Button type="button" size="sm" variant="outline" onClick={() => changePage(page + 1)}>
                    下一页
                  </Button>
                )}
              </span>
              <span className="slice-sort">最近发生优先</span>
            </div>
            <div
              id="feedback-results"
              role="tabpanel"
              aria-labelledby={`feedback-tab-${status}`}
              className={`inbox ${mobileDetail ? 'mobile-detail' : ''}`}
            >
              <section className="feedback-list" aria-label="反馈列表">
                {session.actor?.capabilities.includes('execute') && <TraceQueue />}
                {loading && !items.length && (
                  <div className="loading-paper" role="status" aria-label="正在读取反馈">
                    <i />
                    <i />
                    <i />
                  </div>
                )}
                {items.map((item) => (
                  <button
                    key={item.id}
                    ref={(element) => {
                      if (element) rowRefs.current.set(item.id, element);
                      else rowRefs.current.delete(item.id);
                    }}
                    className={`feedback-row ${item.id === selected ? 'active' : ''}`}
                    aria-pressed={item.id === selected}
                    onClick={() => openDetail(item.id)}
                  >
                    <FeedbackRow item={item} query={query} />
                  </button>
                ))}
                {!loading && !items.length && (
                  <div className="empty">
                    <Inbox />
                    <h3>{query || kindFilter ? '没有匹配的反馈' : `当前没有${status}反馈`}</h3>
                    <p>
                      {query || kindFilter
                        ? '请调整关键词、类型或状态。'
                        : status === '已归因'
                          ? '完成主归因后，会出现在这里。'
                          : status === '待归因'
                            ? '识别诉求后，会出现在这里。'
                            : counts['全部'] > 0
                              ? '请查看待归因或已归因。'
                              : sourceState?.stopped
                                ? '读取已停止，不会再导入。'
                                : '点击“同步反馈”获取数据。'}
                    </p>
                  </div>
                )}
              </section>
              <article ref={detailPane} className="detail">
                <button ref={backRef} className="mobile-back" onClick={returnToList}>
                  <ArrowLeft className="icon" aria-hidden="true" />
                  返回反馈列表
                </button>
                {detail && detail.id === selected ? (
                  <>
                    <ReadingHeader
                      item={detail}
                      index={items.findIndex((item) => item.id === detail.id)}
                      total={items.length}
                      onMove={move}
                    />
                    <>
                      {detail.needsReview && (
                        <p className="notice warn">
                          <CircleAlert className="icon" aria-hidden="true" />
                          来源已更正，请复核人工结果。
                        </p>
                      )}
                      <GovernancePanel
                        trace={session.actor?.capabilities.some(c => c === 'execute' || c === 'govern') ? (
                          <TraceEntry feedback={detail} technical={session.actor.role === 'technical'} />
                        ) : null}
                        detailVisible={pageVisible && (wideViewport || mobileDetail)}
                        key={`${detail.id}-${detail.revision}-${discard}`}
                        feedback={detail}
                        onSaved={() => {
                          void followSaved();
                        }}
                        onDirty={(value) => {
                          dirty.current = value;
                        }}
                        onTheme={(id, focus) => lookup('themes', id, focus)}
                        onImprovement={(id, focus) => lookup('improvements', id, focus)}
                      />
                    </>
                    <details className="secondary-disclosure">
                      <summary className="icon-disclosure">
                        <ChevronDown className="icon" aria-hidden="true" />
                        来源信息
                      </summary>
                      <div className="content">
                        <dl className="facts">
                          <dt>来源分类</dt>
                          <dd>{detail.category || '未提供'}</dd>
                          <dt>来源处理状态</dt>
                          <dd>
                            {detail.sourceStatus === 'CLOSED'
                              ? '已处理'
                              : detail.sourceStatus === 'PENDING'
                                ? '待处理'
                                : detail.sourceStatus || '未提供'}
                          </dd>
                          <dt>来源记录引用</dt>
                          <dd>
                            {detail.space} / {detail.source} / {detail.kind}:{detail.recordId}
                          </dd>
                          <dt>更新时间</dt>
                          <dd>{date(detail.updatedAt)}</dd>
                        </dl>
                        {!productDemo && (
                          <div className="danger-group">
                            <h3>危险操作</h3>
                            <Button
                              variant="destructive"
                              size="sm"
                              disabled={!session.actor?.capabilities.includes('govern') || sourceBusy}
                              onClick={removeFeedback}
                            >
                              <Trash2 className="icon" aria-hidden="true" />
                              清除此反馈
                            </Button>
                            <p className="muted">不会写回来源系统。</p>
                          </div>
                        )}
                      </div>
                    </details>
                  </>
                ) : (
                  <div className="empty">
                    <MousePointerClick />
                    <h3>{selected ? (error ? '详情暂时不可用' : '正在加载详情…') : '选择一条反馈'}</h3>
                  </div>
                )}
              </article>
            </div>
          </div>
        </>
      )}
      {productDemo && tourTrace && <TraceDialog id={tourTrace} onClose={() => setTourTrace('')} />}
    </Workspace>
  );
}
