# 听谏 · Tingjian

一个可自托管的客户反馈工作台。用户的一句话里可能藏着几个问题。听谏把每项诉求连回原文，再跟踪谁接手了改进、交付是否通过验收，以及用户的问题有没有解决。

**[在线体验 · 产品负责人 ↗](https://felixlyfe.github.io/tingjian-public/)**　无需登录。打开右上角的 **演示指南**，可以直接跳到反馈复核、代码溯源、交付验收或原文追溯。

在线版使用合成反馈和预设 AI 建议。修改仅保存在当前标签页，点 **重置演示** 可恢复初始数据。请勿输入真实客户信息。

**React 19 · TypeScript · Fastify · PostgreSQL · Drizzle ORM · Zod**

![收件箱中，离线编辑的反馈被拆成两项建议，紫色高亮标出各自的原文依据](docs/screenshots/inbox.png)

## 问题归因与代码溯源

为什么断网时编辑的内容会丢失？从 **演示指南 → 追溯离线草稿丢失的原因 → 开始分析** 进入。示例应用的 `saveDraft` 在断网时直接返回。复核单会展示对应文件、行号、代码原文、改动建议和回归方法。还可用 `demo-005` 检查 PDF 表格被截断的原因。

![听谏复核单展示离线保存路径、高亮依据和回归建议](docs/screenshots/trace.png)

在线版只分析内置的[合成代码](shared/trace-sample.ts)。本地演示可以切换为技术负责人，在收件箱的 **待研发复核** 中确认或退回。自托管服务支持[按空间接入业务 Git 仓库](docs/mvp-running.md#业务代码仓库)。

## 本地演示

使用 Node.js 24 和 npm，以普通用户身份运行。下方命令会启动完整的本地服务，支持切换角色。仅需构建 GitHub Pages 静态演示时，安装依赖后运行 `npm run build:pages`，产物位于 `dist/pages/`。

```sh
npm ci
npm run demo
```

打开终端里以 `/#demo` 结尾的本机地址。选择 **产品负责人**，点击 **进入演示**。已有 9 条合成反馈、3 个问题主题和 3 个不同阶段的改进项，无需准备数据库或 API Key。

### 从一句反馈到一次验收

1. **看 AI 从哪里得出建议。** 打开 `demo-001`。用户在地铁上丢失了会议纪要，同时希望看到重连后的同步进度。点击紫色原文定位建议，点击建议下的引文回到原文。
2. **试一次人工复核。** 在第一项建议旁点击 **确认**，把描述改为“离线编辑时自动在本地保存草稿”，选 `P1` 和产品负责人，点击 **确认采纳**。记录进入 **待归因**，另一项建议仍然可单独处理。
3. **追溯一次交付。** 在 **改进项** 里打开“优先加载缩略图”，查看版本、交付证据与验证安排。点击 **查看关联主题**，再从“关联诉求”回到 `demo-009`，核对用户最初遇到的弱网问题。

| 切换角色 | 可以尝试的操作 |
| --- | --- |
| 产品负责人 | 发起代码分析并提交研发复核，核对建议，给诉求关联主题，接受改进验证安排 |
| 技术负责人 | 查看待复核的代码依据、确认或退回，打开“支持批量归档文档”确认计划，或在“保留冲突副本”提交交付证据 |
| 超级管理员 | 查看成员授权，预览权限变更涉及的在途责任，业务内容只读 |

退出登录即可重新选择角色。桌面端用 `J` / `K` 浏览反馈，`/` 搜索，`⌘ K` 或 `Ctrl K` 快速前往，`?` 打开使用指南。

<details>
<summary>查看角色入口、问题主题、交付验收和手机复核界面</summary>

![选择演示角色](docs/screenshots/login.png)

![从问题主题追溯到关联诉求](docs/screenshots/theme.png)

![交付进度与验证记录](docs/screenshots/improvements.png)

<p align="center">
  <img src="docs/screenshots/list-mobile.png" alt="手机端反馈列表" width="36%" />
  <img src="docs/screenshots/confirm-mobile.png" alt="手机端对照原文修改并分派诉求" width="36%" />
</p>

</details>

本地演示使用[合成样例与预设建议](shared/demo.json)。模拟服务通过 SSE 返回数据，应用执行结构校验、原文引用检查和人工确认，演示结果不能用于评价模型效果。免密入口仅由[本机演示脚本](scripts/demo-workspace.mjs)注册。按 `Ctrl+C` 退出后，临时 PostgreSQL 数据随之清除。需要保留数据时请按[持久化运行说明](docs/mvp-running.md)配置。

## 关键实现

| 场景 | 处理方式 | 代码与测试 |
| --- | --- | --- |
| 反馈需要研发定位 | 固定 Git 提交并逐行核对引用，提交和复核时检查仓库版本与反馈修订 | [仓库读取](server/trace-repository.ts) · [代码分析](shared/trace-analysis.ts) · [复核流程测试](tests/trace.test.ts) |
| 模型返回半段 JSON，或引用了原文中不存在的句子 | 服务端检查流结束标记、返回结构和引用片段。分析失败后仍可手工录入诉求 | [传输](server/ai-service.ts) · [校验测试](tests/analysis.test.ts) |
| 多个页面同时打开一条反馈 | 在 PostgreSQL 事务中登记任务和空间租约，复用同一修订的分析结果。等待模型时释放连接，写回前复核权限和版本 | [任务协调](server/analysis.ts) · [并发测试](tests/automatic-analysis.test.ts) |
| 后台刷新时用户正在改表单 | 保留编辑开始时的版本，复用同次提交的操作标识，取消失效请求。来源撤回时清理相关草稿 | [草稿管理](src/lib/workflow-draft.ts) · [浏览器测试](tests/browser/draft-save-races.spec.ts) |
| 改进已交付，用户问题是否解决仍待观察 | 分开记录交付验收和主题验证。来源更正或清除后重新检查相关证据 | [效果判定](server/outcomes.ts) · [双角色流程测试](tests/browser/day-three.spec.ts) |

## 接入与验证

- [持久化运行与开发](docs/mvp-running.md)介绍本地数据库、独立测试库和自有 PostgreSQL 的配置方式。
- [反馈来源](docs/source-contract.md)支持合成数据和预脱敏 JSON 快照。请在导入前移除个人信息。仓库不包含业务系统凭据或实时接入配置。
- [可选模型服务](docs/model-probe.md)支持 Chat Completions 的 SSE 与 JSON 响应。持久化运行时默认关闭模型调用。
- 配好独立测试库后运行 `npm run check`，再用 `npm run check:release` 验证服务和数据库重启。浏览器回归步骤见[测试说明](docs/mvp-running.md#开发与测试)。

[交互设计](DESIGN.md) · [产品流程](PRD.md) · [技术架构](docs/mvp-architecture.md) · [角色与空间](docs/super-admin-upgrade.md) · [业务泳道与代码索引](docs/diagrams/core-business-swimlane.md)
