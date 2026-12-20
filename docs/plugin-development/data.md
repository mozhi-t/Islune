# 插件数据与事务

本页适用于支持组合查询和事务的新版宿主。发布使用新声明的插件时，最低宿主版本要指向包含这些能力的正式版本。旧宿主可能拒绝包含新字段的 Schema。

## 选择调用入口

WASM 入口通过 `createPluginContext()` 同步调用。独立插件窗口通过 `@islune/plugin-sdk` 的 `web` 异步调用。窗口可以使用 database、storage、settings、resources、events 和 scheduler，或用 `invokePlugin` 调用自身的 WASM 导出。宿主根据已绑定的实例或窗口确定调用者，逐次检查插件启用状态和权限。

在 manifest.json 申请 `storage.own`，在 database/schema.json 声明逻辑表。下面的示例为图书借阅插件保存书名、借还状态和到期日。通知还需要 `notifications.send`。

```json
{
  "schemaVersion": 1,
  "tables": [
    {
      "name": "loans",
      "columns": [
        { "name": "book", "type": "TEXT" },
        { "name": "due", "type": "TEXT" },
        { "name": "returned", "type": "INTEGER", "default": 0, "notNull": true },
        { "name": "lead", "type": "INTEGER", "default": 1 }
      ],
      "search": { "title": "book", "fields": [] },
      "notification": {
        "at": "due",
        "localTime": "10:00",
        "advance": "lead",
        "unitMinutes": 1440,
        "filter": { "returned": [0] },
        "title": "请按时归还图书",
        "body": "book"
      },
      "beforeUpdate": {
        "into": "audit",
        "fields": { "loan_id": "id", "old_due": "due" }
      }
    },
    {
      "name": "audit",
      "columns": [
        { "name": "loan_id", "type": "TEXT" },
        { "name": "old_due", "type": "TEXT" }
      ],
      "search": {}
    }
  ]
}
```

## 设置页操作

在 manifest.json 的 `entrypoints.actions` 中声明并导出 WASM 函数，例如 `refresh`。在 settings.json 的分组中添加操作按钮。

```json
{ "type": "action", "key": "refresh", "label": "刷新借阅记录", "action": "invoke.refresh" }
```

桌面端插件管理页会在用户保存设置并点击执行后调用该入口，参数为空对象。插件可以通过 `context.settings.get` 读取已保存的值。入口仍受插件自身授权约束，宿主不会把正在编辑的草稿传给它。CLI 和安装器都检查入口声明。

如需恢复一组设置的初始值，声明 `{"type":"action","key":"resetView","label":"恢复视图","action":"reset.view"}`。它只重置当前插件键名以 `view.` 开头的已声明值，可跨多个设置分组，不影响 `viewer.` 等其他前缀。至少要有一个匹配的值。重置只修改草稿，保存后才生效。

## 查询和写入

```ts
import { web } from '@islune/plugin-sdk';

const rows = await web.database.select<{ id: string; version: number }>({
  table: 'loans',
  fields: ['id', 'version'],
  where: { returned: 0 },
  conditions: [{ field: 'due', op: 'lte', value: '2030-01-31' }],
  orderBy: ['updated_at', 'version'],
  descending: true,
  limit: 50,
});

if (rows.length) {
  const { id, version } = rows[0];
  await web.database.transaction([
    { operation: 'check', table: 'loans', id, expectedVersion: version },
    { operation: 'update', table: 'loans', id, values: { returned: 1 } },
  ]);
}
```

- `fields` 控制返回列，`ids` 限定 1 至 1000 个 ID。条件按 AND 组合，支持 lt、lte、gt、gte 和 ne。字段必须属于本表。
- 分页时把排序字段和 ID 放在返回列里。按 ID 排序时传 `after: { id }`，单列另传 `value`，多列按顺序传 `value: [updated_at, version]`。游标要求排序字段非空，宿主使用 ID 区分同值记录。不能同时指定非零 offset。
- 事务按顺序执行 1 至 128 个 check、insert、update、delete、restore 或资源写入操作。check 检查未删除记录的版本。其余操作返回写入后的 ID 和版本，支持提前生成 ID 关联不同表。没有嵌套事务或跨插件 SQL。任一步失败时同步日志、搜索索引和数据一起回滚。
- 请求与响应分别受 256 KiB 桥接上限约束，WASM SDK 还会预检请求字符串长度。事务回执限制为 128 KiB。批量读取时只选择需要的列。遇到 VERSION_CONFLICT 时重新加载并比较，避免直接覆盖。
- `database.count` 支持 where 和 deletedOnly。单条 update、delete、restore 可传 expectedVersion。

## 跨插件事务

调用者需要 `storage.own` 和 `resources.write`。目标插件须启用、保留存储授权并在 `contributes.resources` 中公开相应操作。目标插件的表名由它自己的声明解析。示例中的书架提供者公开了 `{"id":"shelf","type":"shelves","name":"书架","table":"shelves","actions":["create","append"],"appendFields":["entries"]}`。

```ts
await web.database.transaction([
  { operation: 'check', table: 'requests', id: requestId, expectedVersion: version },
  {
    operation: 'appendResource',
    provider: 'org.example.library',
    resource: 'shelves',
    id: shelfId,
    field: 'entries',
    value: { bookId },
    linkFrom: { resource: 'requests', id: requestId },
  },
  { operation: 'update', table: 'requests', id: requestId, values: { handled: 1 } },
]);
```

- `createResource` 接收 provider、resource 和 values。可预先生成 ID，在同一事务内写入自己的引用。
- `appendResource` 只向明确列出的 JSON 数组末尾追加一个值，可传目标记录的 expectedVersion。没有覆盖或读取目标任意字段的权限。
- 两种操作都可传 `linkFrom`，来源必须是本插件已公开 read 且存在的资源。来源关联、同步日志和业务数据一起提交或回滚。两种操作都仅返回 ID 与版本号。

## 声明的执行时机

- 修改表定义时递增 schemaVersion。仅在新版本能直接接收旧数据时声明 syncFrom。宿主不会隐式删除旧表和列。
- `search` 指定标题和正文列，空对象关闭索引。升级时改变声明会重建该表的搜索内容。未声明的表沿用旧版默认规则。
- `beforeUpdate` 将更新前的记录映射到本插件的另一张表，左侧是目标字段。写入随原事务提交。可用 `setting` 指定布尔开关，显式为 false 时暂停。同步重放不会再次生成副本。
- `notification` 支持带时区的时间戳和本地日期。仅日期值使用 localTime，默认午夜。filter 中每个字段需命中自身的候选值之一。advance 是提前量字段，乘以 unitMinutes 后限制在 0 至 365 天之间。停用插件或撤销授权会停止生成提醒。
- 需要回收站时增加可空 TEXT 列 purged_at 和 trash_expires_at，声明 `"retention": {"days": 30, "setting": "keepDays", "tombstone": true, "preserve": ["external_id"]}`。preserve 只能指定表内已有的业务列。删除时记录过期时间，修改设置不会追溯更改已写入的期限。过期后按默认值清空业务列，保留同步标记及指定列。若选择不保留标记，省略 preserve，过期后本地移除记录。
