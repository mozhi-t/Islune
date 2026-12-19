# 笔记私有块格式与段落修订

正文类型为 `NoteDocument`，块为 `NoteBlock`，行内文字为 `InlineRun`。定义及 Tiptap 适配器在 `Islune-plugins/plugins/official/notes/src/desktop/note-format.ts`，入库归一化与修订事务在 `apps/desktop/src-tauri/src/core/database/note_format.rs`。

## 实际存储

应用数据目录下的 `data/workspace.db` 保存 SQLite 数据。`notes_documents` 的 `content` 是应用自有 JSON 块树；标题、分组、标签、收藏和 `locked` 分别保存在文档字段。`plain_text` 由后端从块树生成，用于全文搜索和预览。图片继续保存在附件目录，块属性使用 `attachmentId` 引用。

```json
{
  "format": "islune.note",
  "blocks": [
    {
      "id": "稳定的块 ID",
      "revision": 3,
      "type": "paragraph",
      "attrs": { "textColor": "#202124", "backgroundColor": "#fff3c4", "bookmarked": true },
      "inlines": [{ "text": "正文", "marks": [{ "type": "bold" }] }],
      "children": []
    }
  ]
}
```

顶层没有文章修订号。列表、引用和表格使用嵌套块；换行使用 `{ "type": "hardBreak" }`；行内标记沿用编辑器的 `bold`、`italic`、`underline`、`strike`、`code`、`superscript`（上标）、`subscript`（下标）、`link`、`textStyle`、`highlight`。上标和下标互斥，可与加粗、斜体等标记组合；编辑器与历史预览均保留这些标记。编辑器 chrome、选区和菜单不进入正文。

## 修订的含义

段落与标题的 `attrs.textAlign` 支持 `left`、`center`、`right`、`justify`（两端对齐，末行自然对齐）及 `distribute`（分散对齐，末行也铺满）。编辑器与历史预览共用对齐扩展；分散对齐输出 `text-align: justify; text-align-last: justify`，粘贴 HTML 时也能识别。

`revision` 是对应块的已提交修订次数，从 1 开始。后端按块 ID 比较实际内容，忽略传入的修订号。修改文字、类型、文字标记、段落样式或直接子块的身份／顺序时增加编号。仅修改某个子段落的文字，不增加全部祖先块的编号。

书签、选区、焦点、标题、分组及锁定变化不增加段落编号；编辑器补入的空默认属性也不计为修改。新段落建立第 1 版。删除建立删除记录；撤销或恢复沿用该 ID 时使用历史最大编号加一。拆分保留原块身份并为新块生成 ID，合并记录被移除块的删除；复制粘贴创建新 ID，不复制书签。

`notes_block_revisions` 每条记录包含独立 `id`、`document_id`、`block_id`、`revision`、完整 `snapshot`、`operation`（create/update/delete）及通用时间字段。独立记录 ID 允许冲突分支具有同号修订而不互相覆盖。正文、段落快照、全文索引与同步队列由同一个 SQLite 事务提交，失败整体回滚。历史不自动清理；本次不提供段落历史查看界面。

650ms 自动保存仍使用串行队列和文档级乐观并发令牌；草稿保留输入中的状态，只有成功提交后才采用后端返回的段落编号。记录字段 `version` 用于检测并发覆盖，与段落 `revision` 分开管理。

## 旧数据、备份和同步

旧 Tiptap JSON 通过适配器读取，并使用文档 ID 和节点路径生成相同的稳定旧块 ID。第一次转换时为旧段落建立可恢复的第 1 版，再记录实际修改；不推算更早的段落次数。原有 `notes_revisions` 整篇历史继续可读及恢复。

