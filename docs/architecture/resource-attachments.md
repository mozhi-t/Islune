# Resource 与 Attachment 服务

`CoreServices::request(caller, operation, payload)` 只接受宿主已经验证的 caller 身份。主 Tauri IPC 必须限制主窗口，WASM host 必须把调用者绑定到自身插件，不能转发原始主窗口 IPC。第三方 host 仅开放资源 query/create、按自身身份读取附件和有界字节导入，不开放 `attachments.import` 本地路径、通知中心或全局数据诊断。

资源 query/create 使用数据库已有声明式 Resource API，校验源/目标插件状态、用户授权、导出的资源动作及允许字段。插件不获得连接或物理表名。

想法转换调用 `resources.convert`：

```json
{
  "source": { "pluginId": "official.fragments", "resourceType": "items", "resourceId": "idea-id" },
  "target": "note"
}
```

`target` 支持 `note/task/whiteboard`；白板可传 `targetId` 添加到现有白板。Core 在一个 SQLite 事务内检查权限、创建目标资源、写资源引用、标记源想法 converted，并写全部业务同步日志。`converted_to` 按目标类型记录引用，重复转换相同目标返回既有引用。

附件导入上限 256 MiB，流式 SHA256 后按 `<hash前两位>/<hash>` 不可变存储；每个插件拥有独立附件元数据，重复内容共享文件。导入临时文件存入 cache，避免同步/备份扫描到未完成内容。读取限制 20 MiB data URL，校验所有者、插件权限、真实路径与摘要。MIME 由文件头识别，HTML/SVG 等内容以 application/octet-stream 返回。删除仅标记元数据，不提前回收可能被同步历史或备份引用的内容。

`data.info` 返回数据库位置、大小、附件数量与空间，`data.integrity` 执行 SQLite integrity_check 与 foreign_key_check。此诊断能力仅供主应用设置页。

## 遗留附件清理

设置页通过主窗口专用 `attachment_cleanup({ dryRun?: boolean })` 先预览，再手动执行。默认 `dryRun=true`，后端每次重新计算候选，不信任上次预览。`SyncService::cleanup_orphan_attachments` 与同步、备份和恢复共用 `operation_gate`，并在全程持有数据库连接锁；附件导入仅流式写 cache 阶段不加此锁，最终内容发布与元数据提交持有同一数据库锁，避免出现扫描和导入之间的删除窗口。

保护集合包含 `core_attachments` 的所有路径（包括 `deleted_at` 墓碑）以及 `core_sync_attachment_state`。应用 `data/pre-restore-*.db` 安全快照、`backups/` 内的普通 SQLite 文件也读取相同保护集合；读取前拒绝符号链接、Windows junction/reparse point、未知路径、SQLite WAL/journal、损坏数据库、视图或触发器。SQLite 仅打开从目录 capability 复制出的临时文件，不按备份记录直接打开原生路径。保留快照最多 1000 份、单份最多 2 GiB；超限或任何不确定性均停止清理，且发生在删除前。已登记但位于允许目录外或缺失的原始 SQLite 备份同样阻止清理。`.islune-backup`/`.enc` 加密归档已包含全部附件字节，不依赖当前附件目录，不受清理影响。

只考虑 `attachments/<两位小写十六进制>/<64位小写SHA256>` 普通文件，分片必须匹配摘要前缀；年龄不足 7 天、修改时间未知/在未来、名称异常、链接、超过导入上限 256 MiB 或内容摘要不匹配的文件均保留。已受保护文件不读取或重新哈希。只删除未受保护且超过保护期、内容与命名摘要一致的文件，不删除目录、业务元数据、回收站、同步对象或任何备份。目录 capability 限制全部扫描和删除范围。手动清理因此主要回收失败导入/下载遗留的文件，不推断某个附件是否被当前文档引用，也不承担业务附件生命周期管理。

Windows 的存储根目录与子目录均以不跟随 reparse point 的句柄打开，并在清理期间拒绝共享删除权限，防止替换已验证父目录；候选及快照文件读取期间也禁止并发写入/替换。Unix 使用目录 capability 限制后续相对路径访问，但根目录从元数据检查到打开之间仍依赖本机用户不并发替换应用数据目录，不宣称抵抗同一操作系统用户的主动目录竞态攻击。
