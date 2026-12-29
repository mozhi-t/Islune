# 同步与备份

`SyncService` 是 Rust Core 服务，使用同一个 `Arc<Database>`。未配置对象存储时，本地数据库、加密备份导出与恢复仍能工作。S3 账号信息和 Vault 数据密钥保存在系统 keyring；不存在明文凭据降级路径。系统凭据服务不可用时，明确返回错误。

同步按设备交换增量操作，并将已经连续接收的旧操作归档。备份通过 SQLite Online Backup API 获取独立的一致性快照。

服务提供 `status/configure/test_connection/sync_now/backup_now/list_backups/list_remote_backups/restore_backup/export_backup/export_recovery_key/import_recovery_key`。宿主每分钟调用 `run_scheduled`，根据配置的同步间隔与备份间隔触发操作；失败保留本地待上传队列，下轮重试。服务级互斥防止两个同步、恢复或备份同时运行。

运行时文件位于应用数据目录的 `sync/`、`backups/`、`attachments/` 和 `plugin-data/`，不进入 Git。日志、附件、插件专属文件与备份均在上传前认证加密。第三方插件不能访问此服务的密钥、原始数据库或 S3 客户端。

对象存储需支持 GET/PUT/LIST/DELETE、带 delimiter 和 StartAfter 的 ListObjectsV2，以及 If-None-Match 条件 GET。启用[插件文件同步](protocol.md#插件专属文件)还需支持条件 PUT（`If-Match` 和 `If-None-Match: *`），并返回 ETag。附件目录由各自的发布设备更新，目录写入后需能读回当前版本。备份大对象使用 multipart，恢复口令首次云发布需要条件创建。SDK 设置 `WhenRequired` checksum，内容仍使用应用层 AEAD 与摘要检查。

## 验证状态

Windows 可通过 `scripts/test-sync.ps1` 运行所有本地 MinIO 网络用例。远端行为和兼容性分别记录于 [同步协议](protocol.md) 和 [Provider 验证矩阵](provider-validation.md)。
