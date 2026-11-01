# 组件规范

共享组件由 packages/ui 提供，桌面与插件 SDK 使用同一实现。基础控件采用 HeroUI 3.2.7，设计规则见根 [DESIGN.md](../../DESIGN.md)，完整 API 与迁移说明见 [HeroUI 组件系统](heroui.md)。业务持久化由应用服务负责，共享 UI 不访问数据库或凭据。

## 输入与操作

Button 支持 default、primary、ghost、danger；默认 type=button，busy 设置 aria-busy 并禁用重复操作。Input、Textarea、Select、Checkbox、Switch、Slider 保留原生值回调及表单语义，Field 关联标签。Slider 提供即时 onChange 与结束时的 onValueCommit。SegmentedControl 使用 HeroUI Tabs，指针或键盘选择立即提交。

IconButton 为 56px 实色圆形，图标 22px；禁用时不降低整个按钮的透明度，只弱化图标与阴影。PageActions 负责定位、工具展开、方向键和关闭逻辑。ActionButton、ActionGroup 提供通用操作内容与分组，Surface 使用 HeroUI Surface；普通内容区保持白底和细边线。

## 设置

SettingGroup 提供 title、description、action、footer 与 padded。组标题在区块外，组内行以细线分隔。SettingRow 采用左侧说明、右侧控件；320px 滑条行给读数保留 38px、间隔 16px，窄窗换整行。

SettingChildren 提供 open、animated、id、label，保留 28px 缩进、居中的竖直引导线和组尾分隔线。首次挂载直接显示当前状态；用户操作后才播放可中断的展开，关闭即设置 inert 和 aria-hidden，退出后隐藏。Toggle 可传 aria-controls、aria-expanded。Windows 云母着色和系统材质由宿主实现。

设置导航桌面宽 170px，紧凑宽 120px；选中面填满固定宽度，文字左对齐。导航 align-self:start，使分割线保持导航自身高度，不随右侧内容伸长。

## 弹窗与浮层

Dialog 使用 HeroUI Modal，默认最大宽 560px、紧凑 420px、圆角 20px，受视口约束。标题和 DialogFooter 固定，正文纵向滚动；portal 底部操作保留所属表单。confirmDialog 默认聚焦取消，取消、关闭和 Escape 不执行业务操作。

FloatingMenu 使用 HeroUI Popover 与 Floating UI 定位，提供菜单键盘移动、外部点击及 Escape 关闭。编辑器 preserveFocus 模式维持选区；滚动只更新位置。关闭冻结最后有效坐标，格式转换不会使菜单跳到原点。颜色披露层保留固定按钮实例，按颜色状态更新；背景拆为两个固定圆角端片及可伸缩中段。

## 专业视图与插件

Tiptap、Excalidraw、Recharts 和 React Grid Layout 继续负责专业内容交互。呈现原语及通用样式放在 recipes，插件可使用 UiElement 组合样式。Surface、SegmentedControl 不再与旧同名布局包装器重复导出。所有共享导出经 @workspace/plugin-sdk/ui 开放；组件及声明式协议使用中性名称，旧前缀需更新并重新打包。

来源及机器检查见 [UI 开放清单](../plugin-development/ui-inventory.md)，界面调整后运行 pnpm audit:ui。原生 Windows Mica 保留在桌面端，不进入插件共享样式。
