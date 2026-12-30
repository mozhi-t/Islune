# 插件数据迁移

每个插件只维护自己的 `database/schema.json`。`tables` 描述安装完成时的结构，`migrations` 描述旧记录怎样到达该结构。宿主在本地升级、恢复备份和接收旧设备记录时复用这些规则。插件拿不到数据库连接，也不能提交 SQL。

## 发布一次变更

1. 将上个发布包的 `database/schema.json` 原样复制到 `database/schema.previous.json` 并纳入版本控制。这个文件仅供开发检查，CLI 打包时排除它。首次发布无需基线。
2. 递增清单和 `package.json` 中的 `version`。使用迁移规则时在清单声明 `"systemVersion": "1.1"` 和 `storage.own`。保持原有 `id` 与 `dbNamespace`。
3. 修改目标表、字段、默认值、索引或策略时递增 `schemaVersion`。已经启用 `migrations` 的包每次只在末尾追加下一步，最后的 `to` 必须等于目标版本。只改索引或默认值也要追加 `"steps": []`。首次从旧协议接入时，可从一次覆盖已发布结构的迁移开始。
4. 用 `syncFrom` 指明支持的最早记录版本。省略时只接收当前版本。只在测试过相应历史记录后扩展范围。它不影响本地已有结构的升级起点。
5. 在插件工作区运行下列命令。没有基线时 CLI 只能做单份声明检查。可用 `--previous-schema <路径>` 单独比对更早版本，路径相对于运行命令的目录。

```powershell
pnpm plugin check-schema plugins/example
pnpm plugin check-schema plugins/example --previous-schema fixtures/v1.json
pnpm plugin build plugins/example
pnpm plugin validate plugins/example
pnpm plugin pack plugins/example
```

`check-schema` 无需编译 WASM。`build`、`validate`、`pack` 复用相同检查，并验证事务入口。编辑器可使用 `@islune/plugin-protocol/database.schema.json`。开发工具可从 `@islune/plugin-protocol` 导入 `parseDatabaseSchema(next, previous)`。SDK 导出 `PluginDatabaseSchema`、`DatabaseMigration`、`MigrationStep` 和 `MigrationExpression` 类型。

## 从 v1 跨到 v3

假设旧设备保存 `code="CN/42"` 和 `quantity="7"`。这是 v1 的基线。

```json
{
  "schemaVersion": 1,
  "tables": [
    {
      "name": "items",
      "columns": [
        { "name": "code", "type": "TEXT" },
        { "name": "quantity", "type": "TEXT" }
      ]
    }
  ]
}
```

v2 将表改名并转换数量，v3 拆分编码、回填空值并替换索引。直接升级时宿主依次执行两个步骤，只创建一次最终结构。全新安装直接创建目标结构，也保留旧表名供同步使用。

```json
{
  "schemaVersion": 3,
  "syncFrom": 1,
  "tables": [
    {
      "name": "stock",
      "columns": [
        { "name": "region", "type": "TEXT" },
        { "name": "sku", "type": "TEXT" },
        { "name": "count", "type": "INTEGER", "notNull": true, "default": 0 }
      ],
      "indexes": [{ "name": "location", "columns": ["region", "sku"] }]
    }
  ],
  "migrations": [
    {
      "to": 2,
      "steps": [
        { "op": "renameTable", "from": "items", "to": "stock" },
        { "op": "renameColumn", "table": "stock", "from": "quantity", "to": "count" },
        {
          "op": "set",
          "table": "stock",
          "column": "count",
          "value": { "kind": "column", "column": "count", "cast": "INTEGER" }
        }
      ]
    },
    {
      "to": 3,
      "steps": [
        {
          "op": "set",
          "table": "stock",
          "column": "count",
          "whenNull": true,
          "value": { "kind": "literal", "value": 0 }
        },
        {
          "op": "set",
          "table": "stock",
          "column": "region",
          "value": { "kind": "split", "column": "code", "separator": "/", "index": 0 }
        },
        {
          "op": "set",
          "table": "stock",
          "column": "sku",
          "value": { "kind": "split", "column": "code", "separator": "/", "index": 1 }
        },
        { "op": "retireColumn", "table": "stock", "column": "code" }
      ]
    }
  ]
}
```

