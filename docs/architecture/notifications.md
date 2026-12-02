# 持久提醒与通知中心

宿主每15秒调用 `CoreServices::due_notifications()`，得到需要投递的 `id/pluginId/title/body/resourceRef/scheduledAt`。系统投递成功调用 `mark_notification_delivered(id)`，失败调用 `mark_notification_failed(id)`。

Scheduler 通过已注册的逻辑表和权限管理读取已启用插件。支持日历事件及未完成任务的 reminder_minutes、显式日历提醒，以及订阅 next_billing_date 的 reminder_days。有显式提醒的资源不再生成重复默认提醒，负数表示不提醒，删除/完成/取消的目标不再触发。日/周/月/年 RRULE 使用 Rust rrule 的时区 DTSTART 与短窗口展开，每次 occurrence 单独去重。订阅日期默认当地 09:00，应用 general.preferences.timezone 默认 Asia/Shanghai。IANA 时区由 chrono-tz 解析，夏令时重复时间取较早实例，不存在的本地时间跳过。

计划任务、投递状态与通知中心均持久化 SQLite。先创建去重的通知中心条目，再把工作标为 delivering，成功后记录 delivered。原生通知提供至少一次投递。

禁用插件或撤销 notifications.send 后不投递其提醒。修改/删除来源会取消尚未投递的旧计划。通知中心支持列表、只看未读、单条已读、全部已读和单条删除；删除只移除通知中心条目，保留投递记录用于去重。保持完整应用错误反馈，不把通知权限错误当成已投递成功。

## 插件回调与事件

SDK `scheduler.schedule({id,at,entrypoint,payload})` 持久化在 `core_plugin_jobs`，用户 job ID 仅在所属插件内唯一。`due_plugin_jobs` 原子领取到期任务和事件回调，宿主用 PluginManager.invoke 再次验证插件身份、启用状态与资源限制，之后调用 `mark_plugin_job(id,success)`。失败最多重试五次，指数退避；应用重启恢复未完成队列。取消任务不能影响其他插件。

`events.subscribe` 持久化 topic/entrypoint；`events.publish` 同事务保存事件并为已授权订阅者排入回调。Core 保留 topic 不允许插件伪造。发布数据上限 64 KiB，每插件每分钟 120 条，订阅上限 100 条。领取时重新检查插件状态和对应权限，撤销授权不会绕过 PluginManager。

`notifications.send` 只入 Core 持久通知队列，随后由原生宿主按通知偏好投递。Focus Timer 的结束回调和提醒使用上述同一链路。

## Task List v2

任务插件使用 `official.task-list`、`task_list` 命名空间和 `/task-list` 路由。任务提醒由 `notify_enabled` 和 `reminder_offsets` 多选提前量驱动，实例不再展开自身的旧 recurrence。仅有日期时按任务时区当天23:59计算提醒；完成、删除及禁用通知取消未投递计划。后台先补齐未来7天的重复实例，再计算提醒，上一期未完成不阻止下一期。

SDK `notifications.send(title, body, {resourceRef?, persistentInApp?})` 沿用原权限验证及持久队列。每条提醒只走当前渠道，默认使用系统通知。应用样式在独立、无焦点的桌面窗口展示，位置基于主屏幕工作区。普通提醒短暂显示，持久提醒带查看任务操作，关闭后标记已读。通知中心保留完整内容，较早的弹出提醒可在通知中心查看。

关闭通知、开启勿扰或在暂停期限内时，宿主仅保存通知中心记录。暂停期限是持久化的毫秒时间戳，期满自动恢复弹出新的提醒。

自动勿扰按照本机时间计算。在跨天时段中，重复星期指开始日期。宿主按各时段的并集判断是否投递，手动勿扰优先生效。手动关闭时记录当前合并时段的结束时间，结束后下一次时段可正常触发。通知设置由原生宿主在 SQLite 事务中更新，保存时段后立即返回重新计算的状态。勿扰期间拒绝修改临时静音期限，已有期限继续按绝对时间计算。
