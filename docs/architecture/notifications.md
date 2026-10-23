# 持久提醒与通知中心

宿主每分钟调用 `CoreServices::due_notifications()`，得到需要投递的 `id/pluginId/title/body/resourceRef/scheduledAt`。系统投递成功调用 `mark_notification_delivered(id)`，失败调用 `mark_notification_failed(id)`。应在应用后台继续运行时调用；完全退出后无法提供操作系统计划任务级别的提醒。

Scheduler 通过已注册的逻辑表和权限管理读取已启用插件。支持日历事件及未完成任务的 reminder_minutes、显式日历提醒，以及订阅 next_billing_date 的 reminder_days。有显式提醒的资源不再生成重复默认提醒，负数表示不提醒，删除/完成/取消的目标不再触发。日/周/月/年 RRULE 使用 Rust rrule 的时区 DTSTART 与短窗口展开，每次 occurrence 单独去重。订阅日期默认当地 09:00，应用 general.preferences.timezone 默认 Asia/Shanghai。IANA 时区由 chrono-tz 解析，夏令时重复时间取较早实例，不存在的本地时间跳过。应用启动只补发过去 24 小时的到期提醒，避免历史数据导入产生大量旧通知。

计划任务、投递状态与通知中心均持久化 SQLite。先创建去重的通知中心条目，再把工作标为 delivering；成功后记录 delivered，重启时未确认任务重新排队。原生通知语义是至少一次，进程在原生投递后、数据库确认前退出可能重复原生提醒，但通知中心不会重复。

禁用插件或撤销 notifications.send 后不投递其提醒。修改/删除来源会取消尚未投递的旧计划。通知中心支持列表、只看未读、单条已读和全部已读；保持完整应用错误反馈，不把通知权限错误当成已投递成功。

## 插件回调与事件

SDK `scheduler.schedule({id,at,entrypoint,payload})` 持久化在 `core_plugin_jobs`，用户 job ID 仅在所属插件内唯一。`due_plugin_jobs` 原子领取到期任务和事件回调，宿主用 PluginManager.invoke 再次验证插件身份、启用状态与资源限制，之后调用 `mark_plugin_job(id,success)`。失败最多重试五次，指数退避；应用重启恢复未完成队列。取消任务不能影响其他插件。

`events.subscribe` 持久化 topic/entrypoint；`events.publish` 同事务保存事件并为已授权订阅者排入回调。Core 保留 topic 不允许插件伪造。发布数据上限 64 KiB，每插件每分钟 120 条，订阅上限 100 条。领取时重新检查插件状态和对应权限，撤销授权不会绕过 PluginManager。

`notifications.send` 只入 Core 持久通知队列，随后由原生宿主完成系统通知。Focus Timer 的结束回调和提醒使用上述同一链路，不依赖 Widget 保持打开。
