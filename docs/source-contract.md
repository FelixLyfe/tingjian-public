# 接入反馈来源

未配置来源时，工作台读取内置合成样例。要试用文件快照，可先使用[示例文件](../examples/feedback-page.json)，再换成相同格式的预脱敏文件。以下配置中的截止时间需要替换为实际允许读取的时间。

```dotenv
SOURCE_MODE=snapshot
SNAPSHOT_FILES=["examples/feedback-page.json"]
SNAPSHOT_PRE_REDACTED=true
SNAPSHOT_ALLOWED_UNTIL=<含时区的 ISO 时间>
```

每个文件是一页 JSON，顶层只接受 `pageInfo` 和 `records` 两个字段。`pageInfo` 提供从 1 开始的页码、页大小、总页数、记录总数及末页标记。`records` 可混合投诉和建议。

| 字段 | 含义 |
| --- | --- |
| recordId | 来源内稳定的字符串标识，最多 120 个字符 |
| kind | `complaint` 或 `suggestion` |
| content | 预脱敏反馈正文 |
| category | 来源提供的分类，可以为空字符串 |
| sourceStatus | 来源处理状态，无状态时传 null |
| occurredAt、updatedAt | 发生和更新时间，均为 Unix 毫秒时间戳 |

请用与用户身份无关的稳定标识作为 `recordId`，在源端去掉姓名、联系方式、账号和可回查的业务链接。导入时会检查标识、正文、来源分类和状态里的常见敏感格式，但无法识别所有个人信息。`SNAPSHOT_PRE_REDACTED` 仅声明已完成预处理。私有快照请放到仓库外或被忽略的 `snapshots/` 目录。

完整分页中的总数、页码和末页标记应一致。部分同步失败时，界面会显示已处理和拒绝的数量；补齐文件后可以重试。缺行不代表删除。文件快照中的实质性更正会记为冲突。来源文件由部署者管理，工作台仅清理自身保存的记录和派生证据。

实时接口需实现服务端 [Source](../server/source.ts) 适配器并接入 `configuredSource()`。只有来源保证修订时间单调时才能声明 `revisionOrder: 'monotonic-time'` 并提交更正或显式删除事件。一个部署的快照或实时适配器绑定初始空间，新增空间需要各自的授权和接入。
