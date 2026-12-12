import { useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  UserRound,
  ClipboardCheck,
  Code2,
  ShieldCheck,
  Check,
} from 'lucide-react';
import { Button } from './components/ui/button';
import { LoginBackdrop } from './LoginBackdrop';
import logo from './assets/feedback-mark.svg';

export function Brand() {
  return (
    <div className="brand">
      <img src={logo} alt="听谏" />
      <strong>听谏</strong>
      <span>TINGJIAN</span>
    </div>
  );
}

const roles = [
  { id: 'product', title: '产品负责人', description: '核对 AI 建议，归纳问题，验收改进', icon: ClipboardCheck },
  { id: 'technical', title: '技术负责人', description: '确认计划，推进执行，提交交付证据', icon: Code2 },
  { id: 'admin', title: '超级管理员', description: '管理成员与空间，交接在途责任', icon: ShieldCheck },
];
export function SignIn({
  checking,
  pending,
  error,
  onLogin,
  onDemo,
}: {
  checking: boolean;
  pending: boolean;
  error: string;
  onLogin: (event: FormEvent<HTMLFormElement>) => void;
  onDemo: (role: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  const [role, setRole] = useState('product');
  const [credentials, setCredentials] = useState(false);
  const demo = location.hash === '#demo' && location.hostname === '127.0.0.1';
  return (
    <main className="login-shell">
      <section className="login-poster">
        <Brand />
        <div className="login-story">
          <p>客户反馈与改进工作台</p>
          <h1>
            每一条反馈，
            <br />
            都值得有下文。
          </h1>
        </div>
        <LoginBackdrop />
      </section>
      <div className="login-side">
        {checking ? (
          <p className="icon-label" role="status">
            <LoaderCircle className="icon icon-spin" />
            正在加载…
          </p>
        ) : demo && !credentials ? (
          <form
            key="demo"
            className="login-card demo-entry"
            onSubmit={(e) => {
              e.preventDefault();
              onDemo(role);
            }}
          >
            <header>
              <p className="demo-caption">
                <span />
                本地演示 · 合成数据 · 模拟 AI
              </p>
              <h2>选择你的角色</h2>
            </header>
            <fieldset disabled={pending}>
              <legend className="sr-only">演示角色</legend>
              {roles.map(({ id, title, description, icon: Icon }) => (
                <label key={id}>
                  <input type="radio" name="role" value={id} checked={role === id} onChange={() => setRole(id)} />
                  <span className="role-icon">
                    <Icon />
                  </span>
                  <span>
                    <strong>{title}</strong>
                    <small>{description}</small>
                  </span>
                  <span className="role-check">{id === role && <Check />}</span>
                </label>
              ))}
            </fieldset>
            {error && <p role="alert">{error}</p>}
            <Button type="submit" disabled={pending} aria-busy={pending}>
              {pending ? (
                <>
                  <LoaderCircle className="icon icon-spin" />
                  正在进入…
                </>
              ) : (
                <>
                  进入演示
                  <ArrowRight className="icon" />
                </>
              )}
            </Button>
            <button className="switch-login" type="button" onClick={() => setCredentials(true)} disabled={pending}>
              使用临时账号登录
            </button>
          </form>
        ) : (
          <form key="credentials" className="login-card" onSubmit={onLogin}>
            <header>
              <h2>登录工作台</h2>
              <p>使用你的团队账号继续</p>
            </header>
            <label className="field">
              <span>账号</span>
              <span className="field-icon">
                <UserRound />
                <input name="username" placeholder="输入账号" autoComplete="username" required />
              </span>
            </label>
            <div className="field">
              <label htmlFor="password">密码</label>
              <div className="field-icon">
                <KeyRound />
                <input
                  name="password"
                  id="password"
                  placeholder="输入密码"
                  type={visible ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                />
                <button
                  tabIndex={-1}
                  type="button"
                  aria-label={visible ? '隐藏输入内容' : '显示输入内容'}
                  aria-pressed={visible}
                  onClick={() => setVisible(!visible)}
                >
                  {visible ? <EyeOff /> : <Eye />}
                </button>
              </div>
            </div>
            {error && <p role="alert">{error}</p>}
            <Button type="submit" disabled={pending} aria-busy={pending}>
              {pending ? (
                <>
                  <LoaderCircle className="icon icon-spin" />
                  登录中…
                </>
              ) : (
                <>
                  登录
                  <ArrowRight className="icon" />
                </>
              )}
            </Button>
            {demo && (
              <button className="switch-login" type="button" onClick={() => setCredentials(false)} disabled={pending}>
                返回角色选择
              </button>
            )}
          </form>
        )}
      </div>
    </main>
  );
}
