# 共享组件

`@islune/ui` 当前提供 Button、Input、Field、Empty、Dialog、GlassSurface、LiquidGlassGroup、LiquidButton、Badge。Dialog 使用 Radix 的焦点管理和语义标题；按钮有 default/primary/ghost/danger 变体及 busy 状态。Loader、关闭图标等来自 Lucide。

应用层还有 PageHeader、Loading/QueryError、命令面板、通知面板、声明式插件 Widget 宿主及业务编辑器。组件处理视觉与交互状态，业务持久化通过服务/hooks 完成，不让 UI 包访问数据库或同步凭据。

长列表、笔记编辑区、日历和金额表格优先使用清晰实色表面。空状态可提供真实操作；禁用和 Loading 应保持可辨认。删除/卸载/恢复等危险流程使用明确确认，不能只换按钮颜色。

当前共享层是 Radix 与自定义 React 组件，不宣称已经实现任务书中所有可能的 UI primitive。后续新增组件应继续复用同一 CSS tokens 和焦点规范。浏览器组件测试与原生系统可访问性验收是不同的验证范围。
