# 碎片笔记

插件身份为 `official.fragments`，命名空间为 `fragments`，页面为 `/fragments`。

## 正文与草稿

`fragments_items.document` 保存 `{format:"islune.fragment",version:1,doc}`，doc 是轻量富文本树。支持段落、列表、引用、链接和基础文字格式，`fragmentTag` 节点通过 `attrs.path` 保存标签完整路径。`attachment_ids` 保存独立图片引用和顺序，文件沿用 Core 附件系统。

Rust Core 在笔记写入事务中校验正文并生成 `content`、`title`、`url`、`tags`。纯文本快速记录也经过相同转换。正文不依赖 HTML，旧状态字段保留兼容，但不再影响列表、首页统计或操作菜单。

`draft.fragments.new` 和 `draft.fragments.<id>` 是本地设置。停笔500ms后保存，切页和关闭刷新待写草稿；正式发送成功或明确取消才清除。编辑草稿保留最初的 `baseVersion`，提交使用 `expectedVersion`，发生冲突时保留内容并支持另存一条。

## 标签索引

`fragments_tags` 保存 `name/path/parent_id`，ID由完整路径的SHA256确定。`fragments_item_tags` 的ID由笔记ID与标签路径确定，组合关系唯一。两表由正文派生，不独立写同步日志，不允许通过通用数据库接口直接修改。

祖先标签自动补齐。标签树只显示有效笔记使用的分支，父级计数按笔记去重，回收站不计入。删除、还原、永久删除、同步应用和冲突处理都刷新对应索引。

`fragments.list` 接受 `tagPath/deletedOnly/cursor/limit`，默认50条、最多100条，返回 `items/nextCursor`。游标由 `createdAt/id` 组成，按创建时间、ID倒序读取。`fragments.tagTree` 返回 `id/name/path/parentId/count`。

## 身份与旧数据升级

新版注册前，在同一事务中将 `official.ideas` 与 `ideas_*` 表升级为新身份及表名，保留启停状态、权限、数据ID、版本、时间和附件引用，同时处理首页组件、已保存路由及结构化资源引用。新旧身份并存时，允许合并由旧版重命名产生的 v1/v2 新插件空壳：新表必须全部为空（包含回收站），且不存在新身份的同步历史、记录头、冲突、待处理同步操作、搜索索引或插件私有存储。只移除空壳的表和注册元数据，沿用旧记录；保留任一身份的显式禁用和权限拒绝，清除空壳的投影标记后重新生成标签。整个过程失败时回滚。有真实数据或历史时保留两份数据并报错，不自动覆盖。旧 `/ideas` 路由保留查询参数跳转到新页面。

旧文本转换为段落，独立标签补为正文标签节点，图片顺序保留。Schema为v2；标签关系可从正文重建。升级不生成伪造的编辑时间或同步操作。

历史同步记录保持原始插件身份与操作ID。接收端验真后归一化旧插件及物理表名，允许v1内容进入v2存储，随后重建投影；新写入统一采用新身份。旧备份恢复后运行同样升级。同步设备应使用支持该身份的新版应用。