该例的结果是 `region="CN"`、`sku="42"`、`count=7`。如果历史数量是 `"unknown"`，转换失败，整次升级回滚。先在兼容版本中修正业务数据，再重试。修改默认值只影响后续省略该字段的写入，已有的 0、空串或用户选择保持原值。

## 规则与限制

| 操作                           | 用法                                                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------------------ |
| 新表、可空列、带默认值的必填列 | 在目标结构直接声明。跨版本时如有后续步骤依赖中间新增的值，在引入版本用 `set` 显式生成            |
| 索引                           | 在 `indexes` 写最终集合。可增删、修改列顺序或改变 `unique`。新增唯一约束前先处理历史重复值       |
| `renameTable`、`renameColumn`  | 指定 `from` 和 `to`，列操作还要指定 `table`。后续步骤使用变更后的逻辑名称。历史表名不可复用      |
| `set`                          | 指定 `table`、`column` 和 `value`，可设置 `whenNull: true` 仅填充空值或缺失字段                  |
| `retireColumn`、`retireTable`  | 显式废弃旧字段或表。宿主先在私有恢复区保留受影响的原值，再移除活动结构。新插件不能直接查询恢复区 |

`set.value` 可使用以下表达式。

| `kind`     | 参数与效果                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------------- |
| `literal`  | `value` 为 JSON 常量                                                                            |
| `column`   | `column` 复制当前行的字段。可用 `cast` 转为 `TEXT`、`INTEGER`、`REAL` 或 `JSON`，无法转换时失败 |
| `coalesce` | 按 `columns` 顺序取第一个非空值，可提供 `fallback`                                              |
| `concat`   | 按 `columns` 顺序合并文本，`separator` 默认空串。空值按空串处理                                 |
| `split`    | 用非空 `separator` 拆分 `column`，`index` 从 0 开始，超出范围返回空值                           |

同一行内的操作顺序有意义。先复制或拆分，再废弃源字段。若需要保留精度，金额使用整数最小单位，检查浮点舍入和异常字符串。非空约束、目标类型和唯一索引最终由 Core 使用实际数据检查。主键、创建时间、更新时间、删除时间和记录版本由 Core 管理。启用 `retention` 后，`purged_at` 和 `trash_expires_at` 也由宿主管理。清理记录会连同旧表名下对应的迁移归档一起移除，独立备份保留原有内容。

单个声明最多 256 KiB、64 张表、每表 128 个业务字段和 16 个索引。迁移最多 256 个版本步骤组，合计 512 个操作。每个表达式最多读取 32 个字段。避免把大型附件本体写入记录。

## 复杂转换

涉及日期时区、应用文档格式等逻辑时，在 `procedures` 中声明 `"upgradeRecord": "upgrade_record"`，在 `src/plugin.d.ts` 的 `main` 模块声明 `export function upgrade_record(): void`。在 WASM 入口导出实现。

```ts
import { upgradeRecord } from '@islune/plugin-sdk';

export function upgrade_record() {
  upgradeRecord((tx, { previousVersion, table, row }) => {
    if (table !== 'events' || previousVersion >= 2 || row.local_date || !row.starts_at) return null;
    const [time] = tx.occurrences({ start: row.starts_at, timezone: 'Asia/Shanghai' });
    return time ? { local_date: time.date } : null;
  });
}
```

回调收到声明式步骤执行后的业务行，可返回补丁或 `null`。本地升级需要声明 `migrations`，旧同步记录还需满足 `syncFrom`。回调只读，不得改写标识、版本和时间。优先使用记录中已有的信息，保证不同设备和重试得到一致结果。因为回调在结构建成后执行，新增必填列需先通过默认值或声明式步骤满足约束。`onIndex` 可重建从业务行派生的索引表。

