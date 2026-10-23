# 同步与备份

`SyncService` 是 Rust Core 服务，使用同一个 `Arc<Database>`。未配置对象存储时，本地数据库、加密备份导出与恢复仍能工作。S3 账号信息和 Vault 数据密钥保存在系统 keyring；不存在明文凭据降级路径。系统凭据服务不可用时，明确返回错误。

同步与备份是独立操作：同步交换每设备不可变日志，备份通过 SQLite Online Backup API 获取一致性快照，绝不在设备间直接覆盖数据库文件。

服务提供 `status/configure/test_connection/sync_now/backup_now/list_backups/list_remote_backups/restore_backup/export_backup/export_recovery_key/import_recovery_key`。宿主每分钟调用 `run_scheduled`，根据配置的同步间隔与备份间隔触发操作；失败保留本地待上传队列，下轮重试。服务级互斥防止两个同步、恢复或备份同时运行。

运行时文件位于应用数据目录的 `sync/`、`backups/` 和 `attachments/`，不进入 Git。日志、附件与备份均在上传前认证加密。第三方插件不能访问此服务的密钥、原始数据库或 S3 客户端。

兼容基础仅依赖 GET/PUT/LIST/DELETE，备份大对象额外使用 multipart；不依赖远端条件写入、版本控制、共享锁或全局可变索引。七牛使用区域匹配的 S3 endpoint 和控制台显示的 **S3 空间名**。SDK 设置 `WhenRequired` checksum，并始终使用应用层 AEAD 与摘要检查。

## 验证状态

Rust 单元测试包含真实加解密、错误口令/密钥、文件损坏、加密备份恢复、设备 ID 更新、双数据库幂等及冲突保留。`minio_two_device_encrypted_sync_and_remote_backup_restore` 是真实集成测试，默认忽略，需自行启动本地 MinIO 并配置测试环境变量。当前环境缺少 MSVC `link.exe`，完整 Rust 编译/运行结果应以主项目 PROGRESS 为准，不能把已编写测试等同于已通过测试。

第一版不自动删除增量日志与 Tombstone，不声称支持任意 S3 兼容服务。长时间离线设备和跨插件未知 Schema 的原始变更会保留。附件同路径内容冲突停止覆盖并提示错误。
