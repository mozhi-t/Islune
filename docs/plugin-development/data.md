# 插件数据与事务

本页适用于支持组合查询和事务的新版宿主。发布使用新声明的插件时，最低宿主版本要指向包含这些能力的正式版本。旧宿主可能拒绝包含新字段的 Schema。

## 选择调用入口

WASM 入口通过 `createPluginContext()` 同步调用。独立插件窗口通过 `@islune/plugin-sdk` 的 `web` 异步调用。窗口可以使用 database、storage、pluginData、settings、resources、events 和 scheduler，或用 `invokePlugin` 调用自身的 WASM 导出。宿主根据已绑定的实例或窗口确定调用者，逐次检查插件启用状态和权限。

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

## 专属数据文件夹

图像、文档和其他二进制内容可放在专属文件夹。插件在 `manifest.json` 中声明 `storage.own`，由用户授予访问权限。`createPluginContext().pluginData` 是同步接口，`web.pluginData` 是异步接口。两者使用相同的方法和参数。宿主根据插件身份定位文件夹，插件只能看到自己的相对路径，拿不到设备路径或对象存储凭据。

```typescript
import { web } from '@islune/plugin-sdk';

const files = web.pluginData;
await files.ensure();
await files.write('images/cover.bin', 'AAH/');
const page = await files.list('images');
const chunk = await files.read('images/cover.bin', { offset: 0, length: 3 });
```

- `ensure()` 首次创建时返回 `created: true`，宿主提示用户。重复调用保留已有内容。`status()` 只查询状态。
- `mkdir(path)` 可创建多级目录。`list(path, { offset, limit })` 只列直接子项，根目录用空字符串。每项包含 `path`、`directory`、`size`，目录大小记为 0。默认每页 100 项，最多 200 项，`nextOffset` 为 `null` 表示结束。
- `read(path, { offset, length })` 按字节偏移读取，返回 `{ base64, size, eof }`。`size` 是文件总字节数。每次最多读写 64 KiB 原始字节，分块分别编码为标准 Base64。空文件使用空字符串。
- `write(path, base64, { more, writeId })` 自动创建父目录。分块写入时，除最后一块外都传 `more: true`，从第二块起传入上一块返回的 `writeId` 和相同的路径。最后一块成功后原子替换目标文件。中途放弃时调用 `cancelWrite(writeId)`。最多同时保留 4 个写入会话，5 分钟无操作会过期。长任务需分批执行，遵守[调用频率和执行时间限制](permissions.md)。
- `remove(path)` 仅删除文件或空目录。路径用 `/` 分隔，UTF-8 长度上限 240 字节。绝对路径、父级跳转、系统保留名称、链接和特殊文件均不可用。单文件最大 64 GiB，每个同步目录清单最多 10 万项，包含目录和删除标记。请避免只靠大小写区分文件名。

### 申请同步和按需下载

只有用户在宿主中同意同步，本机文件才会上传。插件可在用户需要同步时按下例申请。不要循环请求或自行展示授权成功提示。

```typescript
const status = await web.pluginData.requestSync();
if (status.sync === 'pending') {
  // 主程序正在征询用户，稍后用 status() 刷新界面。
}
```

`sync` 表示本机的发布授权，依次可为 `local`（尚未申请）、`pending`（等待确认）、`enabled`（已允许）、`denied`（已拒绝）和 `paused`（已暂停）。用户同意后，文件随下一轮同步上传。`disableSync()` 暂停同步并保留已有文件。拒绝或暂停后，重复申请不会再次弹窗，用户可在插件权限页重新开启。