编辑器、快速笔记、想法转笔记、资源创建等入库路径统一经过后端格式处理。未知格式或块类型拒绝覆盖。笔记插件数据库 schema 为 7。schema 2 增加 `locked` 和 `block_revisions`，schema 3 为文档增加 `sort_order`，schema 4 为整篇历史增加修改后快照、操作类型、来源历史 ID 和摘要；加法迁移保留旧表及字段。备份包含历史表，段落历史和整篇历史通过现有记录同步传送。当前客户端允许重放 schema 1 至 6 的待同步笔记记录，缺少的新字段使用数据库默认值；未来不兼容 schema 仍延后处理，不修改原同步记录的来源版本。

分组与笔记共用同级排序，根级笔记显示在“未分组”内。`notes.reorder` 在单个事务中校验目标父级、禁止循环、调整父级及同级 `sort_order`，并写入相应同步记录；排序、移动不修改正文或段落修订。

锁定时编辑器变为 `contenteditable=false`、标题以静态文字显示，保留选择复制。后端拒绝对锁定笔记的标题、正文、标签等内容写入；解锁须单独提交，不能在同一次写入中绕过锁定修改正文。

表格和图片通过 `attrs.blockAlign` 保存左、中、右位置。表格单元格使用 `attrs.align` 保存内容对齐方式。代码块使用 `attrs.language` 保存语言，高亮颜色和复制按钮不写入正文。

## 内容历史查看与还原

schema 7 为 `notes_documents` 新增整数列 `history_enabled`，新旧笔记均默认为 1。仅在插件选项 `historyEnabled` 开启且本篇允许记录时保存整篇和段落快照。暂停期间仍更新正文、并发版本和段落编号，保留已有快照。关闭插件总开关会隐藏历史入口，保留各篇的选择。单篇暂停时仍可查阅旧记录，还原不会生成新快照。下文的快照行为适用于开启记录的笔记。

右上角历史按钮打开独立阅读界面。按本地日期及连续编辑间隔不超过 30 分钟分组；综合记录比较这段时间第一条事件的修改前内容与最后一条事件的修改后内容，子项比较单次保存。可筛选全部、24 小时、7 天、30 天或自定义起止时间。列表使用 `(created_at, document_version, id)` 稳定游标分页，不使用文档版本号作为记录身份；查看跨页的综合记录时先补全该时段。增删标注为只读预览装饰，不进入正文存储或导出。

`notes_revisions.content` 保留原修改前快照；新记录的 `result_content` 保存修改后快照，`operation` 为 `create`、`baseline`、`edit`、`restore`、`merge` 或 `metadata`，`source_revision_id` 指向还原来源，`summary` 记录新增／删除／修改／移动块数。创建会保存初始基线；旧笔记第一次写入新的正文事件前，另存一次前后内容相同的 `baseline`，以捕获当时的当前正文，使其也能独立还原。只改书签或文档字段的记录仍按原机制保留，但不显示为正文更改。旧记录保留原始快照语义，标注“早期快照”，不编造缺失的修改后数据。历史记录不作为独立全文搜索结果。

核心数据库操作（仅 `official.notes`，遵守已有插件权限）：

- `notes.history`：`documentId`、可选 RFC3339 `from`／`to`（包含边界）、`limit`（1–200，默认 100）及返回的 `cursor`，返回摘要和下一页游标。
- `notes.historyDetail`：`documentId`、`revisionId`，只能读取这篇笔记自己的记录。
- `notes.restoreHistory`：`documentId`、`revisionId`、必填 `expectedVersion`。由后端读取可信快照，恢复完整正文结构、文字和格式并重新生成搜索文本，不接收客户端提供的还原正文。

还原保留当前标题、分组、标签、收藏、锁定及匹配块的书签；恢复已删除块时不恢复旧书签。还原操作本身保存为新的事件，指向来源快照；段落编号依据真实差异从历史最大值继续递增，未变段落不增加。即使正文与来源相同，显式还原仍记录一次事件。它不恢复整个数据库，也不回退记录冲突令牌。正文、段落快照、整篇事件、索引和同步日志由同一事务提交；失败全部回滚。锁定、回收站、跨文档来源和过期令牌均拒绝还原。
