# Core 服务接口

| 服务                                | 主要职责                                              | 当前接口                                                                                    |
| ----------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Database                            | 唯一 SQLite、Schema、权限、迁移、搜索、版本与同步日志 | dispatch、Resource query/create、Dashboard load/save、Online Backup                         |
| PluginManager                       | 安装检查、授权、启停、运行时、贡献注册                | inspect/install/enable/uninstall/invoke/contributions                                       |
| CoreServices                        | 资源转换、附件、提醒、事件、诊断                      | request(caller,operation,payload) 及后台队列 API                                            |
| [SyncCore](../sync/architecture.md) | 主存储源、增量同步、冲突处理、加密、备份与恢复        | configure/status/sync_now/conflicts/resolve_conflict/backup_now/restore_backup/recovery API |

CoreServices 操作包括 `resources.query/create/convert`、`calendar.complete/schedule`、`attachments.import/create/read/delete`、`notifications.send/list/read/readAll`、`scheduler.schedule/cancel`、`events.subscribe/publish`、`data.info/integrity`。

主窗口 IPC 根据 Tauri capability 访问可信应用命令；第三方 WASM HostBridge 独立验证调用者和操作白名单。HostBridge 的 caller 来自运行实例，不能使用请求内的 pluginId 替代身份。路径式附件导入、全局通知中心和数据诊断不向第三方开放。

后台分工：`due_plugin_jobs` 原子领取定时器/事件回调，由宿主经 PluginManager.invoke 执行并 mark_plugin_job 确认；`due_notifications` 创建通知中心记录并交原生通知插件投递，成功/失败分别确认；`run_scheduled` 根据用户配置执行云同步与备份。

业务复杂写入与变更日志同事务。Fragments 转换创建目标、更新原记录和资源引用；calendar.complete 完成任务、根据原系列 anchor 派生下一实例并创建提醒。前端不能组合原生 SQL，也不能直接更新 Core 同步游标。

`calendar.schedule` 仅允许已启用、具有 storage.own 的 official.task-list 调用，payload 为 `{taskId,startAt,endAt,timezone}`。startAt/endAt 必须为带偏移的 RFC3339，timezone 为 IANA 名称，结束晚于开始。服务在同一 IMMEDIATE 事务中创建事件或复用任务已关联的有效事件，更新任务 event_id/due_at，并移动已有显式提醒；返回 `{event,task}`。新事件默认关闭自身提醒，由任务提醒承担，避免重复通知。业务与同步日志任何一步失败均整体回滚。已编写复用、失败回滚、授权/日期/已删除拒绝测试，尚未在原生环境执行。

错误返回稳定 code 与中文 message；凭据或签名请求内容不会进入应用错误消息。同步配置损坏会保留原文件、停用云同步并继续允许本地使用。详细协议见 docs/database、docs/plugin-development 与 docs/sync。

## Task List

Canonical plugin identity: `official.task-list`; route `/task-list`; namespace `task_list`.

`taskList.list` returns `{tasks,categories,series,subtasks,trashRetentionDays}`. `save` accepts `{id?,expectedVersion?,values,repeatRule?}`; `complete` accepts `{id,expectedVersion?,completed}`. `trash`, `restore` and `undo` operate on an instance; undo additionally accepts `{kind,expectedVersion,previous}` and restores only completion/deletion fields. `updateSeries` accepts `{id,expectedVersion?,after,values,repeatRule}`; `stopSeries` accepts `{id,after}`. `deleteCategory` moves its tasks and future templates to the uncategorized group in one transaction.

Schema v2 keeps legacy tables for compatibility, adds instance date/time, notification, pin and occurrence fields, and introduces `series`. The instance's immutable `(series_id,occurrence_at)` identity prevents regeneration after postponement, deletion or retention cleanup. Purge removes task content and keeps only a synchronized tombstone needed for occurrence identity.

Identity migration runs inside registration's IMMEDIATE transaction after a safety snapshot: table ownership, grants, resource references, current heads and UI settings are updated, while signed sync envelopes remain unchanged. Both identities with real data cause `PLUGIN_IDENTITY_CONFLICT`. A `/calendar` redirect and authenticated identity canonicalization support existing references and backups.
