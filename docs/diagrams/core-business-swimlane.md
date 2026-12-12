# 业务流程泳道图

[查看流程图](core-business-swimlane.html)。图中分开呈现产品负责人、技术负责人、超级管理员、来源系统与反馈工作台承担的工作。

## 节点与依据

| 图中内容 | 当前实现 / 规格依据 |
| --- | --- |
| 三角色与职责边界 | [身份契约](../../shared/identity.ts)、[PRD](../../PRD.md)、[运行说明](../mvp-running.md) |
| 权限前置、跨空间只读与责任交接 | [请求权限](../../server/app.ts)、[平台管理](../../server/platform.ts)、[责任交接](../../server/transfer.ts) |
| 来源快照与接入 | [来源读取](../../server/source.ts)、[反馈服务](../../server/feedback.ts)、[来源契约](../source-contract.md) |
| 诉求分诊与主题归因 | [反馈治理](../../server/governance.ts)、[问题主题](../../server/themes.ts) |
| 改进需求、计划与本人实施 | [改进服务](../../server/improvements.ts)、[验证服务](../../server/verification.ts) |
| 改进验证与主题验证 | [验证服务](../../server/verification.ts) |
| 当前反馈有效结果与失效（并入人工诉求卡展示） | [结果服务](../../server/outcomes.ts)、[证据有效性](../../server/evidence.ts)、[来源证据](../../server/source-evidence.ts)、[人工诉求处理](../../src/GovernancePanel.tsx) |
| 可选 AI 建议与人工确认 | [分析服务](../../server/analysis.ts)、[反馈治理](../../server/governance.ts) |
