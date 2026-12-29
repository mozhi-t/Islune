# Islune Sync Core

[Islune Sync Core](../../apps/desktop/src-tauri/src/sync_core/mod.rs) 是桌面端和 Android 共用的 Rust 模块。每个工作区有一个 `SyncCore` 实例，与宿主共享 `Arc<Database>`。桌面端通过 [Tauri 命令](../../apps/desktop/src-tauri/src/commands/sync.rs) 调用它，负责窗口事件、退出保护和重启。同步流程、存储源选择和凭据访问由核心负责。

```mermaid
flowchart TD
  Host[主程序与定时任务] --> Core[Islune Sync Core]
  Core --> Changes[增量日志与冲突]
  Core --> Files[附件与插件文件]
  Core --> Archive[快照与备份]
  Core --> Recovery[加密与恢复]
  Core --> Pairing[克隆同步配置]
  Changes <--> DB[(工作区数据库)]
  Changes --> Primary[已选主存储源]
  Files --> Primary
  Archive --> Primary
  Recovery --> Primary
  Pairing --> Primary
  Primary --> Provider[StorageProvider]
  Provider --> S3[S3 适配器]
  S3 --> Services[S4 / R2 / OSS / MinIO 等]
```

## 宿主接口

| 操作                             | SyncCore 入口                                                                                                                                                                          |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 查看状态、编辑主源、验证、移除   | `status`、`configure_storage_source`、`verify_storage`、`delete_storage_source`                                                                                                        |
| 手动同步、定时调度               | `sync_now`、`run_scheduled`                                                                                                                                                            |
| 冲突处理                         | `conflicts`、`resolve_conflict`                                                                                                                                                        |
| 文件处理                         | `download_plugin_folder`、`cleanup_orphan_attachments`                                                                                                                                 |
| 备份与恢复                       | `update_backup_schedule`、`backup_now`、`list_backups`、`list_remote_backups`、`export_backup`、`restore_backup`                                                                       |
| [桌面端克隆同步配置](pairing.md) | `create_share`、`Share`、`Join`、`Verified`、`cleanup_expired_pairings`                                                                                                                |
| 根秘钥与保护口令                 | `export_root_key`、`export_recovery_key`、`import_recovery_key`、`set_recovery_passphrase`、`verify_passphrase`、`update_passphrase`、`set_cloud_key_backup`、`unlock_with_passphrase` |

数据库在业务写入的同一事务内记录变更，并负责原子应用远端变更和[解决冲突](conflicts.md)。每轮同步按设备交换加密日志，连续接收的旧操作可归档。服务级互斥防止同步、配置、备份和恢复重叠。同步、本地备份和云端备份分别退避。主源不可用时，待上传记录保留，本地备份、导出和恢复仍可用。

## 存储源和兼容性

`SyncConfig.primary` 是唯一的同步依据。[StorageSource](../../apps/desktop/src-tauri/src/sync_core/sources.rs) 持有标识、名称、前缀、启用和验证状态以及 `ProviderConfig`。只有验证通过且启用的主源可供常规同步使用。首次验证、首次同步和设置保护口令有单独的受控入口。解锁前读取恢复信息时使用临时凭据，仍通过相同的协议分派创建客户端。解锁成功后，`bind_recovered_source` 将实际发现的前缀和连接信息绑定到当前工作区，保留主源标识、辅助源及备份计划。

现有客户端仍使用 `sync.preferences` 中的平铺字段。`provider` 为 `s3` 时，`endpoint`、`region`、`bucket` 和 `pathStyle` 交给 S3 适配器。缺少 `provider` 的旧配置按 S3 解析。显式指定未知协议时停用云同步，打开工作区不会覆盖原配置。厂商预设只负责填写 S3 连接参数。运行时的 `sync/` 目录、远端对象路径和加密格式不变，已有自定义前缀继续使用。

现有单源使用保留的空 UUID 和 `s3-credentials:<vault>` 凭据槽。新源由 `StorageSource::new` 生成 UUID，凭据按协议、Vault 和源 ID 隔离。根秘钥和凭据由设备安全存储提供。配置事务或迁移任务写入失败时恢复之前的凭据。第三方插件无法取得根秘钥、原始数据库或存储客户端。

### 多源扩展点

当前设置页只编辑主源。`secondary_sources` 预留多个带用途的辅助源，`Standby` 和 `DisasterRecovery` 只记录用途，不启动复制、容灾或自动切换。旧设置页保存时保留辅助源，删除主源不会提升其他源。

后续管理界面可以在配置草稿中加入 `SecondarySource`，调用 `SyncConfig::select_primary(id)` 选择主源，再交给 `SyncCore::configure` 保存。选择前校验源 ID 唯一性、路径和连接参数。切换后原主源转入待用状态，新源必须重新验证。切换源 ID、远端位置或对象前缀会在写入设置的同一事务中清除远端游标、清单缓存和云备份时间，保留本地记录、待上传变更和本地备份。只更换凭据、区域或寻址方式需要重新验证，保留原命名空间的游标。

下面演示如何在配置草稿中登记备用源并选择它。实际管理界面应当在用户明确选择后才调用 `select_primary`。保存时没有提供新凭据，核心只会查找该源自身的凭据。

```rust
use islune_core::core::sync_core::{
    ConfigureSync, ProviderConfig, S3Config, SecondaryPurpose, SecondarySource, StorageSource,
};

let mut draft = sync.status()?.config;
let source = StorageSource::new(ProviderConfig::S3(S3Config {
    bucket: "example-secondary".into(),
    ..S3Config::default()
}));
let id = source.id;
draft.secondary_sources.push(SecondarySource {
    source,
    purpose: SecondaryPurpose::Standby,
});
draft.select_primary(id)?;
sync.configure(ConfigureSync::settings(draft))?;
```

[回归测试](../../apps/desktop/src-tauri/src/sync_core/tests/sources.rs) 覆盖主源切换、旧配置和凭据兼容、切换失败回滚及恢复路径隔离。

## 新增存储协议

1. 在 [provider/](../../apps/desktop/src-tauri/src/sync_core/provider/mod.rs) 中实现 `StorageProvider`。对象键相对于存储根目录，适配器只处理字节、文件和版本标识。确保下载限额、分页、按键排序、排他起点和目录列举符合[同步协议](protocol.md)。
2. 给 [ProviderConfig](../../apps/desktop/src-tauri/src/sync_core/provider/config.rs) 增加协议变体及专属配置，定义位置比较、配置校验、凭据编码、客户端创建、恢复发布标识和错误分类。扩展请求中的临时凭据字段时，同步更新解锁入口。厂商兼容 S3 时只需增加相应的[连接预设](provider-validation.md)。
3. 保证条件创建和按版本更新是原子操作。插件目录发生并发更新时保留对方数据，下一轮重新比较。无法实现条件写入时返回错误，禁止退化为无条件覆盖。错误和日志不得携带凭据、请求头或签名 URL。
4. 补充隔离测试，覆盖主源路由、并发写、断网重试、首次同步、冲突、附件、插件文件及备份恢复。S3 适配器的验证命令见[验证矩阵](provider-validation.md)。

目前只实现了 S3 兼容协议。适配器使用 AWS Rust SDK，支持 ListObjectsV2、ETag 条件读写和大文件分片上传。日志、附件、插件专属文件与备份均在上传前认证加密。更多细节见[加密与恢复](encryption.md)及[备份格式](backup.md)。
