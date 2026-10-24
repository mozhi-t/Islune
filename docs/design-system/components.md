# 共享组件

`@islune/ui` 提供 Button、Input、Field、Empty、Dialog、GlassSurface、LiquidGlassGroup、LiquidButton 和 Badge。组件管理视觉、语义与交互状态，业务持久化通过应用服务/hooks 完成；共享 UI 包不访问数据库或同步凭据。

Button 的 default、primary、ghost、danger 变体使用同一套材质 Tokens。default 是普通玻璃，primary 是着色玻璃，ghost 在需要时显示轻量触控面，danger 使用危险色。按钮默认 `type="button"`；busy 时显示 Lucide 加载图标、设置 `aria-busy` 并禁用重复操作。按压反馈使用 CSS 缩放，遵循减少动态偏好。

GlassSurface、Dialog 和应用的普通表面复用共享玻璃背景、滤镜、亮边与阴影。Dialog 使用 Radix 的标题、描述、焦点约束和关闭行为；关闭后将焦点交还仍然存在的触发元素。带 `autoFocus` 的 Input 可以作为弹窗首选焦点。空状态使用 Lucide 图标和真实操作。

LiquidGlassGroup 保留兼容接口，当前仅组织一组按钮；LiquidButton 复用 Button。两者不再创建 SVG 融合滤镜、测量背景形状或独立的 Motion 动画。

## 应用外壳与页面操作

应用采用 64 px 宽的图标侧栏，入口具有 `aria-label` 和名称提示，当前页面高亮。侧栏没有品牌文字和搜索输入框，主内容区域没有顶部导航或标签栏。底部提供搜索、快速新建、通知、插件管理与设置。

PageHeader 只展示页面标题、说明和可选 meta。`actions` 交给 PageActions，通过 Portal 放到 `document.body` 中，作为固定在右下角的 `role="toolbar"` 浮岛。浮岛使用较厚玻璃和浮层阴影，位置避开安全区域；窄屏可换行，并限制在侧栏以外的可用宽度。正文预留 116 px 底部空间，便于将最后一条内容滚动到浮岛上方。

主页、笔记、日程、订阅、白板列表和插件管理的页级动作进入浮岛。筛选、统计币种、想法待整理计数、卡片操作和编辑器工具保留在所影响的内容附近。没有页级动作时不显示空浮岛。

收藏入口打开独立 Dialog：上方是当前页面星标，下方是收藏列表；重命名和移除操作随具体收藏显示。声明式插件 Widget、命令面板、通知面板和业务编辑器仍由应用层负责。

删除、卸载、恢复等流程继续使用业务定义的确认与错误反馈。浏览器组件交互、真实桌面 IPC 与系统辅助技术属于不同验证范围，执行记录见[验收矩阵](../acceptance.md)。
