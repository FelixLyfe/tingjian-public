import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Building2,
  CheckCheck,
  ChevronDown,
  ChevronsUpDown,
  CircleHelp,
  Command,
  FileText,
  Inbox,
  Keyboard,
  Layers3,
  ListChecks,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Search,
  ShieldCheck,
  UsersRound,
} from 'lucide-react';
import type { z } from 'zod';
import type { sessionView, Feedback } from '../shared/contracts';
import type { spaceList } from '../shared/platform';
import { roleLabels } from '../shared/identity';
import { FormDialog } from './components/ui/form-dialog';
import { Landscape } from './Landscape';
import { productDemo, demoAPI } from './api';
import { Brand } from './SignIn';

const pages = {
  inbox: { label: '反馈收件箱', icon: Inbox },
  themes: { label: '问题主题', icon: Layers3 },
  improvements: { label: '改进项', icon: ListChecks },
  admin: { label: '平台管理', icon: ShieldCheck },
};
type View = keyof typeof pages;
type Session = z.infer<typeof sessionView>;
type ShellProps = {
  session: Session;
  spaces: z.infer<typeof spaceList>['spaces'];
  mode: string;
  view: View;
  total: number;
  navigate: (next: View) => void;
  onSpace: (id: string) => void;
  logout: () => void;
  onTour?: (step: 'trace' | 'review' | 'themes' | 'improvements') => void;
  items: Feedback[];
  onOpen: (id: string) => void;
  onMove: (delta: number) => void;
  source: ReactNode;
  sync: ReactNode;
  children: ReactNode;
};

function Palette({
  commands,
  onClose,
}: {
  commands: { title: string; icon: typeof Inbox; run: () => void }[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const matches = commands.filter((c) => c.title.toLowerCase().includes(query.toLowerCase().trim()));
  const active = Math.min(index, matches.length - 1);
  function run(i: number) {
    if (!matches[i]) return;
    onClose();
    requestAnimationFrame(matches[i].run);
  }
  return (
    <FormDialog title="快速前往" onClose={onClose}>
      <div className="command-palette">
        <label className="command-input">
          <Search />
          <input
            aria-label="查找页面或当前列表反馈"
            placeholder="输入页面、分类或当前列表中的内容"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                run(active);
              }
              if (matches.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
                e.preventDefault();
                const next = (active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
                setIndex(next);
                document.getElementById('command-' + next)?.scrollIntoView({ block: 'nearest' });
              }
            }}
          />
        </label>
        <div className="commands" aria-label="匹配的页面和反馈">
          {matches.map(({ title, icon: Icon }, i) => (
            <button
              key={i}
              id={'command-' + i}
              type="button"
              aria-current={i === active ? true : undefined}
              className={i === active ? 'chosen' : ''}
              onClick={() => run(i)}
            >
              <Icon />
              <span>{title}</span>
              {i === active && <kbd>↵</kbd>}
            </button>
          ))}
          {!matches.length && <p className="muted">没有匹配的页面或反馈</p>}
        </div>
        <footer>
          <kbd>↑</kbd>
          <kbd>↓</kbd> 选择 <kbd>Enter</kbd> 打开 <kbd>Esc</kbd> 关闭
        </footer>
      </div>
    </FormDialog>
  );
}