在新设备上，`remote` 表示本机已收到云端清单。`downloadAll` 为 `true` 时自动下载文件，为 `false` 时先创建空目录，为 `null` 时尚未发现清单或仍在等待用户决定。详见 [Manifest 预设](manifest.md#专属数据文件夹)。接收数据不会自动授予上传权限。

```typescript
const state = await web.pluginData.status();
if (state.remote && state.downloadAll === false) {
  const { entries } = await web.pluginData.listRemote('images');
  const file = entries.find((entry) => !entry.directory);
  if (file) await web.pluginData.requestDownload(file.path);
}
```

`listRemote` 按照 `list` 的分页规则读取已同步的云端清单。`requestDownload` 将单个文件加入下一轮同步，成功排队后返回 `null`。文件落地后用 `list` 和 `read` 访问。未下载的文件不会被当作已删除。

按需下载模式下，调用 `evict(path)` 可以释放已同步且没有本机修改的文件副本，保留云端文件。需要时再次调用 `requestDownload(path)`。已获上传授权时，调用 `remove` 删除已同步的文件会向其他设备传播删除。文件独立于数据库事务，请自行处理两者的写入顺序和失败恢复。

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

- 修改表定义时递增 `schemaVersion`，按[数据迁移指南](migrations.md)声明重命名、转换和废弃步骤。用 `syncFrom` 声明经过验证的最早记录版本。
- `search` 指定标题和正文列，空对象关闭索引。升级时改变声明会重建该表的搜索内容。未声明的表不自动索引。
- `beforeUpdate` 将更新前的记录映射到本插件的另一张表，左侧是目标字段。写入随原事务提交。可用 `setting` 指定布尔开关，显式为 false 时暂停。同步重放不会再次生成副本。
- `notification` 支持带时区的时间戳和本地日期。仅日期值使用 localTime，默认午夜。filter 中每个字段需命中自身的候选值之一。advance 是提前量字段，乘以 unitMinutes 后限制在 0 至 365 天之间。停用插件或撤销授权会停止生成提醒。
- 需要回收站时增加可空 TEXT 列 purged_at 和 trash_expires_at，声明 `"retention": {"days": 30, "setting": "keepDays", "tombstone": true, "preserve": ["external_id"]}`。preserve 只能指定表内已有的业务列。删除时记录过期时间，修改设置不会追溯更改已写入的期限。过期后按默认值清空业务列，保留同步标记及指定列。若选择不保留标记，省略 preserve，过期后本地移除记录。

## 在插件内执行业务事务

操作需要先读后写、校验状态或更新多张表时，可在插件的 `database/schema.json` 顶层增加 `"procedures": { "returnBook": "return_book" }`。同时递增 `schemaVersion`，在 `src/plugin.d.ts` 的 `main` 模块声明 `export function return_book(): void`，在插件的 WASM 入口导出实现。CLI 构建和宿主安装时都会检查导出。

```ts
import { procedure } from '@islune/plugin-sdk';

export function return_book() {
  procedure<{ payload: { id: string } }>((tx, { payload }) => {
    const [loan] = tx.select('loans', { where: { id: payload.id } });
    if (!loan || loan.returned === 1) throw new Error('借阅记录不存在或已经归还');
    tx.write([
      {
        operation: 'update',
        table: 'loans',
        id: payload.id,
        expectedVersion: Number(loan.version),
        values: { returned: 1 },
      },
    ]);
    return { id: payload.id };
  });
}
```

独立窗口通过 `await web.database.procedure('returnBook', { id })` 调用。普通 WASM 入口通过 `createPluginContext().database.procedure('returnBook', { id })` 调用。入口收到 `{ action, payload }`。调用者只能选择已声明的操作名，不能指定 WASM 导出名、其他插件或 SQL。

宿主在同一个 SQLite 写事务中运行插件。插件抛错、超时或宿主拒绝操作时，数据、搜索索引和同步日志一起回滚。事务回调必须同步完成，不能调用普通插件上下文、网络、文件、窗口或另一个插件。每次执行都有燃料、内存和调用次数上限。长任务应使用分页、小批次和进度标记。

| 声明位置                        | 调用时机及约定                                                                                                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 表的 `onWrite`                  | 本地增删改、恢复及解决合并冲突时收到 `Change`。返回要写入的字段对象，宿主管理 ID、版本和时间戳。                                                                   |
| 表的 `onIndex`                  | 本地写入或同步应用后收到 `{ table, row }`。可用 `tx.replace` 或 `tx.upsert` 维护声明了 `derived: true` 的表。派生表不能直接写入或被远端记录覆盖。                  |
| 顶层 `migrate`                  | 旧数据升级时收到 `previousVersion`、`version`、`now` 和 `timezone`。回调失败会回滚升级。停用或缺少存储权限时延迟到重新启用并授权后执行。                           |
| 顶层 `maintenance`              | 定期执行，收到 `now`、`timezone` 和是否有通知权限的 `notifications`。可返回 `{ notifications: [{ resource, id, at, title, body, persistent }] }`。各插件独立回滚。 |
| `procedures.upgradeRecord`      | 本地迁移和接收旧同步记录时，以只读模式传入 `payload: { previousVersion, table, row }`，返回业务字段补丁。签名原文保持不变。                                        |
| `procedures.capture`            | 快速收集窗口按启用状态和权限列出目标，传入 `payload: { text }`，插件自行决定如何保存并返回 `{ id }`。                                                              |
| `procedures.recent`             | 命令面板只读查询最近访问。返回包含 `id`、`title` 和可选的 `pageId`、`payload` 的数组。                                                                             |
| `procedures.attachmentMetadata` | 保存附件时只读查询展示名称。根据 `name`、`resourceId`、`mimeType` 和 `date` 返回可选的 `prefix`。                                                                  |

事务内通过 `tx.select` 查询，`tx.scan` 按 ID 分页读取，`tx.setting` 读取本插件设置。用 `tx.local` 和 `tx.merge` 读写本机私有键值，用 `tx.newId`、`tx.hash` 和 `tx.occurrences` 生成标识、计算摘要和展开带时区的重复日期。声明索引时可指定 `unique: true`。

设置文件的 `beforeSave` 指向一个只读操作名。它接收 `{ previous, next }`，需要用户确认时返回 `{ title, description }`。设置操作 `collection.<操作名>` 通过 `{ search, offset }` 读取记录集合，返回 `{ columns, items, hasMore, action, warning }`。每行包含 `id`、首列标题 `title` 和其余各列的 `cells` 数组，单元格可以是字符串、数字或 `{ date }`。确认后同一操作接收 `{ ids }` 并返回 `{ message }`。
