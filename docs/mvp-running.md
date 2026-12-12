# 运行听谏

只想体验界面时，按 [README](../README.md) 运行 `npm ci` 和 `npm run demo` 即可。以下步骤适用于需要保存数据、开发或运行测试的场景。

## 本机持久化运行

使用 Node.js 24 和普通用户账号。在第一个终端执行以下命令，保持进程运行。

```sh
npm ci
npm run db:local
```

脚本会在 `.runtime/postgres` 中初始化数据库，监听 `127.0.0.1:55432`，创建独立的演示库与测试库。首次启动时自动生成私有 `.env` 文件。已有文件会保留，需自行核对其中的数据库地址和账号。

在第二个终端执行迁移并启动服务。

```sh
npm run db:migrate
npm run build
npm start
```

访问 [本机工作台](http://127.0.0.1:4174)。初始产品负责人账号和密码在 `.env` 的 `DEMO_ACCOUNTS` 中。登录后点击「同步反馈」，默认导入一条合成反馈。持久化模式默认不启用模型，可手动识别诉求。

## 使用自己的 PostgreSQL

安装依赖后，跳过 `db:local`，复制 [.env.example](../.env.example) 为 `.env`。先创建两个独立数据库，分别设置 `DATABASE_URL`、`TEST_DATABASE_URL`。填写随机会话密钥、业务账号及独立管理员密码，再执行上面的迁移、构建和启动命令。

- `DEMO_ACCOUNTS` 定义初始业务账号。首次启动需要 `BOOTSTRAP_ADMIN`，初始化成功后可移除该项，后续从管理界面维护账号。
- 初始空间默认为 `default`（默认空间）。可在首次启动前设置 `DEFAULT_SPACE_ID` 和 `DEFAULT_SPACE_NAME`。重启时保留空间标识，快照和模型探测依赖此配置。
- 服务只监听本机回环地址。通过 HTTPS 反向代理访问时设置 `SECURE_COOKIES=true`。登录会话在服务进程内维护，重启后需要重新登录。

## 开发与测试

**测试会清空测试库中的业务表。** 请指定独立的 `TEST_DATABASE_URL`，库名以 `_test` 结尾，避免与其他测试进程共用。演示命令使用临时库，不会生成这项配置。

| 命令 | 用途 |
| --- | --- |
| `npm run dev` 与 `npm run dev:web` | 分别启动后端、带 API 代理的 Vite 开发服务器 |
| `npm run check` | 类型检查、构建和 Vitest 测试 |
| `npm run check:release` | 在构建后启动临时 PostgreSQL，验证登录、同步、会话失效和重启后数据持久化 |
| `npm run test:browser` | 使用 Chrome 运行桌面和移动端回归。先构建并启动本机工作台，登录页测试需要访问 4174 端口 |

浏览器测试使用本机 Google Chrome。缺少浏览器时可通过 `npx playwright install chrome` 准备。测试运行产生的截图和错误上下文保存在 `test-results/`，不应提交到仓库。

[快照配置](source-contract.md) · [模型配置](model-probe.md) · [空间管理](super-admin-upgrade.md)