跨表合并或拆分可分两次发布。首先同时声明新旧表，在顶层 `migrate` 回调中通过 `tx.select`、`tx.write` 和稳定的目标 ID 分批复制，核对数量并处理删除记录。普通业务写入会产生同步变更，须处理重复执行与跨设备冲突。过渡期保留旧表并继续处理旧设备写入。确认兼容范围后，再发布 `retireTable`。废弃的旧表只保留迟到记录的原文，不会自动推断跨表映射。仍需接收离线设备或支持跳过过渡版时，请继续保留旧表和转换入口。宿主会将废弃表的待合并记录、未决冲突双方及迟到记录保存在私有恢复区，停止提示无法再处理的冲突。归档本身不会生成新的同步操作。

### 跨表合并示例

假定旧版保留 `labels(id, label)`，与上面例子的库存记录使用相同的 ID。v3 增加 `opening_stock` 表，业务列是 `count INTEGER NOT NULL DEFAULT 0` 和可空的 `label TEXT`。在顶层声明 `"migrate": "seed_balances"`，并在 `src/plugin.d.ts` 的 `main` 模块声明 `export function seed_balances(): void`。此例把升级时有效的库存及标签合并成期初记录。

```ts
import { procedure, type MigrationEvent } from '@islune/plugin-sdk';

export function seed_balances() {
  procedure<MigrationEvent>((tx, { previousVersion }) => {
    if (previousVersion >= 3) return;
    let after: { id: string } | undefined;
    for (;;) {
      const rows = tx.select<{ id: string; count: number }>('stock', {
        fields: ['id', 'count'],
        orderBy: 'id',
        after,
        limit: 100,
      });
      if (!rows.length) return;
      const ids = rows.map((row) => row.id);
      const labels = tx.select('labels', { ids, fields: ['id', 'label'], limit: 100 });
      const existing = tx.select('opening_stock', {
        ids,
        includeDeleted: true,
        fields: ['id'],
        limit: 100,
      });
      const seen = new Set(existing.map((row) => row.id));
      const names = new Map(labels.map((row) => [row.id, row.label]));
      tx.write(
        rows
          .filter((row) => !seen.has(row.id))
          .map(({ id, count }) => ({
            operation: 'insert' as const,
            table: 'opening_stock',
            values: { id, count, label: names.get(id) ?? null },
          })),
      );
      after = { id: rows[rows.length - 1].id };
    }
  });
}
```

宿主在结构更新后调用一次 `migrate`，即使跨过多个版本也会传入真实的 `previousVersion`。分批读取不分割事务，任一批失败会撤销本次升级。示例按主键翻页，不覆盖已有记录，也不复活已删除的期初记录。不要为同一条来源记录在每台设备上生成随机目标 ID。

此例生成独立业务记录，设备并发生成的不同期初值仍需用户解决冲突。若目标始终由来源决定，应使用 `derived` 和 `onIndex`，由宿主在本机升级和每次同步时重新生成。新安装不会执行 `migrate`，业务代码应能处理空表。

## 升级前检查

- 分别验证新装、从上一个版本升级、从最早支持版本跨级升级。比较字段类型、顺序、约束、默认值、索引和真实读写结果。
- 覆盖空库、空值、重复键、软删除、已清理的标记、旧设备离线修改、先收到子修订、重复投递和旧备份。
- 关闭插件或撤销存储权限后升级。Core 可执行受约束的结构转换，WASM 回调延迟到重新启用并授权。回调失败时当前事务回滚，待执行标记保留。
- 旧插件或缺失插件不能写入高版本数据。更新、安装或重新授权后，宿主唤醒暂存记录。保留数据卸载会保留表和版本，明确清除数据时另行清理恢复区。
