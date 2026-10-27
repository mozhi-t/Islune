# 笔记私有块格式与段落修订

正文类型为 `NoteDocument`，块为 `NoteBlock`，行内文字为 `InlineRun`。定义及 Tiptap 适配器在 `apps/desktop/src/pages/notes/note-format.ts`，入库归一化与修订事务在 `apps/desktop/src-tauri/src/core/database/note_format.rs`。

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

顶层没有文章修订号。列表、引用和表格使用嵌套块；换行使用 `{ "type": "hardBreak" }`；行内标记沿用编辑器的 `bold`、`italic`、`underline`、`strike`、`code`、`link`、`textStyle`、`highlight`。编辑器 chrome、选区和菜单不进入正文。

## 修订的含义

`revision` 是对应块的已提交修订次数，从 1 开始。后端按块 ID 比较实际内容，忽略传入的修订号。修改文字、类型、文字标记、段落样式或直接子块的身份／顺序时增加编号。仅修改某个子段落的文字，不增加全部祖先块的编号。

书签、选区、焦点、标题、分组及锁定变化不增加段落编号；编辑器补入的空默认属性也不计为修改。新段落建立第 1 版。删除建立删除记录；撤销或恢复沿用该 ID 时使用历史最大编号加一。拆分保留原块身份并为新块生成 ID，合并记录被移除块的删除；复制粘贴创建新 ID，不复制书签。

`notes_block_revisions` 每条记录包含独立 `id`、`document_id`、`block_id`、`revision`、完整 `snapshot`、`operation`（create/update/delete）及通用时间字段。独立记录 ID 允许冲突分支具有同号修订而不互相覆盖。正文、段落快照、全文索引与同步队列由同一个 SQLite 事务提交，失败整体回滚。历史不自动清理；本次不提供段落历史查看界面。

650ms 自动保存仍使用串行队列和文档级乐观并发令牌；草稿保留输入中的状态，只有成功提交后才采用后端返回的段落编号。记录字段 `version` 用于检测并发覆盖，与段落 `revision` 分开管理。

## 旧数据、备份和同步

旧 Tiptap JSON 通过适配器读取，并使用文档 ID 和节点路径生成相同的稳定旧块 ID。第一次转换时为旧段落建立可恢复的第 1 版，再记录实际修改；不推算更早的段落次数。原有 `notes_revisions` 整篇历史继续可读及恢复。

编辑器、快速笔记、想法转笔记、资源创建等入库路径统一经过后端格式处理。未知格式或块类型拒绝覆盖。笔记插件数据库 schema 为 3：schema 2 增加 `locked` 和 `block_revisions`，schema 3 为文档增加 `sort_order`；加法迁移保留旧表及字段。备份包含新表，段落历史通过现有记录同步传送。当前客户端允许重放 schema 1／2 的待同步笔记记录，缺少的新字段使用数据库默认值；未来不兼容 schema 仍延后处理，不修改原同步记录的来源版本。

分组与笔记共用同级排序，根级笔记显示在“未分组”内。`notes.reorder` 在单个事务中校验目标父级、禁止循环、调整父级及同级 `sort_order`，并写入相应同步记录；排序、移动不修改正文或段落修订。

锁定时编辑器变为 `contenteditable=false`、标题以静态文字显示，保留选择复制。后端拒绝对锁定笔记的标题、正文、标签等内容写入；解锁须单独提交，不能在同一次写入中绕过锁定修改正文。