export function Workspace({
  session,
  spaces,
  mode,
  view,
  navigate,
  total,
  onSpace,
  logout,
  onTour,
  items,
  onOpen,
  onMove,
  source,
  sync,
  children,
}: ShellProps) {
  const [compact, setCompact] = useState(() => !productDemo && localStorage.getItem('tingjian.compact') === '1');
  const [dialog, setDialog] = useState<'commands' | 'help'>();
  const main = useRef<HTMLElement>(null);
  const actor = session.actor;
  const role = actor ? roleLabels[actor.role] : '未识别角色';
  const account = actor?.name ?? session.username;
  const spaceName = spaces.find((s) => s.id === session.space)?.name ?? session.space;
  const views = (Object.keys(pages) as View[]).filter((key) => key !== 'admin' || actor?.role === 'super_admin');
  const commands = [
    ...views.map((key) => ({ title: pages[key].label, icon: pages[key].icon, run: () => navigate(key) })),
    { title: '使用指南与快捷键', icon: Keyboard, run: () => setDialog('help') },
    ...(view === 'inbox'
      ? items.map((row) => ({
          title: [row.recordId, row.category, row.content].filter(Boolean).join(' · '),
          icon: FileText,
          run: () => onOpen(row.id),
        }))
      : []),
  ];
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setDialog('commands');
        return;
      }
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable]'))
      )
        return;
      if (e.key === '?') {
        setDialog('help');
        return;
      }
      if (view !== 'inbox') return;
      if (e.key === '/') {
        e.preventDefault();
        const search = main.current?.querySelector<HTMLInputElement>('.search input');
        if (search?.offsetWidth) {
          search.focus();
          search.select();
        }
      }
      if (e.key === 'j' || e.key === 'k') {
        e.preventDefault();
        onMove(e.key === 'j' ? 1 : -1);
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [view, onMove]);
  function spacePicker(mobile = false) {
    if (productDemo)
      return (
        <div className={'space-picker demo-space' + (mobile ? ' mobile-picker' : '')}>
          {mobile && <span className="phone-logo" aria-hidden="true" />}
          <span className="space-icon">
            <Building2 />
          </span>
          <span className="space-control">
            <small>演示空间</small>
            {mobile ? '产品负责人' : spaceName}
          </span>
        </div>
      );
    return (
      <label className={'space-picker' + (mobile ? ' mobile-picker' : '')}>
        {mobile && <span className="phone-logo" aria-hidden="true" />}
        <span className="space-icon">
          <Building2 />
        </span>
        <span className="space-control">
          <small>当前空间</small>
          <select
            aria-label={mobile ? '当前空间（移动）' : '当前空间'}
            value={session.space}
            onChange={(e) => onSpace(e.target.value)}
          >
            {!session.space && <option value="">无授权空间</option>}
            {spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.enabled ? '' : '（已停用）'}
              </option>
            ))}
          </select>
        </span>
        <ChevronsUpDown className="picker-arrow" />
      </label>
    );
  }
  function navigation(mobile = false) {
    return (
      <nav className={mobile ? 'mobile-workspace-nav' : 'main-nav'} aria-label={mobile ? '移动工作区' : '工作区'}>
        {views.map((key) => {
          const { label, icon: Icon } = pages[key];
          return (
            <button
              key={key}
              className={'nav-item' + (key === view ? ' active' : '')}
              title={label}
              aria-label={label}
              aria-current={key === view ? 'page' : undefined}
              onClick={() => navigate(key)}
            >
              <Icon className="icon" />
              <span className="nav-text">{label}</span>
              {!mobile && key === 'inbox' && <span className="count">{total}</span>}
            </button>
          );
        })}
      </nav>
    );
  }
  const exit = productDemo ? (
    <a
      href="https://github.com/FelixLyfe/tingjian-public"
      className="icon-btn sign-out"
      title="查看 GitHub 源码"
      aria-label="查看 GitHub 源码"
      target="_blank"
      rel="noopener noreferrer"
    >
      <ArrowUpRight />
    </a>
  ) : (
    <button type="button" onClick={logout} title="退出登录" aria-label="退出登录" className="icon-btn sign-out">
      <LogOut />
    </button>
  );
  const toggleLabel = compact ? '展开侧栏' : '收起侧栏';
  return (
    <div className={'workspace-shell' + (compact ? ' compact' : '') + (productDemo ? ' product-demo' : '')}>
      <aside className="sidebar">
        <div className="sidebar-brand">
          <Brand />
        </div>
        {spacePicker()}
        <div className="nav-label">工作区</div>
        {navigation()}
        <div className="sidebar-bottom">
          <div className="sidebar-view">
            <Landscape small />
          </div>
          <div className="nav-extras">
            <button className="nav-item" title="快速前往" aria-label="快速前往" onClick={() => setDialog('commands')}>
              <Command />
              <span className="nav-text">快速前往</span>
              <kbd>⌘ K</kbd>
            </button>
            <button className="nav-item" title="使用指南" aria-label="使用指南" onClick={() => setDialog('help')}>
              <CircleHelp />
              <span className="nav-text">使用指南</span>
              <kbd>?</kbd>
            </button>
          </div>
          <div className="profile">
            <span className="avatar" aria-hidden="true">
              {account.slice(0, 1)}
            </span>
            <div className="grow">
              <strong>{account}</strong>
              <small>
                {productDemo ? '演示账号' : account === role ? session.username : role + ' · ' + session.username}
              </small>
            </div>
            {exit}
          </div>
        </div>
      </aside>
      <main ref={main} className={'workspace-main' + (view === 'inbox' ? ' inbox-workspace' : '')}>
        <header className="topbar">
          <button
            type="button"
            className="icon-btn toggle-rail"
            title={toggleLabel}
            aria-label={toggleLabel}
            onClick={() => {
              setCompact(!compact);
              if (!productDemo) localStorage.setItem('tingjian.compact', compact ? '0' : '1');
            }}
          >
            {compact ? <PanelLeftOpen /> : <PanelLeftClose />}
          </button>
          {spacePicker(true)}
          {view === 'inbox' ? (
            <div className="inbox-title">
              <h1>反馈收件箱</h1>
              <span>全部 {total} 条</span>
            </div>
          ) : (
            <div className="breadcrumbs">
              {spaceName}
              <ChevronDown />
              {pages[view].label}
            </div>
          )}
          <span className="grow" />
          {productDemo ? (
            <>
              <span className="mode-tag">合成数据 · 模拟 AI</span>
              <button type="button" className="demo-guide icon-label" onClick={() => setDialog('help')}>
                <BookOpen className="icon" />
                演示指南
              </button>
              <button
                type="button"
                className="demo-reset icon-label"
                onClick={async () => {
                  if (window.confirm('恢复初始样例？当前标签页内的演示修改将被清空。')) (await demoAPI)?.resetDemo();
                }}
              >
                <RotateCcw className="icon" />
                重置演示
              </button>
            </>
          ) : (
            <>
              {view === 'inbox' && <div className="heading-actions">{sync}</div>}
              <span className="mode-tag">{mode}</span>
              {source}
            </>
          )}
          <button className="icon-btn mobile-commands" aria-label="快速前往" onClick={() => setDialog('commands')}>
            <Command />
          </button>
          {exit}
        </header>
        {navigation(true)}
        {children}
      </main>
      {dialog === 'commands' && <Palette commands={commands} onClose={() => setDialog(undefined)} />}
      {dialog === 'help' && (
        <FormDialog title={productDemo ? '产品负责人演示' : '使用指南'} onClose={() => setDialog(undefined)}>
          <div className="help">
            {productDemo ? (
              <div className="tour">
                <p className="muted">
                  使用合成反馈与预设 AI 建议。修改只留在当前标签页，可随时重置。请勿输入真实客户信息。
                </p>
                {(
                  [
                    ['review', '复核第一条反馈', '点击高亮原文查看依据。确认诉求时选择级别和负责人，再关联问题主题。'],
                    ['trace', '追溯离线草稿丢失的原因', '通过 Agent 演示核对合成代码、调用链与 Git 变更，查看改动建议并模拟提交研发。'],
                    ['improvements', '验收一次交付', '查看「优先加载缩略图」的交付证据，登记通过或退回的理由。'],
                    ['themes', '回查用户的问题', '从「移动端图片预览」回到原始反馈。验收通过后，可以安排效果验证。'],
                  ] as const
                ).map(([step, title, detail], i) => (
                  <button
                    key={step}
                    onClick={() => {
                      setDialog(undefined);
                      onTour?.(step);
                    }}
                  >
                    <span>{i + 1}</span>
                    <div>
                      <strong>{title}</strong>
                      <p>{detail}</p>
                    </div>
                    <ArrowUpRight />
                  </button>
                ))}
              </div>
            ) : (
              <>
                <section>
                  <Inbox />
                  <div>
                    <h3>核对用户反馈</h3>
                    <p>
                      同步反馈后打开一条记录。点击原文中的彩色片段，查看对应的 AI
                      建议。产品负责人可以修改后采纳，也可以手动识别诉求。
                    </p>
                  </div>
                </section>
                <section>
                  <UsersRound />
                  <div>
                    <h3>分配责任与归因</h3>
                    <p>为诉求确认分类、级别与负责人，然后关联问题主题。同一条反馈里的不同诉求可以分别处理。</p>
                  </div>
                </section>
                <section>
                  <CheckCheck />
                  <div>
                    <h3>验收交付，观察效果</h3>
                    <p>技术负责人确认计划并提交交付证据。产品负责人验收后，再从问题主题中核对用户体验是否改善。</p>
                  </div>
                </section>
              </>
            )}
            <div className="shortcuts">
              <span>
                搜索反馈 <kbd>/</kbd>
              </span>
              <span>
                上一条 / 下一条 <kbd>K</kbd>
                <kbd>J</kbd>
              </span>
              <span>
                快速前往 <kbd>⌘ / Ctrl K</kbd>
              </span>
              <span>
                使用指南 <kbd>?</kbd>
              </span>
            </div>
          </div>
        </FormDialog>
      )}
    </div>
  );
}
