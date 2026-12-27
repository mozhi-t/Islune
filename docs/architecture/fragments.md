# 碎片笔记

插件身份为 `official.fragments`，命名空间为 `fragments`，页面为 `/fragments`。

## 正文与草稿

`fragments_items.document` 保存 `{format:"islune.fragment",version:1,doc}`，doc 是轻量富文本树。支持段落、列表、引用、链接和基础文字格式，`fragmentTag` 节点通过 `attrs.path` 保存标签完整路径。`attachment_ids` 保存独立图片引用和顺序，文件沿用 Core 附件系统。

插件的 `on_item_write` 在写入事务中校验正文并生成 `content`、`title`、`url` 和 `tags`。快速记录可以提交纯文本，插件将文本转换为段落和标签节点。

`draft.fragments.new` 和 `draft.fragments.<id>` 是本地设置。停笔500ms后保存，切页和关闭刷新待写草稿；正式发送成功或明确取消才清除。编辑草稿保留最初的 `baseVersion`，提交使用 `expectedVersion`，发生冲突时保留内容并支持另存一条。

## 标签索引

`fragments_tags` 保存 `name/path/parent_id`，ID由完整路径的SHA256确定。`fragments_item_tags` 的ID由笔记ID与标签路径确定，组合关系唯一。两表由正文派生，不独立写同步日志，不允许通过通用数据库接口直接修改。

祖先标签自动补齐。标签树只显示有效笔记使用的分支，父级计数按笔记去重，回收站不计入。删除、还原、永久删除、同步应用和冲突处理都刷新对应索引。

`fragments.list` 接受 `tagPath/deletedOnly/cursor/limit`，默认50条、最多100条，返回 `items/nextCursor/trashRetentionDays`。游标由 `createdAt/id` 组成，按创建时间、ID倒序读取。`fragments.tagTree` 返回 `id/name/path/parentId/count`。

## 安装与同步

插件通过 `database/schema.json` 声明数据表和索引回调。同步记录使用清单中的插件 ID 和实际表名。插件按正文维护派生索引，卸载时清除数据会一并清理标签关系。

## 回收站保留期

回收站从 `deleted_at` 起保留30个连续24小时，服务端通过 `trashRetentionDays` 返回保留天数。每张卡片显示剩余天数，最后一天细化为小时、最后一小时细化为分钟，悬停显示本地时间的准确到期时刻。倒计时每分钟刷新，窗口重新可见时立即更新。还原清除删除时间，再次删除重新起算；无效删除时间不推定期限。

应用后台每15秒检查到期记录，首次启动也执行检查；应用关闭期间不运行清理，下次启动补清。每批最多100条，筛选与永久删除共享同一写事务，保护已还原的笔记。删除使用已有Core永久删除流程，清除当前正文与索引并保留同步历史和墓碑，不直接回收附件文件。

v3新增可空 `purged_at`，由Core永久删除流程维护。该标记随删除墓碑同步，接收端直接移除本地当前行，不把永久删除记录重新列入回收站，也不再次生成过期清理操作。普通写入不能设置该标记。由v2升级只增加字段，保留正文、版本和时间。
