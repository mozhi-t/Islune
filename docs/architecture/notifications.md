# 持久提醒与通知中心

宿主每15秒调用 `CoreServices::due_notifications()`，得到需要投递的 `id/pluginId/title/body/resourceRef/scheduledAt`。系统投递成功调用 `mark_notification_delivered(id)`，失败调用 `mark_notification_failed(id)`。

Scheduler 通过已注册的逻辑表和权限管理读取已启用插件。支持日历事件及未完成任务的 reminder_minutes、显式日历提醒，以及订阅 next_billing_date 的 reminder_days。有显式提醒的资源不再生成重复默认提醒，负数表示不提醒，删除/完成/取消的目标不再触发。日/周/月/年 RRULE 使用 Rust rrule 的时区 DTSTART 与短窗口展开，每次 occurrence 单独去重。订阅日期默认当地 09:00，应用 general.preferences.timezone 默认 Asia/Shanghai。IANA 时区由 chrono-tz 解析，夏令时重复时间取较早实例，不存在的本地时间跳过。

## 桌面通知和本机历史

主窗口有焦点且可见时，宿主使用共享轻提示。最小化、失去焦点或隐藏到托盘时，使用「设置 → 通知」选定的 Windows 通知或应用样式。发送时重新判断前台状态、通知开关、临时静音和勿扰时段。锁屏时隐藏桌面提醒并清空待显示的轻提示。

Windows 渠道通过 WinRT 使用应用的 bundle identifier 投递。首次发送时在当前用户的 `Software\Classes\AppUserModelId\<identifier>` 下登记应用名称和图标，在本地应用数据目录保存图标。开发版本与安装版本使用同一套投递逻辑。卸载时清理对应的通知标识信息及图标，升级保留。

历史文件位于数据目录下的 `local/<vaultId>/notifications.json`。内容为明文 JSON 数组，原子替换文件。旧加密记录在首次读取并验证成功后自动迁移，解密失败时保留原文件。未绑定保险库的测试工作区使用 `local/notifications.json`。文件位于同步数据和附件目录之外。启动时迁移 SQLite 中的旧记录，写入成功后才移除旧条目。计划任务、投递状态及去重标识仍由 SQLite 管理，已投递任务清除消息正文。重试按 ID 去重并保留阅读状态。

每条记录包含 `id`、`source`（Islune 或插件 ID）、`type`（0 普通、1 下载、2 操作）、`title`、`body`、`createdAt`、`read` 和 `priority`。优先级 0 置顶，其余按 9 到 1 降序，再按时间倒序。普通通知默认 5，下载中默认 0。完成或失败时替换原记录并取消置顶。每次读写和定期维护时清除超过 15 天的记录。

主界面调用 `notify('自动保存失败', 'error', { temporary: false, description: message })`。默认临时，只展示轻提示或桌面消息。开发者选项中的「通知测试」可设置 0 到 86400 秒延迟，由原生进程计时，退出应用后取消。

禁用插件或撤销 notifications.send 后不投递其提醒。修改/删除来源会取消尚未投递的旧计划。通知中心支持全部、已读和未读筛选，也支持单条已读、全部已读、单条删除和按当前标签批量清空。清空只删除点击时该标签已列出的通知。删除保留投递记录用于去重。保持完整应用错误反馈，不把通知权限错误当成已投递成功。

## 插件回调与事件

SDK `scheduler.schedule({id,at,entrypoint,payload})` 持久化在 `core_plugin_jobs`，用户 job ID 仅在所属插件内唯一。`due_plugin_jobs` 原子领取到期任务和事件回调，宿主用 PluginManager.invoke 再次验证插件身份、启用状态与资源限制，之后调用 `mark_plugin_job(id,success)`。失败最多重试五次，指数退避；应用重启恢复未完成队列。取消任务不能影响其他插件。

`events.subscribe` 持久化 topic/entrypoint；`events.publish` 同事务保存事件并为已授权订阅者排入回调。Core 保留 topic 不允许插件伪造。发布数据上限 64 KiB，每插件每分钟 120 条，订阅上限 100 条。领取时重新检查插件状态和对应权限，撤销授权不会绕过 PluginManager。

插件声明并获得 `notifications.send` 权限后，通过宿主发送通知。来源由宿主按窗口或插件身份绑定。独立页面从 `@workspace/plugin-sdk/ui` 导入 `notify`，在 `PluginUIProvider` 下调用。官方嵌入页面使用共享 store 的 `notify`，撤回按钮通过已验证的 iframe 消息桥调用原插件回调。

```ts
// 独立插件页面默认临时
await notify('已保存', { temporary: true, kind: 'success' });
// WASM 插件进入原生队列，默认长期
context.notifications.send('专注完成', '休息一下吧。', { temporary: false, priority: 6 });
```

## Task List v2

任务插件使用 `official.task-list`、`task_list` 命名空间和 `/task-list` 路由。任务提醒由 `notify_enabled` 和 `reminder_offsets` 多选提前量驱动，实例不再展开自身的旧 recurrence。仅有日期时按任务时区当天23:59计算提醒；完成、删除及禁用通知取消未投递计划。后台先补齐未来7天的重复实例，再计算提醒，上一期未完成不阻止下一期。

SDK `notifications.send(title, body, {resourceRef?, persistentInApp?, temporary?, priority?})` 沿用原权限验证及持久队列。persistentInApp 控制应用样式弹窗是否保留至用户处理。temporary 决定是否跳过历史。默认后台渠道为系统通知。应用样式在独立、无焦点的桌面窗口展示，位置基于主屏幕工作区。普通提醒短暂显示，持久提醒带查看任务操作，关闭后标记已读。通知中心保留完整内容，较早的弹出提醒可在通知中心查看。

关闭通知、开启勿扰或在暂停期限内时，宿主仅保存通知中心记录。暂停期限是持久化的毫秒时间戳，期满自动恢复弹出新的提醒。

自动勿扰按照本机时间计算。在跨天时段中，重复星期指开始日期。宿主按各时段的并集判断是否投递，手动勿扰优先生效。手动关闭时记录当前合并时段的结束时间，结束后下一次时段可正常触发。通知设置由原生宿主在 SQLite 事务中更新，保存时段后立即返回重新计算的状态。勿扰期间拒绝修改临时静音期限，已有期限继续按绝对时间计算。
