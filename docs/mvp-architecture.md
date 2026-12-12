# 技术架构

React 工作台与 Fastify API 同源部署。前后端共享 Zod 契约。PostgreSQL 存储业务记录、修订、成员授权和分析任务。登录会话由各服务进程单独维护。

```mermaid
flowchart LR
  UI["React 工作台"] -->|"HTTP / JSON"| API["Fastify API"]
  Source["合成反馈或预脱敏快照"] --> Sync["字段校验与去重"]
  API --> Sync
  Sync --> DB[("PostgreSQL")]
  API --> Tasks["分析任务与租约"]
  Tasks --> DB
  Tasks -->|"单条反馈正文"| Model["Chat Completions"]
  Model -->|"SSE 或 JSON"| Validate["结构与引用校验"]
  Validate -->|"保存候选建议"| DB
  API -->|"人工确认"| Review["诉求、归因与改进"]
  Review --> DB
```

## 从原文到建议

产品负责人查看详情并停留 500 毫秒后，界面尝试发起分析。服务端在事务内检查权限、反馈修订、空间租约和调用预算，登记任务后返回。浏览器轮询分析状态。等待模型响应期间，任务不占用事务连接。

[模型适配器](../server/ai-service.ts)在服务端拼接分段响应。流结束标记缺失、输出被截断或结构错误时，界面允许人工处理和显式重试。[分析服务](../server/analysis.ts)要求每项引用都是对应原文中的连续片段，写回前还要核对权限、来源状态、修订和任务标识。这些校验不能判断建议是否合理，最终由产品负责人决定。

多实例共享任务记录与空间配额。正在执行的请求仍由接收它的 Node.js 进程负责，进程中断后需等待租约失效并手动重试。

## 从采纳到效果验证

[诉求管理](../server/governance.ts)使用操作标识处理重试，通过版本号拒绝覆盖更新后的记录。前端保留打开表单时的版本。普通轮询更新不会改写输入，权限或证据失效时则撤销相关编辑。

[交付验收和主题验证](../server/verification.ts)分别回答“改动是否按计划交付”和“用户的问题是否改善”。如果反馈被更正、删除或到期，[来源证据处理](../server/source-evidence.ts)会更新相关记录的有效性。

## 运行边界

`npm run demo` 使用 [合成场景](../examples/demo.json) 和[本地模拟服务](../scripts/demo.mjs)。持久化运行默认不开启模型。启用前请阅读[模型配置](model-probe.md)和[来源契约](source-contract.md)。

[本地查看完整架构图与代码索引](diagrams/mvp-architecture.html) · [业务流程与代码索引](diagrams/core-business-swimlane.md)
