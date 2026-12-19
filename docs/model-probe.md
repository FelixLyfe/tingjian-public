# 可选模型服务

以下配置只用于持久化运行。`npm run demo` 始终连接本地模拟服务。持久化模式下配置模型后，产品负责人查看合成反馈详情会自动触发分析。快照正文还需要有效读取期限与 `MODEL_ALLOW_FEEDBACK=true`。启用前请确认允许发送的字段、服务方留存条件和预算。

在私有配置中设置 `MODEL_BASE_URL`、`MODEL_API_KEY`、`MODEL_ID` 和 `MODEL_TERMS_CONFIRMED=true`。基础地址使用服务方提供的 HTTPS API 前缀，例如 `https://model.example/v1`。服务端会追加 `/chat/completions`。本机回环服务也可使用 HTTP。适配器支持 SSE 和 JSON；通道不支持流式输出时，设置 `MODEL_STREAM=false`。

默认 `local_budget` 模式需要配置最多调用次数、输入与输出的每百万 token 美元单价以及美元预算。由服务方管理额度时，可设 `MODEL_BILLING_MODE=provider_quota`。两种模式的完整配置项见 [.env.example](../.env.example)。

[代码溯源 Agent](mvp-running.md#业务代码仓库)需要对仓库单独设置 `allowModel`，由产品负责人手动发起。每轮调用都会占用相同空间的额度，分析可能发送部分源码和提交历史。代码排查和查看详情时的自动诉求分析分别触发。

## 验证连通性

```sh
npm run model:probe -- synthetic
```

命令使用独立合成短句，输出模型、耗时、状态和用量。探测与应用共用初始空间的调用控制。远程服务的请求费用、字段范围及留存取决于部署者的服务配置。

如已允许发送一条当前反馈的脱敏正文，配置 `MODEL_ALLOW_FEEDBACK=true`，再执行 `npm run model:probe -- feedback <反馈 UUID>`。反馈必须在初始空间内、有有效读取期限，且正文长度不超过 2000 个 UTF-16 单元。读取停止、更正或删除会使进行中的探测失效。

详情页提供可选分析。产品负责人核对摘要、诉求和引用依据后，可采纳、修改或忽略建议。运行失败时仍可继续人工处理。
